import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { downloadedBytes, growInto, isComplete, joinFinished, MiB, remaining, stealWork, takeNext, validateSegments } from '../src/segments.ts';
import type { Runner, Segment } from '../src/segments.ts';

/** Every byte 0..size-1 is covered exactly once by the (already sorted) segments. */
function assertExactCover(segments: Segment[], size: number): void {
  let next = 0;
  for (const s of segments) {
    assert.equal(s.start, next, `gap or overlap before segment starting at ${s.start}`);
    assert.ok(s.end >= s.start, 'segment is not empty');
    next = s.end + 1;
  }
  assert.equal(next, size);
}

/** Small deterministic PRNG so the "random" tests are reproducible. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NONE = new Set<Segment>();
const whole = (size: number): Segment[] => [{ start: 0, end: size - 1, pos: 0 }];
const runner = (segment: Segment, speed: number | null = null, stalled = false): Runner => ({ segment, speed, stalled });

describe('takeNext', () => {
  it('hands out pieces in file order', () => {
    const segs = whole(40 * MiB);
    const busy = new Set<Segment>();
    const starts = [];
    for (let i = 0; i < 4; i++) {
      const s = takeNext(segs, busy, 8 * MiB) as Segment;
      busy.add(s);
      starts.push(s.start / MiB);
    }
    assert.deepEqual(starts, [0, 8, 16, 24]);
    assertExactCover(segs, 40 * MiB);
  });

  it('does not leave a crumb behind', () => {
    const segs = whole(9 * MiB);
    const s = takeNext(segs, NONE, 8 * MiB) as Segment;
    assert.equal(remaining(s), 9 * MiB);
    assert.equal(segs.length, 1);
  });

  it('continues a half-finished piece before new ones, and says when nothing is left', () => {
    const segs: Segment[] = [{ start: 0, end: 99, pos: 40 }, { start: 100, end: 199, pos: 100 }];
    const first = takeNext(segs, NONE, 1000);
    assert.equal(first?.pos, 40);
    assert.equal(takeNext(segs, new Set(segs), 1000), null);
  });
});

describe('growInto', () => {
  it('takes the free bytes right behind, but never those of another connection', () => {
    const segs = whole(20 * MiB);
    const a = takeNext(segs, NONE, 4 * MiB) as Segment;
    assert.ok(growInto(segs, a, new Set([a]), 4 * MiB));
    assert.equal(remaining(a), 8 * MiB);
    assertExactCover(segs, 20 * MiB);
    assert.ok(!growInto(segs, a, new Set(segs), 4 * MiB));
    assert.ok(growInto(segs, a, new Set([a]), 100 * MiB));
    assert.equal(segs.length, 1);
    assert.ok(!growInto(segs, a, NONE, MiB), 'end of the file');
  });
});

describe('joinFinished', () => {
  it('joins finished neighbours only', () => {
    const segs: Segment[] = [{ start: 0, end: 9, pos: 10 }, { start: 10, end: 19, pos: 20 }, { start: 20, end: 29, pos: 25 }, { start: 30, end: 39, pos: 40 }];
    joinFinished(segs, NONE);
    assert.deepEqual(segs, [{ start: 0, end: 19, pos: 20 }, { start: 20, end: 29, pos: 25 }, { start: 30, end: 39, pos: 40 }]);
  });
});

describe('stealWork', () => {
  it('helps the one that would finish last, not the one with the most bytes', () => {
    const segs = whole(20 * MiB);
    const a = takeNext(segs, NONE, 15 * MiB) as Segment; // 15 MiB at 10 MiB/s: 1.5 s
    const b = segs[1]; // 5 MiB at 32 KiB/s: 160 s
    const r = stealWork(segs, [runner(a, 10 * MiB), runner(b, 32 * 1024)], 10 * MiB);
    assert.equal(r?.from.segment, b);
    assert.ok(remaining(b) < 32 * 1024, 'the slow one keeps what it can do in the same time');
    assertExactCover(segs, 20 * MiB);
  });

  it('splits by size while no speed is known', () => {
    const segs = whole(4 * MiB);
    const r = stealWork(segs, [runner(segs[0])], null);
    assert.equal(r?.segment.start, 2 * MiB);
    assert.equal(stealWork(whole(MiB), [runner(whole(MiB)[0])], null), null);
  });

  it('leaves the last seconds alone', () => {
    const segs = whole(2 * MiB);
    assert.equal(stealWork(segs, [runner(segs[0], 2 * MiB)], 2 * MiB), null);
  });

  it('takes everything from a stalled connection', () => {
    const segs: Segment[] = [{ start: 0, end: 99_999, pos: 0 }];
    const r = stealWork(segs, [runner(segs[0], 1000, true)], 1000);
    assert.ok(r?.all);
    assert.deepEqual(segs, [{ start: 0, end: 99_999, pos: 0 }]);
    const half: Segment[] = [{ start: 0, end: 99_999, pos: 50_000 }];
    assert.equal(stealWork(half, [runner(half[0], 1000, true)], 1000)?.segment.start, 50_000);
    assertExactCover(half, 100_000);
  });

  it('downloads every byte exactly once under random speeds, growing and stealing', () => {
    const r = rng(2024);
    for (let round = 0; round < 60; round++) {
      const size = 1 + Math.floor(r() * 80 * MiB);
      const segs = whole(size);
      const held: (Segment | null)[] = new Array(1 + Math.floor(r() * 8)).fill(null);
      const speeds = held.map(() => 1 + Math.floor(r() * 4 * MiB));
      let fetched = 0;
      for (let guard = 0; segs.some((s) => remaining(s) > 0); guard++) {
        assert.ok(guard < 1e5, 'finishes');
        const w = Math.floor(r() * held.length);
        const busy = new Set(held.filter((s) => s !== null));
        let s = held[w];
        if (s && isComplete(s) && r() < 0.3) growInto(segs, s, busy, MiB);
        if (!s || isComplete(s)) {
          if (s) busy.delete(s);
          joinFinished(segs, busy);
          const others = held.flatMap((x, i) => (x && i !== w ? [runner(x, speeds[i], r() < 0.05)] : []));
          const taken = takeNext(segs, busy, Math.ceil(r() * 8 * MiB)) ?? stealWork(segs, others, speeds[w], 256 * 1024);
          s = taken && 'segment' in taken ? taken.segment : taken;
          held[w] = s;
          if (!s) continue;
          if (taken && 'all' in taken && taken.all) held[held.indexOf(taken.from.segment)] = null;
        }
        const n = Math.min(remaining(s), 1 + Math.floor(r() * 512 * 1024));
        s.pos += n;
        fetched += n;
        assert.ok(validateSegments(segs, size));
      }
      assert.equal(fetched, size);
    }
  });
});

describe('validateSegments', () => {
  it('accepts a good list', () => {
    assert.ok(validateSegments(whole(10 * MiB), 10 * MiB));
    assert.ok(validateSegments([], 0));
  });
  it('rejects gaps, overlaps, wrong totals and bad pos', () => {
    assert.ok(!validateSegments([{ start: 0, end: 9, pos: 0 }, { start: 11, end: 19, pos: 11 }], 20), 'gap');
    assert.ok(!validateSegments([{ start: 0, end: 10, pos: 0 }, { start: 10, end: 19, pos: 10 }], 20), 'overlap');
    assert.ok(!validateSegments([{ start: 0, end: 9, pos: 0 }], 20), 'short');
    assert.ok(!validateSegments([{ start: 0, end: 9, pos: 11 }], 10), 'pos past end+1');
    assert.ok(!validateSegments([{ start: 0, end: 9, pos: -1 }], 10), 'pos before start');
    assert.ok(!validateSegments('nope', 10));
    assert.ok(!validateSegments([{ start: 0, end: 'x', pos: 0 }], 10));
  });
});

describe('downloadedBytes', () => {
  it('sums progress and ignores overshoot', () => {
    assert.equal(downloadedBytes([{ start: 0, end: 99, pos: 40 }, { start: 100, end: 199, pos: 200 }]), 40 + 100);
    assert.equal(downloadedBytes([]), 0);
  });
});
