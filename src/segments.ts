/**
 * Pure segment arithmetic for multi-connection downloads.
 * A segment covers bytes start..end (inclusive); `pos` is the next byte not yet
 * claimed, so a segment is finished when pos > end and has end - pos + 1 bytes left.
 */
export interface Segment {
  start: number;
  end: number;
  pos: number;
}

export const KiB = 1024;
export const MiB = 1024 * 1024;

export function remaining(s: Segment): number {
  return Math.max(0, s.end - s.pos + 1);
}

export function isComplete(s: Segment): boolean {
  return s.pos > s.end;
}

/** Bytes already done across all segments. */
export function downloadedBytes(segments: Segment[]): number {
  let total = 0;
  for (const s of segments) total += Math.max(0, Math.min(s.pos, s.end + 1) - s.start);
  return total;
}

/**
 * Take the next piece of work in file order: the first unfinished segment nobody works on, cut down to `piece` bytes.
 * Handing pieces out from the front keeps all writes close together (NTFS fills the gap in front of a far-away write
 * with zeros first, which can take minutes on a big file). A remainder smaller than a quarter piece is not left over.
 */
export function takeNext(segments: Segment[], busy: { has(s: Segment): boolean }, piece: number): Segment | null {
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (remaining(s) === 0 || busy.has(s)) continue;
    if (remaining(s) > piece * 1.25) {
      const cut = s.pos + Math.max(1, Math.floor(piece));
      segments.splice(i + 1, 0, { start: cut, end: s.end, pos: cut });
      s.end = cut - 1;
    }
    return s;
  }
  return null;
}

/** Let `s` grow into the untouched, unclaimed bytes right behind it, by at most `piece`. False if there are none. */
export function growInto(segments: Segment[], s: Segment, busy: { has(s: Segment): boolean }, piece: number): boolean {
  const i = segments.indexOf(s);
  const next = segments[i + 1];
  if (i < 0 || !next || next.pos !== next.start || busy.has(next)) return false;
  const room = remaining(next);
  const n = room > piece * 1.25 ? Math.max(1, Math.floor(piece)) : room;
  s.end += n;
  if (n === room) segments.splice(i + 1, 1);
  else next.start = next.pos = next.start + n;
  return true;
}

export interface Runner {
  segment: Segment;
  /** Measured bytes per second, or null when it has not run long enough to tell. */
  speed: number | null;
  /** Nothing has arrived for a while. */
  stalled: boolean;
}

/** Below this many seconds of work left, one more request costs more than it saves. */
const WORTH_SECONDS = 2;
const SMALLEST_SPLIT = 64 * KiB;

/**
 * Nobody is waiting for work any more, so help the connection that would finish last. Work is judged by the time it
 * still needs, not by its size: half a megabyte on a 30 KB/s connection is worth taking over. The slow one keeps what
 * it can finish in the time the helper needs for the rest; a stalled one keeps nothing.
 * Returns the helper's new segment (and the runner it came from), or null when nothing is worth splitting.
 */
export function stealWork(segments: Segment[], runners: Runner[], mySpeed: number | null, minSplit = MiB): { segment: Segment; from: Runner; all: boolean } | null {
  let best: Runner | null = null;
  let bestTime = 0;
  for (const r of runners) {
    const rem = remaining(r.segment);
    if (rem === 0) continue;
    const speed = r.speed ?? mySpeed;
    const time = r.stalled ? Number.MAX_VALUE : speed && speed > 0 ? rem / speed : rem / MiB; // nothing measured yet: by size
    const worth = r.stalled || (r.speed === null || mySpeed === null ? rem > minSplit : rem > SMALLEST_SPLIT && (time > WORTH_SECONDS || rem > minSplit * 4));
    if (worth && time > bestTime) {
      best = r;
      bestTime = time;
    }
  }
  if (!best) return null;
  const victim = best.segment;
  const rem = remaining(victim);
  const theirs = best.speed ?? mySpeed ?? 1;
  const mine = mySpeed ?? best.speed ?? 1;
  let keep = best.stalled ? 0 : Math.ceil((rem * theirs) / Math.max(1, theirs + mine));
  if (keep > 0) keep = Math.min(Math.max(keep, 1), rem - 1);
  const mid = victim.pos + keep;
  const thief: Segment = { start: mid, end: victim.end, pos: mid };
  const i = segments.indexOf(victim);
  victim.end = mid - 1;
  if (victim.end < victim.start) segments.splice(i, 1, thief); // it had not written a byte yet
  else segments.splice(i + 1, 0, thief);
  return { segment: thief, from: best, all: keep === 0 };
}

/** Join finished neighbours, so the list stays short however many pieces were handed out. */
export function joinFinished(segments: Segment[], busy: { has(s: Segment): boolean }): void {
  let w = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const prev = segments[w - 1];
    if (prev && isComplete(prev) && isComplete(s) && !busy.has(prev) && !busy.has(s)) {
      prev.end = s.end;
      prev.pos = s.end + 1;
    } else {
      segments[w++] = s;
    }
  }
  segments.length = w;
}

/** True if segments are sorted, contiguous, non-overlapping, cover 0..size-1 and have sane pos values. */
export function validateSegments(segments: unknown, size: number): segments is Segment[] {
  if (!Array.isArray(segments)) return false;
  if (size === 0) return segments.length === 0;
  let expected = 0;
  for (const s of segments) {
    if (!s || !Number.isSafeInteger(s.start) || !Number.isSafeInteger(s.end) || !Number.isSafeInteger(s.pos)) return false;
    if (s.start !== expected || s.end < s.start) return false;
    if (s.pos < s.start || s.pos > s.end + 1) return false;
    expected = s.end + 1;
  }
  return expected === size;
}
