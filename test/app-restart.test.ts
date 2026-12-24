/**
 * The real app (test flavour, in Electron) through the bad moments: killed in the middle of a download, started again by the
 * keep-alive task, a page that crashes, a second copy, the installer that wants it closed. Skipped where there is no Electron
 * or no screen (on Linux, Xvfb makes one).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../scripts/build.mjs';
import { defaultSettings } from '../src/app/settings.ts';
import { pipeSuffixForTestDir } from '../src/app/test-hooks.ts';
import { pipeNameFor } from '../src/main/bridge.ts';
import { makeBuffer, rmDir, sha256, tmpDir } from './helpers.ts';
import { startHostile } from './hostile.ts';
import type { Hostile } from './hostile.ts';

const windows = process.platform === 'win32';
const xvfb = '/usr/bin/Xvfb';
let electron = '';
try {
  electron = createRequire(import.meta.url)('electron') as string;
} catch {
  /* not installed */
}
const able = fs.existsSync(electron) && (windows || !!process.env.DISPLAY || fs.existsSync(xvfb));

const SIZE = 24 * 1024 * 1024;
const work = tmpDir('sareea-restart-');
const app = path.join(work, 'app');
const data = path.join(work, 'data');
const downloads = path.join(work, 'files');
const pipeName = pipeNameFor(undefined, pipeSuffixForTestDir(data));
const pipe = windows ? pipeName : path.join(os.tmpdir(), `${path.win32.basename(pipeName)}.sock`);

let screen: ChildProcess | null = null;
let display = process.env.DISPLAY ?? '';
let server: Hostile;
const running = new Set<ChildProcess>();

function start(...args: string[]): ChildProcess {
  const child = spawn(electron, [app, ...(windows ? [] : ['--no-sandbox', '--disable-gpu']), ...args], {
    env: { ...process.env, SAREEA_DL_TEST_DIR: data, DISPLAY: display },
    stdio: 'ignore',
    cwd: work,
  });
  running.add(child);
  child.on('exit', () => running.delete(child));
  return child;
}
const ended = (c: ChildProcess): Promise<number | null> => new Promise((r) => (c.exitCode !== null || c.signalCode ? r(c.exitCode) : c.on('exit', (code) => r(code))));

async function until<T>(what: string, fn: () => T | null | false | undefined | Promise<T | null | false | undefined>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function ask(message: object): Promise<{ ok: boolean } | null> {
  return new Promise((resolve) => {
    const sock = net.connect(pipe, () => sock.write(JSON.stringify({ v: 1, id: 1, ...message }) + '\n'));
    sock.setEncoding('utf8');
    sock.on('data', (d: string) => {
      resolve(JSON.parse(d));
      sock.destroy();
    });
    sock.on('error', () => resolve(null));
    sock.on('close', () => resolve(null));
  });
}
/** The very first start reads all of Electron from a cold disk. */
const up = () => until('the app to answer', async () => (await ask({ type: 'ping' }))?.ok, 60_000);
const text = (file: string): string => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const runs = (): string[] => text(path.join(data, 'logs', 'runs.log')).trim().split('\n').map((l) => l.replace(/^\S+ /, ''));
const log = (): string => (fs.existsSync(path.join(data, 'logs')) ? fs.readdirSync(path.join(data, 'logs')).filter((f) => f.startsWith('sareea-')).map((f) => text(path.join(data, 'logs', f))).join('') : '');

describe('the app comes back', { skip: able ? false : 'no Electron or no screen here' }, () => {
  before(async () => {
    if (!windows && !display) {
      screen = spawn(xvfb, ['-displayfd', '1', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'pipe', 'ignore'] });
      display = ':' + (await new Promise<string>((r) => screen?.stdout?.once('data', (d: Buffer) => r(String(d).trim()))));
    }
    await buildApp({ flavour: 'test', outDir: app });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'sareea-dl', productName: 'Sareea DL', version: '0.0.1', main: 'main.cjs' }));
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ ...defaultSettings(work), defaultDir: downloads, categorySubfolders: false, browserAutoStart: true, proxyMode: 'none' }));
  });
  after(async () => {
    for (const c of running) c.kill('SIGKILL');
    screen?.kill();
    await server?.close();
    if (!windows) fs.rmSync(pipe, { force: true });
    rmDir(work);
  });

  it('goes on after it was killed in the middle, from where it was', async () => {
    const buffer = makeBuffer(SIZE);
    server = await startHostile({ body: buffer, rate: 400_000 });
    const first = start();
    await up();
    assert.equal((await ask({ type: 'add', url: `${server.url}/big.bin`, fileName: 'big.bin', totalBytes: SIZE }))?.ok, true);
    const record = path.join(downloads, 'big.bin.sareea.json');
    await until('some recorded progress', () => fs.existsSync(record) && JSON.parse(text(record)).downloaded > SIZE / 10);
    const before = server.gets.length;
    first.kill('SIGKILL');
    await ended(first);
    if (!windows) fs.rmSync(pipe, { force: true });

    start('--keep-alive');
    await up();
    const file = path.join(downloads, 'big.bin');
    await until('the whole file', () => fs.existsSync(file), 40_000);
    assert.equal(sha256(fs.readFileSync(file)), sha256(buffer));
    const starts = server.gets.slice(before).map((g) => Number(/^bytes=(\d+)/.exec(g.range ?? '')?.[1] ?? 0));
    assert.ok(starts.length > 0 && starts.every((x) => x > 0), `started at ${starts}`);
    assert.ok(server.sent < SIZE * 1.6, `${server.sent} bytes sent for a file of ${SIZE}`);
    assert.deepEqual(runs().map((l) => l.replace(/seen alive .*/, 'seen alive')), ['start manual 0.0.1', 'note the last run ended without a word, last seen alive', 'start keep-alive 0.0.1']);
    assert.ok(!/page loaded/.test(log().split('starting (keep-alive').at(-1) ?? ''), 'a hidden start loads no page');
  });

  it('a second copy leaves at once: hidden ones silently, a manual one opens the window', async () => {
    const pages = () => (log().split('starting (keep-alive').at(-1) ?? '').match(/page loaded/g)?.length ?? 0;
    assert.equal(await ended(start('--hidden')), 0);
    assert.equal(await ended(start('--keep-alive')), 0);
    assert.equal(pages(), 0);
    assert.equal(await ended(start()), 0);
    await until('the window', () => pages() === 1);
    assert.equal(runs().filter((l) => l.startsWith('start')).length, 2, 'copies that leave are not in the log');
  });

  it('ends properly when the installer asks, which waits until it is gone', async () => {
    const [app1] = running;
    assert.equal(await ended(start('--quit')), 0);
    assert.equal(await Promise.race([ended(app1), new Promise((r) => setTimeout(r, 1500, 'still there'))]), 0);
    assert.equal(runs().at(-1), 'exit update');
    assert.equal(await ended(start('--quit')), 0, 'and it starts nothing when nothing runs');
    assert.equal(runs().at(-1), 'exit update');
  });

  it('loads a page that crashed again', async () => {
    const one = start('--remote-debugging-port=0');
    await up();
    const port = await until('the port', () => text(path.join(data, 'DevToolsActivePort')).split('\n')[0]);
    const target = await until('the page', async () => ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { url: string; webSocketDebuggerUrl: string }[]).find((t) => t.url.startsWith('app://')));
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    const ready = () => (log().split('starting (manual').at(-1) ?? '').match(/UI ready/g)?.length ?? 0;
    await until('the page to be ready', () => ready() === 1);
    ws.send(JSON.stringify({ id: 1, method: 'Page.crash' }));
    await until('the page to be back', () => ready() === 2);
    ws.close();
    assert.ok(runs().some((l) => /^note page process of the window gone: crashed/.test(l)));
    assert.equal(one.exitCode, null);
    assert.equal(await ended(start('--quit')), 0);
  });

  it('is replaced when it hangs', { timeout: 110_000, skip: windows ? 'Windows cannot stop a process this way; see installed.ps1' : false }, async () => {
    const hung = start('--hidden');
    await up();
    hung.kill('SIGSTOP');
    if (!windows) fs.rmSync(pipe, { force: true }); // as above: only Windows forgets the pipe of a dead process
    const next = start('--keep-alive');
    await until('the hung copy to be ended', () => hung.signalCode === 'SIGKILL' || hung.exitCode !== null, 90_000);
    await until('the new copy to be in the log', () => /^start keep-alive/.test(runs().at(-1) ?? ''), 20_000);
    await up();
    assert.equal(next.exitCode, null);
    assert.equal(await ended(start('--quit')), 0);
  });

  it('stays away after the user quit, until the next sign-in', async () => {
    fs.appendFileSync(path.join(data, 'logs', 'runs.log'), 'x start manual 0.0.1\nx exit quit\n');
    assert.equal(await ended(start('--keep-alive')), 0);
    assert.equal(runs().at(-1), 'exit quit');
    start('--hidden');
    await up();
    assert.equal(runs().at(-1), 'start sign-in 0.0.1');
    assert.equal(await ended(start('--quit')), 0);
  });
});
