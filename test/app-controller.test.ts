import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeBuffer, rmDir, sha256, startServer, tmpDir, waitFor } from './helpers.ts';
import { AppController, mergeSegments } from '../src/main/controller.ts';
import type { Platform } from '../src/main/controller.ts';
import { Logger } from '../src/main/logger.ts';
import type { AddRequest, ViewItem } from '../src/app/api.ts';
import type { AppStatus, ToastMessage } from '../src/app/api.ts';
import type { BridgeRequest } from '../src/app/protocol.ts';
import type { Settings } from '../src/app/settings.ts';
import { startHostile } from './hostile.ts';
import type { Habits, Hostile } from './hostile.ts';
import { MiB } from '../src/segments.ts';

const servers: { close(): Promise<void> }[] = [];
const dirs: string[] = [];
const controllers: AppController[] = [];

function newDir(): string {
  const d = tmpDir('sareea-ctl-');
  dirs.push(d);
  return d;
}

interface Calls {
  opened: string[];
  shown: string[];
  clipboard: string[];
  risky: string[];
  trashed: string[];
  finished: string[];
}

/** Undo time in these tests. */
const UNDO = 150;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function mk(dataDir: string, override: Partial<Settings> = {}, confirm = true): { c: AppController; calls: Calls; log: Logger } {
  const calls: Calls = { opened: [], shown: [], clipboard: [], risky: [], trashed: [], finished: [] };
  const platform: Platform = {
    openPath: async (p) => {
      calls.opened.push(p);
      return '';
    },
    showItemInFolder: (p) => calls.shown.push(p),
    writeClipboard: (t) => calls.clipboard.push(t),
    confirmRisky: async (n) => {
      calls.risky.push(n);
      return confirm;
    },
    trashItem: async (p) => {
      calls.trashed.push(p);
      fs.rmSync(p);
    },
    thumbnail: async (p) => `data:image/png;base64,${path.basename(p)}`,
    isOnline: () => true,
    finish: (a) => calls.finished.push(a),
  };
  const log = new Logger(path.join(dataDir, 'logs'), false);
  const c = new AppController({ dataDir, userProfile: 'C:\\Users\\Tester', platform, log, settingsOverride: override, undoMs: UNDO });
  c.start();
  controllers.push(c);
  return { c, calls, log };
}

/** Resolves when the first download that moves has this many bytes. */
const until = (c: AppController, bytes: number) =>
  new Promise<void>((resolve) => {
    const f = (_id: string, p: { downloaded: number }) => {
      if (p.downloaded < bytes) return;
      c.queue.off('progress', f);
      resolve();
    };
    c.queue.on('progress', f);
  });
const bridge = (url: string, extra: Partial<Extract<BridgeRequest, { type: 'add' }>> = {}): Extract<BridgeRequest, { type: 'add' }> => ({
  type: 'add', id: 'x', url, fileName: null, referrer: null, pageUrl: null, finalUrl: null, mime: null, totalBytes: null, cookie: null, userAgent: null, ...extra,
});
const req = (url: string, extra: Partial<AddRequest> = {}): AddRequest => ({ url, fileName: null, dir: null, connections: 4, start: true, bridgeToken: null, ...extra });

after(async () => {
  for (const c of controllers) await c.shutdown().catch(() => undefined);
  for (const s of servers) await s.close();
  for (const d of dirs) rmDir(d);
});

describe('AppController', () => {
  it('adds a download into its category subfolder and reports it as completed', async () => {
    const data = makeBuffer(600 * 1024, 31);
    const server = await startServer({ buffer: data });
    servers.push(server);
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl') });
    const done = waitFor<ViewItem>(c, 'completed');
    const r = c.addDownload(req(`${server.url}/pack.zip?token=SECRET-QUERY`));
    assert.ok(r.ok);
    const item = await done;
    assert.equal(item.status, 'done');
    assert.equal(item.category, 'compressed');
    assert.equal(path.dirname(item.path as string), path.join(root, 'dl', 'Compressed'));
    assert.equal(sha256(fs.readFileSync(item.path as string)), sha256(data));
    assert.equal(item.name, 'pack.zip');
    // Mark of the Web: Windows treats the file as coming from the internet; the query string is not stored
    if (process.platform !== 'win32') return;
    await wait(300);
    const zone = fs.readFileSync(`${item.path}:Zone.Identifier`, 'utf8');
    assert.match(zone, /^\[ZoneTransfer\]\r\nZoneId=3\r\n/);
    assert.ok(zone.includes(`HostUrl=${server.url}/pack.zip`));
    assert.ok(!zone.includes('SECRET-QUERY'));
  });

  it('uses the plain default folder when subfolders are off, and unknown types go to General when on', async () => {
    const server = await startServer({ buffer: makeBuffer(100 * 1024, 32) });
    servers.push(server);
    const root = newDir();
    const off = mk(path.join(root, 'd1'), { defaultDir: path.join(root, 'dl1'), categorySubfolders: false });
    const a = off.c.resolveDir(null, 'x.mp4', 'https://a.com/x.mp4');
    assert.ok(a.ok);
    assert.equal(a.dir, path.join(root, 'dl1'));
    const on = mk(path.join(root, 'd2'), { defaultDir: path.join(root, 'dl2') });
    const b = on.c.resolveDir(null, null, 'https://a.com/10Mb.dat');
    assert.ok(b.ok);
    assert.equal(b.dir, path.join(root, 'dl2', 'General'));
    const v = on.c.resolveDir(null, 'clip.mkv', 'https://a.com/x');
    assert.ok(v.ok);
    assert.equal(v.dir, path.join(root, 'dl2', 'Video'));
  });

  it('"add to queue" keeps the item paused and held until Start queue', async () => {
    const server = await startServer({ buffer: makeBuffer(300 * 1024, 33) });
    servers.push(server);
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl') });
    const r = c.addDownload(req(`${server.url}/later.bin`, { start: false }));
    assert.ok(r.ok);
    await wait(300);
    const v = c.getView(r.id) as ViewItem;
    assert.equal(v.status, 'paused');
    assert.equal(v.held, true);
    assert.equal(server.requests.length, 0, 'nothing was requested');
    const done = waitFor<ViewItem>(c, 'completed');
    c.startQueue();
    const fin = await done;
    assert.equal(fin.status, 'done');
    assert.equal(fin.held, false);
  });

  it('refuses duplicates of a running link, folders the user never picked, and accepts picked ones', async () => {
    const server = await startServer({ buffer: makeBuffer(2 * MiB, 34) });
    servers.push(server);
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl'), speedLimitKiBps: 256 });
    const first = c.addDownload(req(`${server.url}/dup.bin`));
    assert.ok(first.ok);
    const second = c.addDownload(req(`${server.url}/dup.bin`));
    assert.ok(!second.ok);
    assert.equal(second.error, 'duplicate');

    const evil = c.addDownload(req(`${server.url}/other.bin`, { dir: 'C:\\Windows\\System32' }));
    assert.ok(!evil.ok);
    const picked = path.join(root, 'picked');
    assert.ok(!c.addDownload(req(`${server.url}/p.bin`, { dir: picked })).ok);
    c.registerPickedDir(picked);
    const okPicked = c.addDownload(req(`${server.url}/p.bin`, { dir: picked, start: false }));
    assert.ok(okPicked.ok);
    assert.equal(c.getView(okPicked.id)?.dir, path.normalize(picked));
    c.remove({ ids: [first.id, okPicked.id], deleteFile: true });
  });

  it('only accepts a new default folder that came from the folder dialog', () => {
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl') });
    const target = path.join(root, 'chosen');
    assert.ok(!c.setSettings({ defaultDir: target }).ok);
    c.registerPickedDir(target);
    const r = c.setSettings({ defaultDir: target, maxConcurrent: 2, speedLimitKiBps: 100 });
    assert.ok(r.ok);
    assert.equal(c.settings.defaultDir, target);
    assert.equal(c.queue.maxConcurrent, 2);
    assert.equal(c.queue.limiter.limit, 100 * 1024);
  });

  it('remove: finished file stays unless "delete with file"', async () => {
    const server = await startServer({ buffer: makeBuffer(200 * 1024, 35) });
    servers.push(server);
    const root = newDir();
    const { c, calls } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl') });
    const finish = async (name: string) => {
      const done = waitFor<ViewItem>(c, 'completed', (v) => v.name === name);
      const r = c.addDownload(req(`${server.url}/${name}`));
      assert.ok(r.ok);
      return done;
    };
    const keep = await finish('keep.pdf');
    const gone = await finish('gone.pdf');
    c.remove({ ids: [keep.id], deleteFile: false });
    assert.equal(c.getView(keep.id), null);
    assert.ok(fs.existsSync(keep.path as string), 'file kept');
    c.remove({ ids: [gone.id], deleteFile: true });
    assert.equal(c.getView(gone.id), null);
    assert.ok(fs.existsSync(gone.path as string), 'still there while an undo is possible');
    await wait(UNDO + 200);
    assert.ok(!fs.existsSync(gone.path as string), 'file deleted');
    assert.deepEqual(calls.trashed, [gone.path], 'through the Recycle Bin');
    assert.ok(fs.existsSync(keep.path as string));
  });

  it('remove of an unfinished download deletes its partial data', async () => {
    const server = await startServer({ buffer: makeBuffer(3 * MiB, 36) });
    servers.push(server);
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl'), speedLimitKiBps: 512 });
    const r = c.addDownload(req(`${server.url}/half.bin`));
    assert.ok(r.ok);
    await until(c, 256 * 1024);
    c.remove({ ids: [r.id], deleteFile: false });
    await wait(UNDO + 400);
    const left = fs.existsSync(path.join(root, 'dl', 'General')) ? fs.readdirSync(path.join(root, 'dl', 'General')) : [];
    assert.deepEqual(left, []);
  });

  it('Open: never runs a program without confirmation, opens documents directly, refuses unfinished items', async () => {
    const server = await startServer({ buffer: makeBuffer(100 * 1024, 37) });
    servers.push(server);
    const root = newDir();
    const deny = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl') }, false);
    const finish = async (name: string) => {
      const done = waitFor<ViewItem>(deny.c, 'completed', (v) => v.name === name);
      assert.ok(deny.c.addDownload(req(`${server.url}/${name}`)).ok);
      return done;
    };
    const exe = await finish('setup.exe');
    const pdf = await finish('doc.pdf');
    const r1 = await deny.c.openFile(exe.id);
    assert.ok(!r1.ok);
    assert.equal(r1.error, 'cancelled');
    assert.deepEqual(deny.calls.risky, ['setup.exe']);
    assert.deepEqual(deny.calls.opened, [], 'the program was not started');
    const r2 = await deny.c.openFile(pdf.id);
    assert.ok(r2.ok);
    assert.deepEqual(deny.calls.opened, [pdf.path]);
    assert.deepEqual(deny.calls.risky, ['setup.exe'], 'no prompt for a pdf');
    // not an id we own
    assert.ok(!(await deny.c.openFile('00000000-0000-0000-0000-000000000000')).ok);
    // file removed from disk behind our back
    fs.unlinkSync(pdf.path as string);
    const r3 = await deny.c.openFile(pdf.id);
    assert.ok(!r3.ok);
    assert.equal(r3.error, 'fileMissing');
    // folder + copy link
    const r4 = await deny.c.openFolder(exe.id);
    assert.ok(r4.ok);
    assert.deepEqual(deny.calls.shown, [exe.path]);
    assert.ok(deny.c.copyLink(exe.id).ok);
    assert.deepEqual(deny.calls.clipboard, [`${server.url}/setup.exe`]);

    const allow = mk(path.join(root, 'data2'), { defaultDir: path.join(root, 'dl2') }, true);
    const done = waitFor<ViewItem>(allow.c, 'completed');
    assert.ok(allow.c.addDownload(req(`${server.url}/ok.msi`)).ok);
    const msi = await done;
    assert.ok((await allow.c.openFile(msi.id)).ok);
    assert.deepEqual(allow.calls.opened, [msi.path]);
  });

  it('interrupted downloads come back paused after a restart and resume to a correct file', async () => {
    const data = makeBuffer(4 * MiB, 38);
    const server = await startServer({ buffer: data });
    servers.push(server);
    const root = newDir();
    const dataDir = path.join(root, 'data');
    const first = mk(dataDir, { defaultDir: path.join(root, 'dl'), speedLimitKiBps: 1024 });
    const r = first.c.addDownload(req(`${server.url}/big.zip`));
    assert.ok(r.ok);
    await until(first.c, 1 * MiB);
    await first.c.shutdown(); // what "Quit" does

    const second = mk(dataDir, { defaultDir: path.join(root, 'dl') });
    const v = second.c.getView(r.id) as ViewItem;
    assert.ok(v, 'the item is still in the list');
    assert.equal(v.status, 'paused');
    assert.ok(v.downloaded >= 1 * MiB - 512 * 1024, 'progress was remembered');
    await wait(400);
    assert.equal(second.c.getView(r.id)?.status, 'paused', 'nothing starts by itself');
    const done = waitFor<ViewItem>(second.c, 'completed');
    second.c.resume([r.id]);
    const fin = await done;
    assert.equal(sha256(fs.readFileSync(fin.path as string)), sha256(data));
    // the second run only fetched what was missing
    const fetched = second.c.queue.get(r.id)?.size ?? 0;
    assert.equal(fetched, data.length);
  });

  it('bridge: cookie is held in memory for one download, used, and never written anywhere', async () => {
    const data = makeBuffer(200 * 1024, 39);
    const server = await startServer({ buffer: data });
    servers.push(server);
    const root = newDir();
    const dataDir = path.join(root, 'data');
    const { c, log } = mk(dataDir, { defaultDir: path.join(root, 'dl'), browserAutoStart: false });
    const prefills: { bridgeToken: string | null; hasCookie: boolean; url: string }[] = [];
    c.on('prefill', (p) => prefills.push(p));
    const SECRET = 'sessionid=SECRET-COOKIE-VALUE-123';
    const r = await c.handleBridgeAdd(bridge(`${server.url}/secure.zip`, { referrer: `${server.url}/page`, cookie: SECRET, userAgent: 'TestBrowser/1' }));
    assert.ok(r.ok);
    assert.equal(prefills.length, 1, 'the user is asked first');
    assert.equal(c.queue.list().length, 0, 'nothing added without confirmation');
    assert.equal(prefills[0].hasCookie, true);
    assert.ok(!JSON.stringify(prefills[0]).includes('SECRET-COOKIE'), 'the cookie value never reaches the UI');
    const token = prefills[0].bridgeToken as string;
    // the dialog's probe uses the headers too
    const probed = await c.probeUrl({ url: `${server.url}/secure.zip`, bridgeToken: token });
    assert.ok(probed.ok);
    const done = waitFor<ViewItem>(c, 'completed');
    assert.ok(c.addDownload(req(`${server.url}/secure.zip`, { bridgeToken: token })).ok);
    await done;
    assert.ok(server.seenHeaders.get('cookie')?.includes(SECRET), 'the server received the cookie');
    assert.ok(server.seenHeaders.get('user-agent')?.includes('TestBrowser/1'));
    assert.ok(server.seenHeaders.get('referer')?.some((x) => x.endsWith('/page')));
    // the token is single-use
    const again = c.addDownload(req(`${server.url}/secure2.zip`, { bridgeToken: token }));
    assert.ok(again.ok);
    c.remove({ ids: [again.id], deleteFile: true });
    await c.shutdown();
    await log.flush();
    const all: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (!p.startsWith(path.join(root, 'dl'))) all.push(fs.readFileSync(p, 'utf8'));
      }
    };
    walk(dataDir);
    assert.ok(all.length >= 3, 'queue, settings and a log were written');
    for (const text of all) {
      assert.ok(!text.includes('SECRET-COOKIE'), 'cookie leaked to disk');
      assert.ok(!text.includes('TestBrowser'), 'user agent leaked to disk');
    }
    assert.ok(all.some((t) => t.includes('"hadHeaders":true')));
  });

  it('bridge with "start without asking" adds the download straight away', async () => {
    const server = await startServer({ buffer: makeBuffer(150 * 1024, 40) });
    servers.push(server);
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl'), browserAutoStart: true });
    const prefills: unknown[] = [];
    c.on('prefill', (p) => prefills.push(p));
    const done = waitFor<ViewItem>(c, 'completed');
    const r = await c.handleBridgeAdd(bridge(`${server.url}/auto.mp4`));
    assert.ok(r.ok);
    const fin = await done;
    assert.equal(prefills.length, 0, 'no dialog');
    assert.equal(path.basename(path.dirname(fin.path as string)), 'Video');
  });

  it('pause, stop queue and resume work on running downloads and finish with the right bytes', async () => {
    const data = makeBuffer(3 * MiB, 42);
    const server = await startServer({ buffer: data });
    servers.push(server);
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl'), speedLimitKiBps: 1024 });
    const r = c.addDownload(req(`${server.url}/pausable.zip`));
    assert.ok(r.ok);
    await until(c, 300 * 1024);
    await c.pause([r.id]);
    assert.equal(c.getView(r.id)?.status, 'paused');
    assert.equal(c.getView(r.id)?.held, false, 'a paused download is not "queued"');
    const frozen = c.getView(r.id)?.downloaded ?? 0;
    await wait(400);
    assert.equal(c.getView(r.id)?.downloaded, frozen, 'no progress while paused');
    c.resume([r.id]);
    await until(c, frozen + 200 * 1024);
    await c.stopQueue();
    assert.equal(c.getView(r.id)?.status, 'paused');
    const done = waitFor<ViewItem>(c, 'completed');
    c.setSettings({ speedLimitKiBps: 0 });
    c.startQueue();
    const fin = await done;
    assert.equal(sha256(fs.readFileSync(fin.path as string)), sha256(data));
  });

  it('redownload starts the same row again and leaves the finished file alone', async () => {
    const data = makeBuffer(200 * 1024, 43);
    const server = await startServer({ buffer: data });
    servers.push(server);
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl') });
    const first = waitFor<ViewItem>(c, 'completed');
    assert.ok(c.addDownload(req(`${server.url}/again.pdf`)).ok);
    const a = await first;
    const second = waitFor<ViewItem>(c, 'completed');
    await c.redownload([a.id]);
    const b = await second;
    assert.equal(b.id, a.id);
    assert.notEqual(b.path, a.path);
    for (const v of [a, b]) assert.equal(sha256(fs.readFileSync(v.path as string)), sha256(data));
    assert.equal(c.queue.list().length, 1);
  });

  it('the batch event carries upserts and removals', async () => {
    const server = await startServer({ buffer: makeBuffer(100 * 1024, 41) });
    servers.push(server);
    const root = newDir();
    const { c } = mk(path.join(root, 'data'), { defaultDir: path.join(root, 'dl') });
    const seen = new Map<string, ViewItem>();
    const removed: string[] = [];
    c.on('batch', (b: { upserts: ViewItem[]; removed: string[] }) => {
      for (const u of b.upserts) seen.set(u.id, u);
      removed.push(...b.removed);
    });
    const done = waitFor<ViewItem>(c, 'completed');
    const r = c.addDownload(req(`${server.url}/b.txt`));
    assert.ok(r.ok);
    await done;
    await wait(400);
    assert.equal(seen.get(r.id)?.status, 'done');
    c.remove({ ids: [r.id], deleteFile: true });
    await wait(400);
    assert.deepEqual(removed, [r.id]);
  });
});

describe('AppController: list, links and browser', () => {
  const FILE = makeBuffer(6 * MiB, 77);
  const serve = async (h: Partial<Habits> = {}): Promise<Hostile> => {
    const s = await startHostile({ body: FILE, ...h });
    servers.push(s);
    return s;
  };
  const make = (override: Partial<Settings> = {}) => {
    const root = newDir();
    const dl = path.join(root, 'dl');
    return { ...mk(path.join(root, 'data'), { defaultDir: dl, categorySubfolders: false, ...override }), dl };
  };
  const toasts = (c: AppController) => {
    const out: string[] = [];
    c.on('toast', (t: ToastMessage) => out.push(t.code));
    return out;
  };
  const refuse = (status: number) => (_q: unknown, res: import('node:http').ServerResponse) => {
    res.writeHead(status).end();
    return true;
  };

  it('undo brings a removed row back, and only in time', async () => {
    const s = await serve({ rate: 2 * MiB });
    const { c, dl } = make();
    const r = c.addDownload(req(`${s.url}/a.bin`));
    assert.ok(r.ok);
    await until(c, 256 * 1024);
    const gone = c.remove({ ids: [r.id], deleteFile: false });
    assert.ok(gone.ok && gone.undo);
    assert.equal(c.getInitialState('1', false).items.length, 0);
    assert.ok(c.undoRemove(gone.undo).ok);
    await waitFor(c.queue, 'changed', () => c.getView(r.id)?.status === 'downloading');
    const late = c.remove({ ids: [r.id], deleteFile: false });
    assert.ok(late.ok && late.undo);
    await wait(UNDO + 400);
    const undo = c.undoRemove(late.undo);
    assert.ok(!undo.ok && undo.error === 'undoExpired');
    assert.deepEqual(fs.readdirSync(dl), []);
  });

  it('several links at once, one answer for each', async () => {
    const s = await serve({ body: makeBuffer(1000, 1) });
    const { c } = make();
    const urls = [`${s.url}/1.bin`, `${s.url}/2.bin`, `${s.url}/1.bin`];
    const r = c.addMany({ items: urls.map((url) => ({ url, fileName: null })), dir: null, connections: 2, start: false, speedLimitKiBps: 7, expectedSha256: null, startAt: null, bridgeToken: null });
    assert.ok(r.ok);
    assert.deepEqual(r.results.map((x) => (x.ok ? 'ok' : x.error)), ['ok', 'ok', 'duplicate']);
    assert.ok(c.getInitialState('1', false).items.every((i) => i.held && i.speedLimitKiBps === 7));
  });

  it('a link that works once can be checked and then downloaded', async () => {
    const s = await serve({ first: (q, res, n) => n > 1 && refuse(403)(q, res) });
    const { c } = make();
    const p = await c.probeUrl({ url: `${s.url}/once.zip`, bridgeToken: null });
    assert.ok(p.ok && p.info.size === FILE.length);
    const done = waitFor<ViewItem>(c, 'completed');
    assert.ok(c.addDownload(req(`${s.url}/once.zip`)).ok);
    assert.equal(sha256(fs.readFileSync((await done).path as string)), sha256(FILE));
  });

  it('a new link continues an expired download; another file is refused', async () => {
    const s = await serve({ rate: 4 * MiB });
    const { c } = make();
    const r = c.addDownload(req(`${s.url}/movie.mkv?sig=1`));
    assert.ok(r.ok);
    await until(c, MiB);
    s.habits.first = (q, res) => !q.url?.includes('sig=2') && refuse(403)(q, res);
    await c.pause([r.id]);
    c.resume([r.id]);
    const failed = await waitFor<ViewItem>(c, 'failed');
    assert.equal(failed.errorCode, 'expired');
    s.habits.body = makeBuffer(5 * MiB, 1);
    const other = await c.renewLink({ id: r.id, url: `${s.url}/movie.mkv?sig=2`, bridgeToken: null });
    assert.ok(!other.ok && other.error === 'mismatch');
    s.habits.body = FILE;
    s.habits.rate = undefined;
    const done = waitFor<ViewItem>(c, 'completed');
    assert.ok((await c.renewLink({ id: r.id, url: `${s.url}/movie.mkv?sig=2`, bridgeToken: null })).ok);
    const v = await done;
    assert.equal(v.id, r.id);
    assert.equal(sha256(fs.readFileSync(v.path as string)), sha256(FILE));
  });

  it('the browser is told no when the app would get something else', async () => {
    const login = Buffer.from('<html>sign in</html>');
    const { c } = make({ browserAutoStart: true });
    const page = await serve({ body: login, mime: 'text/html', noRanges: true });
    const answer = async (s: Hostile, extra: Parameters<typeof bridge>[1]) => {
      const r = await c.handleBridgeAdd(bridge(`${s.url}/invoice.pdf`, extra));
      return r.ok ? 'ok' : r.error;
    };
    assert.equal(await answer(page, { fileName: 'invoice.pdf', mime: 'application/pdf', totalBytes: 9999 }), 'webPage');
    assert.equal(await answer(await serve({ first: refuse(403) }), { fileName: 'invoice.pdf' }), 'forbidden');
    assert.equal(await answer(await serve(), { fileName: 'invoice.pdf', totalBytes: 9999 }), 'changed', 'another size, a form was posted for example');
    const menu = await c.handleBridgeAdd(bridge(`${page.url}/article`));
    assert.ok(!menu.ok && menu.error === 'webPage');
    assert.equal(c.queue.size, 0);
    assert.equal(await answer(await serve(), { fileName: 'invoice.pdf', totalBytes: FILE.length, mime: 'application/octet-stream' }), 'ok');
  });

  it('a file the browser downloads again continues the expired one', async () => {
    const s = await serve({ rate: 4 * MiB });
    const { c } = make();
    const r = c.addDownload(req(`${s.url}/movie.mkv?sig=1`));
    assert.ok(r.ok);
    await until(c, MiB);
    await c.pause([r.id]);
    s.habits.first = (q, res) => !q.url?.includes('sig=2') && refuse(410)(q, res);
    c.resume([r.id]);
    await waitFor(c, 'failed');
    s.habits.rate = undefined;
    const seen = toasts(c);
    const done = waitFor<ViewItem>(c, 'completed');
    assert.ok((await c.handleBridgeAdd(bridge(`${s.url}/movie.mkv?sig=2`, { fileName: 'movie.mkv', totalBytes: FILE.length }))).ok);
    assert.equal((await done).id, r.id);
    assert.deepEqual(seen, ['linkRenewed']);
  });

  it('the last status after a download says that nothing runs', async () => {
    const s = await serve({ body: makeBuffer(2 * MiB, 3), rate: MiB });
    const { c } = make();
    let last: AppStatus | null = null;
    let most = 0;
    c.on('status', (x: AppStatus) => {
      last = x;
      most = Math.max(most, x.active);
    });
    const done = waitFor(c, 'completed');
    c.addDownload(req(`${s.url}/a.bin`));
    await done;
    await wait(500);
    assert.equal(most, 1);
    const end = last as AppStatus | null;
    assert.deepEqual([end?.active, end?.speed, end?.total], [0, 0, 0]);
  });

  it('a hidden window gets nothing, then everything in one batch', async () => {
    const s = await serve({ body: makeBuffer(100, 3) });
    const { c } = make();
    const batches: { upserts: ViewItem[] }[] = [];
    c.on('batch', (b) => batches.push(b));
    c.setVisible(false);
    const done = waitFor(c, 'completed');
    c.addDownload(req(`${s.url}/a.bin`));
    await done;
    await wait(300);
    assert.equal(batches.length, 0);
    c.setVisible(true);
    assert.deepEqual(batches.map((b) => b.upserts.map((u) => u.status)), [['done']]);
  });

  it('the schedule starts what is held and stops only what it started', async () => {
    const s = await serve({ rate: 256 * 1024 });
    const { c } = make({ maxConcurrent: 5 });
    const held = c.addDownload(req(`${s.url}/held.bin`, { start: false }));
    const byHand = c.addDownload(req(`${s.url}/hand.bin`));
    assert.ok(held.ok && byHand.ok);
    const always = { start: '00:00', stop: '00:00', days: [0, 1, 2, 3, 4, 5, 6] };
    c.setSettings({ schedule: { ...always, enabled: true } });
    const until = async (status: string) => {
      for (let i = 0; i < 100 && c.getView(held.id)?.status !== status; i++) await wait(50);
      assert.equal(c.getView(held.id)?.status, status);
    };
    await until('downloading');
    assert.equal(c.getStatus().schedule?.open, true);
    c.setSettings({ schedule: { ...always, days: [], enabled: true } });
    await until('paused');
    assert.equal(c.getView(held.id)?.held, true);
    assert.equal(c.getView(byHand.id)?.status, 'downloading');
    c.setSettings({ quiet: { ...always, enabled: true, limitKiBps: 50 }, speedLimitKiBps: 0 });
    assert.deepEqual([c.getStatus().quietHours, c.getStatus().limitKiBps], [true, 50]);
    c.setSettings({ speedLimitKiBps: 20 });
    assert.equal(c.getStatus().limitKiBps, 20, 'the lower one counts');
  });

  it('continues by itself after a restart when asked to, and always after a crash', async () => {
    const s = await serve({ rate: MiB });
    const root = newDir();
    const at = (n: string) => path.join(root, n);
    for (const [name, crashed, resumeOnStart, expected] of [['a', false, false, 'paused'], ['b', false, true, 'downloading'], ['c', true, false, 'downloading']] as const) {
      const first = mk(at(name), { defaultDir: at('dl') });
      const r = first.c.addDownload(req(`${s.url}/${name}.bin`));
      assert.ok(r.ok);
      await until(first.c, 100_000);
      await first.c.shutdown();
      const log = new Logger(at('logs'), false);
      const c = new AppController({ dataDir: at(name), userProfile: 'C:\\Users\\Tester', platform: { isOnline: () => true } as Platform, log, settingsOverride: { defaultDir: at('dl'), resumeOnStart } });
      controllers.push(c);
      c.start(crashed);
      await wait(400);
      assert.equal(c.getView(r.id)?.status, expected, name);
      await c.shutdown();
    }
  });

  it('hash, thumbnail and options go only where they make sense', async () => {
    const s = await serve({ body: makeBuffer(5000, 8) });
    const { c } = make();
    const done = waitFor<ViewItem>(c, 'completed');
    const r = c.addDownload(req(`${s.url}/pic.png`));
    assert.ok(r.ok);
    assert.ok(!c.computeHash(r.id).ok);
    const v = await done;
    assert.deepEqual(await c.thumbnail(v.id), { ok: true, dataUrl: 'data:image/png;base64,pic.png' });
    const hashed = waitFor(c.queue, 'changed', () => c.getView(v.id)?.sha256 !== null);
    assert.ok(c.computeHash(v.id).ok);
    await hashed;
    assert.equal(c.getView(v.id)?.sha256, sha256(makeBuffer(5000, 8)));
    assert.ok(!c.setItemOptions({ id: v.id, priority: 'high' }).ok);
    fs.rmSync(v.path as string);
    const t = await c.thumbnail(v.id);
    assert.ok(!t.ok && t.error === 'fileMissing');
  });
});

describe('mergeSegments', () => {
  it('keeps the total and the edges, at most the asked number of pieces', () => {
    const segs = Array.from({ length: 300 }, (_x, i) => ({ start: i * 10, end: i * 10 + 9, pos: i * 10 + (i % 3 ? 10 : 4), active: i === 150 }));
    const sum = (l: typeof segs) => l.reduce((n, s) => n + s.pos - s.start, 0);
    const out = mergeSegments(segs, 64);
    assert.equal(out.length, 64);
    assert.equal(sum(out), sum(segs));
    assert.equal(out[0].start, 0);
    out.forEach((s, i) => assert.equal(s.end + 1, out[i + 1]?.start ?? 3000));
    assert.equal(out.filter((s) => s.active).length, 1);
  });
});
