import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Queue } from '../src/index.ts';
import type { ProgressInfo, QueueConstructorOptions } from '../src/index.ts';
import { makeBuffer, rmDir, sha256, startServer, tmpDir, waitFor } from './helpers.ts';
import type { TestServer } from './helpers.ts';

const MiB = 1024 * 1024;
const BIG = makeBuffer(8 * MiB, 14);
const DEAD = 'http://127.0.0.1:1';

describe('Queue', () => {
  const servers: TestServer[] = [];
  const dirs: string[] = [];
  const queues: Queue[] = [];
  after(async () => {
    for (const q of queues) await q.close();
    for (const s of servers) await s.close();
    for (const d of dirs) rmDir(d);
  });
  const newDir = () => {
    const d = tmpDir();
    dirs.push(d);
    return d;
  };
  const serve = async (buffer: Buffer) => {
    const s = await startServer({ buffer });
    servers.push(s);
    return s;
  };
  const queue = (o: QueueConstructorOptions = {}) => {
    const q = new Queue({ engine: { retryBaseDelayMs: 5, maxTries: 2 }, ...o });
    queues.push(q);
    return q;
  };
  const until = (q: Queue, id: string, bytes: number) =>
    new Promise<void>((resolve) => {
      const f = (i: string, p: ProgressInfo) => {
        if (i !== id || p.downloaded < bytes) return;
        q.off('progress', f);
        resolve();
      };
      q.on('progress', f);
    });
  const started = (q: Queue) => {
    const order: string[] = [];
    q.on('changed', (id: string) => q.get(id)?.status === 'probing' && order.at(-1) !== id && order.push(id));
    return order;
  };

  it('respects maxConcurrent, first in first out', async () => {
    const data = makeBuffer(4 * MiB, 11);
    const server = await serve(data);
    const dir = newDir();
    // The global limit keeps every download alive long enough for the overlap to be observable.
    const q = queue({ maxConcurrent: 2, limitBytesPerSec: 8 * MiB });
    const order = started(q);
    let most = 0;
    q.on('changed', () => (most = Math.max(most, q.list().filter((i) => ['probing', 'downloading', 'verifying'].includes(i.status)).length)));
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(q.add({ url: `${server.url}/f${i}.bin`, dir, connections: 2 }));
    await q.whenIdle();
    assert.equal(most, 2);
    assert.deepEqual(order, ids);
    for (const i of q.list()) assert.equal(sha256(fs.readFileSync(i.path as string)), sha256(data));
  });

  it('priority first, then the order, which can be changed', async () => {
    const server = await serve(makeBuffer(1000, 1));
    const dir = newDir();
    const q = queue({ maxConcurrent: 1 });
    const order = started(q);
    const add = (n: string, o = {}) => q.add({ url: `${server.url}/${n}`, dir, held: true, ...o });
    const [a, b, c, d, e] = [add('a'), add('b'), add('c'), add('d', { priority: 'high' }), add('e', { priority: 'low' })];
    q.reorder([c, b], a); // b and c keep their present order
    q.reorder([a], null);
    for (const i of [a, b, c, d, e]) q.resume(i);
    await q.whenIdle();
    assert.deepEqual(order, [d, b, c, a, e]);
  });

  it('pause, resume and cancel by id', async () => {
    const server = await serve(BIG);
    const dir = newDir();
    const q = queue({ maxConcurrent: 1, limitBytesPerSec: 3 * MiB });
    const [a, b, c] = ['a', 'b', 'c'].map((n) => q.add({ url: `${server.url}/${n}.bin`, dir }));
    await q.pause(b);
    await q.cancel(c, true);
    assert.equal(q.get(b)?.status, 'paused');
    assert.equal(q.get(c)?.status, 'cancelled');
    await until(q, a, 1);
    await q.pause(a);
    assert.equal(q.get(a)?.status, 'paused');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.bin.part', 'a.bin.sareea.json']);
    q.setLimit(0);
    q.resume(a);
    q.resume(b);
    await q.whenIdle();
    for (const i of [a, b]) assert.equal(sha256(fs.readFileSync(q.get(i)?.path as string)), sha256(BIG));
  });

  it('a limit for one download, changed while it runs', async () => {
    const server = await serve(BIG);
    const q = queue();
    const id = q.add({ url: `${server.url}/slow.bin`, dir: newDir(), speedLimitKiBps: 512 });
    await new Promise((r) => setTimeout(r, 700));
    assert.ok((q.get(id)?.downloaded ?? 0) < MiB, 'held back');
    q.setOptions(id, { speedLimitKiBps: 0 });
    await q.whenIdle();
    assert.equal(q.get(id)?.status, 'done');
  });

  it('does not start before startAt', async () => {
    const server = await serve(makeBuffer(1000, 1));
    const q = queue();
    const at = Date.now() + 400;
    const id = q.add({ url: `${server.url}/later.bin`, dir: newDir(), startAt: new Date(at).toISOString() });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(q.get(id)?.status, 'queued');
    await q.whenIdle();
    assert.ok(Date.parse(q.get(id)?.finishedAt as string) >= at);
  });

  it('keeps secrets out of its files', async () => {
    const server = await serve(makeBuffer(256 * 1024, 13));
    const data = newDir();
    const q = queue({ persistPath: path.join(data, 'queue.json') });
    const link = `${server.url.replace('//', '//user:HIDDEN-PASSWORD@')}/secret.bin`;
    const id = q.add({ url: link, dir: newDir(), headers: { Cookie: 'sid=SUPER-SECRET', Referer: 'https://example.com/page' } });
    q.add({ url: `${link}?2`, dir: newDir(), held: true });
    await q.whenIdle();
    await q.flush();
    const text = fs.readdirSync(data).map((f) => fs.readFileSync(path.join(data, f), 'utf8')).join('\n');
    for (const secret of ['SUPER-SECRET', 'HIDDEN-PASSWORD', 'example.com/page']) assert.ok(!text.includes(secret), secret);
    assert.equal(q.get(id)?.hadHeaders, true);
    assert.ok(server.seenHeaders.get('cookie')?.includes('sid=SUPER-SECRET'));
    assert.ok(server.seenHeaders.get('authorization')?.[0].startsWith('Basic '));
  });

  it('comes back after a restart: stopped, and knows what was running', async () => {
    const server = await serve(BIG);
    const file = path.join(newDir(), 'queue.json');
    const q1 = queue({ persistPath: file, limitBytesPerSec: 3 * MiB, maxConcurrent: 1 });
    const dir = newDir();
    const id = q1.add({ url: `${server.url}/reload.bin`, dir, connections: 2 });
    const queued = q1.add({ url: `${server.url}/next.bin`, dir });
    const held = q1.add({ url: `${server.url}/held.bin`, dir, held: true });
    await until(q1, id, MiB);
    await q1.close();

    const q2 = queue({ persistPath: file });
    assert.deepEqual(q2.list().map((i) => i.status), ['paused', 'paused', 'paused'], 'nothing starts by itself');
    assert.deepEqual(q2.interrupted, [id, queued]);
    assert.equal(q2.get(held)?.held, true);
    const had = q2.get(id)?.downloaded ?? 0;
    assert.ok(had >= MiB);
    q2.resume(id);
    await q2.whenIdle();
    assert.equal(sha256(fs.readFileSync(q2.get(id)?.path as string)), sha256(BIG));
    assert.equal(server.requests.filter((r) => r.url === '/reload.bin' && r.range === 'bytes=0-').length, 1, 'continued, not started over');
    await q2.close();
  });

  it('deleting after a restart removes the partial data too', async () => {
    const server = await serve(BIG);
    const file = path.join(newDir(), 'queue.json');
    const dir = newDir();
    const q1 = queue({ persistPath: file, limitBytesPerSec: 3 * MiB });
    const id = q1.add({ url: `${server.url}/junk.bin`, dir });
    await until(q1, id, MiB);
    await q1.close();
    assert.equal(fs.readdirSync(dir).length, 2);
    const q2 = queue({ persistPath: file });
    q2.trash(id);
    assert.equal(q2.get(id), null);
    await q2.purge(id);
    assert.deepEqual(fs.readdirSync(dir), []);
    await q2.close();
  });

  it('never deletes a file the list does not own', async () => {
    const dir = newDir();
    const other = path.join(newDir(), 'precious.part');
    fs.writeFileSync(other, 'x');
    const file = path.join(newDir(), 'queue.json');
    fs.writeFileSync(file, JSON.stringify({ version: 2, items: [{ id: 'a', url: `${DEAD}/x`, dir, status: 'paused', partPath: other }] }));
    const q = queue({ persistPath: file });
    q.trash('a');
    await q.purge('a');
    assert.ok(fs.existsSync(other));
    await q.close();
  });

  it('a removed running download comes back with an undo and goes on', async () => {
    const server = await serve(BIG);
    const q = queue({ limitBytesPerSec: 4 * MiB });
    const id = q.add({ url: `${server.url}/undo.bin`, dir: newDir() });
    await until(q, id, MiB);
    q.trash(id);
    assert.deepEqual(q.list(), []);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(q.restore(id));
    await waitFor(q, 'done');
    assert.equal(q.get(id)?.status, 'done');
    assert.equal(server.requests.filter((r) => r.range === 'bytes=0-').length, 1);
  });

  it('starting over keeps the row and drops the old data', async () => {
    const server = await serve(BIG);
    const dir = newDir();
    const q = queue({ limitBytesPerSec: 4 * MiB });
    const id = q.add({ url: `${server.url}/again.bin`, dir });
    await until(q, id, MiB);
    q.setLimit(0);
    await q.restart(id);
    await q.whenIdle();
    assert.equal(server.requests.filter((r) => r.range === 'bytes=0-').length, 2);
    await q.restart(id);
    await q.whenIdle();
    assert.deepEqual(q.list().map((i) => i.id), [id]);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['again (1).bin', 'again.bin'], 'a finished file is left alone');
  });

  it('finished downloads live in a file of their own', async () => {
    const server = await serve(makeBuffer(1000, 1));
    const data = newDir();
    const file = path.join(data, 'queue.json');
    const q = queue({ persistPath: file });
    const id = q.add({ url: `${server.url}/one.bin`, dir: newDir() });
    q.add({ url: `${server.url}/two.bin`, dir: newDir(), held: true });
    await q.whenIdle();
    await q.close();
    const ids = (f: string) => (JSON.parse(fs.readFileSync(path.join(data, f), 'utf8')) as { items: { id: string }[] }).items.map((i) => i.id);
    assert.deepEqual(ids('history.json'), [id]);
    assert.equal(ids('queue.json').length, 1);
    assert.equal(queue({ persistPath: file }).list().length, 2);
  });

  it('a damaged list comes back from the backup and is never written over', async () => {
    const data = newDir();
    const file = path.join(data, 'queue.json');
    const q = queue({ persistPath: file });
    for (let i = 0; i < 50; i++) q.add({ url: `${DEAD}/${i}`, dir: data, held: true });
    await q.flush();
    q.setOptions(q.list()[0].id, { priority: 'high' });
    await q.close();
    fs.writeFileSync(file, '');
    const q2 = queue({ persistPath: file });
    assert.equal(q2.restored, true);
    assert.equal(q2.list().length, 50);
    q2.add({ url: `${DEAD}/new`, dir: data, held: true });
    await q2.close();
    assert.ok(fs.readdirSync(data).some((f) => f.startsWith('queue.json.damaged-')));
    const q3 = queue({ persistPath: file });
    assert.equal(q3.restored, false);
    assert.equal(q3.list().length, 51);
  });

  it('reads the list of version 0.1', async () => {
    const dir = newDir();
    fs.writeFileSync(path.join(dir, 'old.bin.part'), 'x');
    fs.writeFileSync(path.join(dir, 'old.bin.sareea.json'), JSON.stringify({ url: `${DEAD}/old.bin` }));
    const file = path.join(newDir(), 'queue.json');
    const base = { dir, connections: 8, hadHeaders: false, headerNames: [], createdAt: '2025-01-01T00:00:00.000Z', speed: 0, eta: null };
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        items: [
          { ...base, id: 'a', url: `${DEAD}/old.bin`, name: 'old.bin', status: 'downloading', downloaded: 5, size: 10, path: null, error: null },
          { ...base, id: 'b', url: `${DEAD}/b`, name: 'b', status: 'done', downloaded: 5, size: 5, path: path.join(dir, 'b') },
          { ...base, id: 'c', url: `${DEAD}/c`, name: 'c', status: 'error', error: 'HTTP 500' },
          { id: 1 }, null,
        ],
      }),
    );
    const q = queue({ persistPath: file });
    assert.deepEqual(q.list().map((i) => [i.id, i.status, i.errorCode]), [['a', 'paused', null], ['b', 'done', null], ['c', 'error', 'unknown']]);
    assert.equal(q.get('a')?.partPath, path.join(dir, 'old.bin.part'));
    await q.close();
  });

  it('reports what failed with a code', async () => {
    const server = await serve(makeBuffer(1024, 16));
    const q = queue();
    const failed: string[] = [];
    q.on('failed', (id: string) => failed.push(id));
    const id = q.add({ url: `${server.url}/missing`, dir: newDir() });
    await q.whenIdle();
    assert.equal(q.get(id)?.status, 'error');
    assert.equal(q.get(id)?.errorCode, 'notFound');
    assert.deepEqual(failed, [id]);
  });

  it('computes a hash when asked', async () => {
    const server = await serve(BIG);
    const q = queue();
    const id = q.add({ url: `${server.url}/h.bin`, dir: newDir() });
    await q.whenIdle();
    assert.equal(q.get(id)?.sha256, null);
    await q.computeHash(id);
    assert.equal(q.get(id)?.sha256, sha256(BIG));
    assert.equal(q.get(id)?.hashing, null);
  });

  it('finds a link that is already in the list', () => {
    const q = queue();
    const id = q.add({ url: 'https://a:b@example.com/x.zip', dir: tmpDirName, held: true });
    assert.equal(q.findUnfinished('https://example.com/x.zip')?.id, id);
    assert.equal(q.findUnfinished('https://example.com/y.zip'), null);
    assert.throws(() => q.add({ url: 'file:///c:/secret.txt', dir: '.' }), /http/i);
  });

  it('stays quick with 5000 downloads', async () => {
    const data = newDir();
    const q = queue({ persistPath: path.join(data, 'queue.json'), maxConcurrent: 1 });
    const t0 = performance.now();
    for (let i = 0; i < 5000; i++) {
      q.findUnfinished(`${DEAD}/${i}`);
      q.add({ url: `${DEAD}/${i}`, dir: data, held: true });
    }
    assert.ok(performance.now() - t0 < 1500, `${Math.round(performance.now() - t0)} ms`);
    await q.close();
  });
});

const tmpDirName = path.resolve('unused');
