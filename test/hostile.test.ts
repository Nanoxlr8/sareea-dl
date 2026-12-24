/** Servers and disks that misbehave. Each case failed, froze or destroyed data before (see docs/engine.md). */
import { after, afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { Download, Limiter } from '../src/index.ts';
import type { DownloadOptions, DownloadError, ProgressInfo, WarningInfo } from '../src/index.ts';
import { openFirst } from '../src/probe.ts';
import { startHostile } from './hostile.ts';
import type { Habits, Hostile } from './hostile.ts';
import { makeBuffer, rmDir, sha256, tmpDir, waitFor } from './helpers.ts';

const MiB = 1024 * 1024;
const FILE = makeBuffer(12 * MiB, 31);
const LOGIN = Buffer.from('<html><form>Please sign in</form></html>');
const TEST = { retryBaseDelayMs: 10, minSegmentSize: 256 * 1024, stealMinSize: 256 * 1024 };

const servers: Hostile[] = [];
const dirs: string[] = [];
const serve = async (h: Partial<Habits> = {}): Promise<Hostile> => {
  const s = await startHostile({ body: FILE, ...h });
  servers.push(s);
  return s;
};
const newDir = (): string => {
  const d = tmpDir();
  dirs.push(d);
  return d;
};
after(async () => {
  for (const s of servers) await s.close();
  for (const d of dirs) rmDir(d);
});

interface Outcome {
  d: Download;
  state: string;
  dir: string;
  warnings: string[];
  states: string[];
}
async function fetchIt(url: string, opts: Partial<DownloadOptions> = {}): Promise<Outcome> {
  const dir = opts.dir ?? newDir();
  const d = new Download({ url, dir, connections: 8, ...TEST, ...opts });
  const warnings: string[] = [];
  const states: string[] = [];
  d.on('warning', (w: WarningInfo) => warnings.push(w.code));
  d.on('state', (s: string) => states.push(s));
  const state = await d.start();
  return { d, state, dir, warnings, states };
}
function assertWhole(o: Outcome, body: Buffer = FILE): void {
  assert.equal(o.state, 'done', `${o.d.error?.code}: ${o.d.error?.message}`);
  assert.equal(sha256(fs.readFileSync(o.d.path as string)), sha256(body));
}
/** Fetch part of the file, then stop, as an app that is closed. */
async function part(url: string, bytes: number, opts: Partial<DownloadOptions> = {}): Promise<{ dir: string; partPath: string; downloaded: number }> {
  const dir = opts.dir ?? newDir();
  const d = new Download({ url, dir, connections: 4, limiters: [new Limiter(20 * MiB)], ...TEST, ...opts });
  const enough = waitFor<ProgressInfo>(d, 'progress', (p) => p.downloaded >= bytes);
  void d.start();
  await enough;
  await d.pause();
  return { dir, partPath: d.partPath as string, downloaded: d.getProgress().downloaded };
}

describe('servers that say one thing and do another', () => {
  it('HEAD says 0 bytes: nobody asks HEAD', async () => {
    const s = await serve();
    assertWhole(await fetchIt(`${s.url}/a.bin`));
    assert.equal(s.heads, 0);
  });

  it('no length, no ranges', async () => {
    const s = await serve({ noRanges: true, noLength: true });
    const o = await fetchIt(`${s.url}/a.bin`);
    assertWhole(o);
    assert.deepEqual(o.warnings, ['single-connection']);
  });

  it('an empty file (which answers 416 to a range)', async () => {
    const s = await serve({ body: Buffer.alloc(0) });
    const o = await fetchIt(`${s.url}/empty.txt`);
    assertWhole(o, Buffer.alloc(0));
  });

  it('ranges cut to 1 MiB', async () => {
    const s = await serve({ capRange: MiB });
    assertWhole(await fetchIt(`${s.url}/a.bin`));
  });

  it('two back-ends with different ETags for the same file', async () => {
    const s = await serve({ etag: (n) => `"node-${n % 2}"` });
    const o = await fetchIt(`${s.url}/a.bin`);
    assertWhole(o);
  });

  it('a new ETag with every answer', async () => {
    const s = await serve({ etag: (n) => `"${n}"` });
    assertWhole(await fetchIt(`${s.url}/a.bin`));
  });

  it('another file behind the second ETag: stops instead of mixing the two', async () => {
    const other = makeBuffer(FILE.length, 99);
    const s = await serve({ rate: 4 * MiB, etag: (n) => (n === 1 ? '"a"' : '"b"'), bodyOf: (n) => (n === 1 ? FILE : other) });
    const o = await fetchIt(`${s.url}/a.bin`);
    assert.equal(o.state, 'error');
    assert.equal(o.d.error?.code, 'changed');
  });

  it('a whole reply now and then where a part was asked for: progress is kept', async () => {
    const s = await serve({ wholeFor: (n) => n === 3 || n === 5 });
    const o = await fetchIt(`${s.url}/a.bin`);
    assertWhole(o);
    assert.equal(o.d.mode, 'multi');
  });

  it('claims ranges but never honours them', async () => {
    const s = await serve({ wholeFor: () => true, rate: 24 * MiB });
    const o = await fetchIt(`${s.url}/a.bin`);
    assertWhole(o);
    assert.deepEqual(o.warnings, ['single-connection']);
  });

  it('answers "from byte 0" with a plain 200, as Apache does: still several connections', async () => {
    const s = await serve({ wholeFor: (n) => n === 1, rate: 8 * MiB });
    const o = await fetchIt(`${s.url}/a.bin`);
    assertWhole(o);
    assert.equal(o.d.mode, 'multi');
    assert.ok(s.gets.length >= 6, `only ${s.gets.length} requests`);
  });

  it('compresses the file although nobody asked', async () => {
    const text = Buffer.from('hello world '.repeat(5000));
    const s = await serve({ body: gzipSync(text), noRanges: true, mime: 'text/plain', headers: { 'content-encoding': 'gzip' } });
    assertWhole(await fetchIt(`${s.url}/a.txt`), text);
  });

  it('turns away programs it does not know', async () => {
    const s = await serve({
      first: (req, res) => {
        if (/^Mozilla\/5\.0 .*Chrome\//.test(req.headers['user-agent'] ?? '')) return false;
        res.writeHead(403).end();
        return true;
      },
    });
    assertWhole(await fetchIt(`${s.url}/a.bin`));
  });

  it('a link that works once: the first request is the download', async () => {
    const s = await serve({
      first: (_req, res, n) => {
        if (n === 1) return false;
        res.writeHead(403).end();
        return true;
      },
    });
    assertWhole(await fetchIt(`${s.url}/a.bin`));
  });

  it('keeps the password through a redirect on the same server', async () => {
    const s = await serve({
      first: (req, res) => {
        if (req.headers.authorization !== 'Basic ' + Buffer.from('me:p@ss').toString('base64')) res.writeHead(401).end();
        else if (req.url === '/start') res.writeHead(302, { location: '/real.bin' }).end();
        else return false;
        return true;
      },
    });
    const o = await fetchIt(`${s.url.replace('//', '//me:p%40ss@')}/start`);
    assertWhole(o);
    assert.ok(!o.d.url.includes('p%40ss'), 'the password is not part of the stored link');
  });
});

describe('servers that allow few connections', () => {
  for (const status of [503, 403, 429]) {
    it(`2 connections, the rest get ${status}`, async () => {
      const s = await serve({ maxOpen: 2, refuseWith: status, rate: 8 * MiB });
      const o = await fetchIt(`${s.url}/a.bin`);
      assertWhole(o);
      assert.ok(o.warnings.includes('fewer-connections'));
      assert.ok(!o.states.includes('waiting'), 'the download itself never stopped');
      assert.ok(s.refused < 40, `turned away ${s.refused} times`);
    });
  }
});

describe('outages', () => {
  it('waits for a server that went away and continues where it was', async () => {
    const s = await serve({ rate: 4 * MiB });
    const d = new Download({ url: `${s.url}/a.bin`, dir: newDir(), connections: 4, ...TEST, retryBaseDelayMs: 100 });
    const started = waitFor<ProgressInfo>(d, 'progress', (p) => p.downloaded > 2 * MiB);
    const run = d.start();
    await started;
    const waiting = waitFor<string>(d, 'state', (x) => x === 'waiting');
    await s.down();
    await waiting;
    assert.equal(d.waiting?.code, 'network');
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(d.state, 'waiting', 'not an error, however long it takes');
    s.habits.rate = undefined;
    await s.up();
    d.retryNow();
    assert.equal(await run, 'done');
    assert.equal(sha256(fs.readFileSync(d.path as string)), sha256(FILE));
    assert.ok(d.stats.bytesFetched < FILE.length * 1.3, 'kept what it had');
  });

  it('waits while the PC has no network, gives up on a server that is not there', async () => {
    let online = false;
    const d = new Download({ url: 'http://127.0.0.1:1/a.bin', dir: newDir(), ...TEST, retryBaseDelayMs: 1, maxTries: 3, isOnline: () => online });
    const run = d.start();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(d.state, 'waiting');
    online = true;
    d.retryNow();
    assert.equal(await run, 'error');
    assert.equal(d.error?.code, 'network');
  });

  it('reports a name that does not exist as such, never with an empty text', async () => {
    const o = await fetchIt('http://no-such-host.invalid/a.bin', { maxTries: 2, retryBaseDelayMs: 1 });
    assert.equal(o.d.error?.code, 'dns');
    assert.ok((o.d.error?.message ?? '').length > 5);
  });

  it('one slow connection does not hold up the end', async () => {
    const s = await serve({ rate: 6 * MiB, slow: { nth: 3, rate: 30 * 1024 } });
    const t0 = performance.now();
    assertWhole(await fetchIt(`${s.url}/a.bin`, { connections: 4 }));
    const secs = (performance.now() - t0) / 1000;
    assert.ok(secs < 6, `${secs.toFixed(1)} s, the slow piece alone would have taken over 30 s`);
  });
});

describe('partial data is never thrown away by itself', () => {
  const page = (s: Hostile) => {
    s.habits = { body: LOGIN, mime: 'text/html', noRanges: true };
  };

  it('a sign-in page in place of the file', async () => {
    const s = await serve();
    const p = await part(`${s.url}/movie.mkv`, 4 * MiB);
    const before = fs.readFileSync(p.partPath);
    page(s);
    const o = await fetchIt(`${s.url}/movie.mkv`, { dir: p.dir, fileName: 'movie.mkv', partPath: p.partPath });
    assert.equal(o.state, 'error');
    assert.equal(o.d.error?.code, 'webPage');
    assert.ok(before.equals(fs.readFileSync(p.partPath)), 'not a byte was touched');
    assert.deepEqual(fs.readdirSync(p.dir).sort(), ['movie.mkv.part', 'movie.mkv.sareea.json']);
  });

  it('a web page for a first download of a file', async () => {
    const s = await serve();
    page(s);
    const o = await fetchIt(`${s.url}/invoice.pdf`);
    assert.equal(o.d.error?.code, 'webPage');
    assert.deepEqual(fs.readdirSync(o.dir), []);
  });

  it('a web page is fine when a web page was asked for', async () => {
    const s = await serve();
    page(s);
    assertWhole(await fetchIt(`${s.url}/article`), LOGIN);
  });

  it('an expired link, then a new one for the same file', async () => {
    const s = await serve();
    const p = await part(`${s.url}/a.bin?sig=1`, 4 * MiB);
    s.habits.first = (req, res) => {
      if (!req.url?.includes('sig=1')) return false;
      res.writeHead(403).end();
      return true;
    };
    const old = await fetchIt(`${s.url}/a.bin?sig=1`, { dir: p.dir, partPath: p.partPath });
    assert.equal(old.d.error?.code, 'expired');
    const renewed = await fetchIt(`${s.url}/a.bin?sig=2`, { dir: p.dir, partPath: p.partPath });
    assertWhole(renewed);
    assert.ok(renewed.d.stats.bytesFetched < FILE.length - p.downloaded + 2 * MiB, 'only the rest was fetched');
    assert.deepEqual(fs.readdirSync(p.dir), ['a.bin']);
  });

  it('a new link to another file of the same size', async () => {
    const s = await serve();
    const p = await part(`${s.url}/a.bin?sig=1`, 4 * MiB);
    s.habits = { body: makeBuffer(FILE.length, 5), etag: () => '"other"' };
    const o = await fetchIt(`${s.url}/a.bin?sig=2`, { dir: p.dir, partPath: p.partPath });
    assert.equal(o.d.error?.code, 'changed');
    assert.ok(fs.existsSync(p.partPath));
  });

  it('another file of the same size behind the same link, from a server that names no version', async () => {
    const s = await serve({ etag: () => '' });
    const p = await part(`${s.url}/a.bin`, 4 * MiB);
    s.habits.body = makeBuffer(FILE.length, 5);
    const o = await fetchIt(`${s.url}/a.bin`, { dir: p.dir, partPath: p.partPath });
    assert.equal(o.d.error?.code, 'changed');
    assert.ok(fs.existsSync(p.partPath));
  });

  it('a server without ranges: continuing means reading from the first byte again, not an error', async () => {
    const s = await serve({ noRanges: true, rate: 20 * MiB });
    const p = await part(`${s.url}/a.bin`, 4 * MiB);
    assertWhole(await fetchIt(`${s.url}/a.bin`, { dir: p.dir, partPath: p.partPath }));
    assert.deepEqual(fs.readdirSync(p.dir), ['a.bin']);
  });

  it('a file that changed its size', async () => {
    const s = await serve();
    const p = await part(`${s.url}/a.bin`, 4 * MiB);
    s.habits = { body: makeBuffer(FILE.length + 5, 5), etag: () => '"v2"' };
    const o = await fetchIt(`${s.url}/a.bin`, { dir: p.dir, partPath: p.partPath });
    assert.equal(o.d.error?.code, 'changed');
    assert.ok(fs.existsSync(p.partPath));
  });

  it('pausing and continuing the same object many times', async () => {
    const s = await serve({ rate: 2 * MiB });
    const d = new Download({ url: `${s.url}/a.bin`, dir: newDir(), connections: 6, ...TEST });
    for (let i = 0; i < 12; i++) {
      const run = d.start();
      await new Promise((r) => setTimeout(r, 30 + i * 15));
      await d.pause();
      assert.equal(await run, 'paused');
    }
    s.habits.rate = undefined;
    assert.equal(await d.start(), 'done');
    assert.equal(sha256(fs.readFileSync(d.path as string)), sha256(FILE));
  });
});

describe('the disk', () => {
  const real = { readFile: fs.promises.readFile, statfs: fs.promises.statfs };
  afterEach(() => {
    Object.assign(fs.promises, real);
  });
  const failRead = (code: string, times: number) => {
    let left = times;
    fs.promises.readFile = (async (...a: Parameters<typeof real.readFile>) => {
      if (String(a[0]).endsWith('.sareea.json') && left-- > 0) throw Object.assign(new Error(`${code}: simulated`), { code });
      return real.readFile(...a);
    }) as typeof fs.promises.readFile;
  };

  it('a progress file that can never be read ends in an error, not in an endless loop', async () => {
    const s = await serve();
    failRead('EIO', Infinity);
    const o = await fetchIt(`${s.url}/a.bin`);
    assert.equal(o.state, 'error');
    assert.equal(o.d.error?.code, 'folder');
  });

  it('a progress file that is locked for a moment is waited for', async () => {
    const s = await serve();
    const p = await part(`${s.url}/a.bin`, 4 * MiB);
    failRead('EBUSY', 3);
    const o = await fetchIt(`${s.url}/a.bin`, { dir: p.dir });
    assertWhole(o);
    assert.deepEqual(fs.readdirSync(p.dir), ['a.bin'], 'no second copy');
    assert.ok(o.d.stats.bytesFetched <= FILE.length - p.downloaded + 64 * 1024);
  });

  it('a very long Arabic name', async () => {
    const s = await serve({ body: FILE.subarray(0, 1000), headers: { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('ملف طويل جدا '.repeat(14))}.pdf` } });
    const o = await fetchIt(`${s.url}/x`);
    assertWhole(o, FILE.subarray(0, 1000));
    assert.ok(o.d.path?.endsWith('.pdf'));
  });

  it('not enough space is said before anything is written', async () => {
    const s = await serve();
    fs.promises.statfs = (async () => ({ bavail: 10, bsize: 4096, blocks: 1000 })) as unknown as typeof fs.promises.statfs;
    const o = await fetchIt(`${s.url}/a.bin`);
    assert.equal(o.d.error?.code, 'diskFull');
    assert.deepEqual(fs.readdirSync(o.dir), []);
  });

  it('writes stay near the front of the file', async () => {
    const s = await serve({ body: makeBuffer(48 * MiB, 3), rate: 8 * MiB });
    const d = new Download({ url: `${s.url}/a.bin`, dir: newDir(), connections: 4, ...TEST });
    const seen = waitFor<ProgressInfo>(d, 'progress', (p) => p.downloaded > MiB);
    const run = d.start();
    const p = await seen;
    const furthest = Math.max(...p.segments.filter((x) => x.pos > x.start).map((x) => x.pos));
    assert.ok(furthest <= 20 * MiB, `a connection already writes at ${furthest}`);
    await d.pause();
    await run;
  });

  it('the recorded progress is never ahead of the data', async () => {
    const s = await serve({ rate: 3 * MiB });
    const d = new Download({ url: `${s.url}/a.bin`, dir: newDir(), connections: 4, checkpointMs: 100, ...TEST });
    const run = d.start();
    let seen = 0;
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const file = d.partPath?.replace(/\.part$/, '.sareea.json');
      if (!d.partPath || !file || !fs.existsSync(file)) continue; // the first record comes after a moment
      seen++;
      const record = JSON.parse(fs.readFileSync(file, 'utf8')) as { segments: { start: number; pos: number }[] };
      const data = fs.readFileSync(d.partPath);
      for (const x of record.segments) assert.ok(data.subarray(x.start, x.pos).equals(FILE.subarray(x.start, x.pos)));
    }
    assert.ok(seen >= 3);
    await d.cancel(true);
    await run;
  });
});

describe('a response opened beforehand', () => {
  it('becomes the first connection of the download', async () => {
    const s = await serve({
      first: (_req, res, n) => {
        if (n === 1) return false;
        res.writeHead(403).end();
        return true;
      },
    });
    const opened = await openFirst(`${s.url}/once.bin`);
    assert.equal(opened.info.size, FILE.length);
    await new Promise((r) => setTimeout(r, 200));
    assertWhole(await fetchIt(`${s.url}/once.bin`, { opened }));
  });
});

describe('error texts', () => {
  it('carry a code for each kind of refusal', async () => {
    for (const [status, code] of [[401, 'auth'], [403, 'forbidden'], [404, 'notFound'], [410, 'expired'], [500, 'server']] as const) {
      const s = await serve({
        first: (_q, res) => {
          res.writeHead(status).end();
          return true;
        },
      });
      const o = await fetchIt(`${s.url}/a.bin`, { maxTries: 2, retryBaseDelayMs: 1 });
      const e = o.d.error as DownloadError;
      assert.equal(e.code, code);
      assert.deepEqual(fs.readdirSync(o.dir), []);
      assert.ok(path.isAbsolute(o.dir));
    }
  });
});
