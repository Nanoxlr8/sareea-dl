/** The list model of the window: views, order, groups, search, and that a selection never holds what is not on the list. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ViewItem } from '../src/app/api.ts';
import { parseQuery } from '../src/renderer/search.ts';
import { Store } from '../src/renderer/store.ts';

let n = 0;
function item(name: string, patch: Partial<ViewItem> = {}): ViewItem {
  n++;
  return {
    id: name, url: `https://files.example.com/${name}`, name, dir: 'C:\\D', path: null, status: 'done', held: false, size: 1000, downloaded: 0, speed: 0, eta: null,
    createdAt: new Date(Date.now() - n * 1000).toISOString(), finishedAt: null, errorCode: null, error: null, retryAt: null, resumable: true, connections: 8, hadHeaders: false,
    category: 'other', sha256: null, expectedSha256: null, hashing: null, speedLimitKiBps: 0, priority: 'normal', order: n, startAt: null, ...patch,
  };
}
function storeOf(...items: ViewItem[]): Store {
  const s = new Store();
  s.apply({ upserts: items, removed: [] });
  s.rebuild();
  return s;
}

describe('the list', () => {
  it('puts what runs first, then the queue in its own order, then the rest by age, with a title for each group', () => {
    const s = storeOf(
      item('done'),
      item('low', { status: 'queued', priority: 'low', order: 1 }),
      item('second', { status: 'queued', order: 3 }),
      item('first', { status: 'paused', held: true, order: 2 }),
      item('high', { status: 'queued', priority: 'high', order: 9 }),
      item('run', { status: 'waiting' }),
      item('old', { createdAt: '2020-01-01T00:00:00.000Z' }),
    );
    assert.deepEqual(s.order, ['run', 'high', 'first', 'second', 'low', 'done', 'old']);
    assert.deepEqual(s.rebuild().filter((r) => r.kind === 'group').map((r) => r.key), ['g:now', 'g:waiting', 'g:today', 'g:older']);
    assert.deepEqual(['all', 'active', 'queue', 'done', 'failed'].map((v) => s.counts.get(v as 'all') ?? 0), [7, 1, 4, 2, 0]);
  });
  it('is put in order again only when something changed that can move a row', () => {
    const a = item('a', { status: 'downloading' });
    const s = storeOf(a, item('b'));
    assert.equal(s.apply({ upserts: [{ ...a, downloaded: 500, speed: 9, eta: 1 }], removed: [] }).reorder, false);
    assert.equal(s.apply({ upserts: [{ ...a, status: 'done' }], removed: [] }).reorder, true);
    assert.equal(s.apply({ upserts: [], removed: ['b'] }).reorder, true);
  });
  it('sorts names like a person: part 2 before part 10', () => {
    const s = storeOf(item('part 10'), item('Part 2'), item('part 1'));
    s.sort = 'name';
    s.rebuild();
    assert.deepEqual(s.order, ['part 1', 'Part 2', 'part 10']);
  });
});

describe('a selection never holds a file that is not on the list', () => {
  const start = (): Store => {
    const s = storeOf(item('film.mp4', { category: 'video' }), item('song.mp3', { category: 'music' }), item('bad.zip', { status: 'error' }));
    for (const id of s.order) s.selected.add(id);
    s.cursor = s.anchor = 'song.mp3';
    return s;
  };
  it('after a search', () => {
    const s = start();
    s.query = 'film';
    s.rebuild();
    assert.deepEqual([...s.selected], ['film.mp4']);
    assert.equal(s.cursor, null);
    assert.equal(s.anchor, null);
  });
  it('after going to another view', () => {
    const s = start();
    s.view = 'failed';
    s.rebuild();
    assert.deepEqual([...s.selected], ['bad.zip']);
  });
  it('after the file was removed elsewhere, or left the view by itself', () => {
    const s = start();
    s.view = 'failed';
    s.rebuild();
    s.apply({ upserts: [item('bad.zip', { status: 'downloading' })], removed: ['film.mp4'] });
    s.rebuild();
    assert.deepEqual([...s.selected], []);
  });
});

describe('search', () => {
  const all = [
    item('Week 07 lecture.mp4', { category: 'video', size: 2 * 1024 ** 3, url: 'https://media.academy.example/w7' }),
    item('week-08.mp4', { category: 'video', size: 5 * 1024 ** 2, status: 'error' }),
    item('محاضرة المحاسبة.pdf', { category: 'documents', size: null, status: 'paused' }),
  ];
  const find = (q: string): number[] => {
    const p = parseQuery(q);
    return all.flatMap((it, i) => (!p || p(it) ? [i] : []));
  };
  it('finds words, phrases and filters, in English and Arabic', () => {
    assert.deepEqual(find('WEEK'), [0, 1]);
    assert.deepEqual(find('"week 07"'), [0]);
    assert.deepEqual(find('type:video size>1gb'), [0]);
    assert.deepEqual(find('size<10mb'), [1]);
    assert.deepEqual(find('site:academy'), [0]);
    assert.deepEqual(find('is:failed'), [1]);
    assert.deepEqual(find('نوع:مستند'), [2]);
    assert.deepEqual(find('المحاسبة'), [2]);
    assert.deepEqual(find('-type:video'), [2]);
    assert.deepEqual(find('week -07'), [1]);
  });
  it('does not empty the list while a filter is still being typed, and says no to one that does not exist', () => {
    assert.deepEqual(find('type:'), [0, 1, 2]);
    assert.deepEqual(find('   '), [0, 1, 2]);
    assert.deepEqual(find('type:nonsense'), []);
  });
});
