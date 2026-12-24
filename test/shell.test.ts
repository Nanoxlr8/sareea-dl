/** The parts around the windows that need no Electron: staying alive, the log of starts and ends, window places, the proxy. */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setKeepAlive, TASK_NAME, taskXml } from '../src/main/keep-alive.ts';
import { LifeSign } from '../src/main/life-sign.ts';
import { ProxyPassword, proxyFromPac, proxyRule } from '../src/main/proxy.ts';
import { errorPlace, RunLog } from '../src/main/run-log.ts';
import { fitBox, rateLimit, readWindowState } from '../src/main/window-state.ts';
import { rmDir, tmpDir } from './helpers.ts';

const work = tmpDir('sareea-shell-');
after(() => rmDir(work));
const fresh = (): string => fs.mkdtempSync(path.join(work, 'd-'));

describe('keep-alive task', () => {
  it('starts the app hidden every five minutes, on battery too, without a time limit', () => {
    const x = taskXml('C:\\Tom & <Co>\\Sareea DL.exe');
    for (const part of ['<Interval>PT5M</Interval>', '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>', '<DisallowStartIfOnBatteries>false', '<MultipleInstancesPolicy>IgnoreNew', '<Command>C:\\Tom &amp; &lt;Co&gt;\\Sareea DL.exe</Command>', '<Arguments>--keep-alive</Arguments>']) assert.ok(x.includes(part), part);
  });

  it('is made from a UTF-16 file that does not stay behind, and is removed only when there is one', async () => {
    const dataDir = fresh();
    const calls: string[][] = [];
    let xml = Buffer.alloc(0);
    let exists = 1;
    const run = async (args: string[]): Promise<number> => {
      calls.push(args);
      if (args[0] === '/Create') xml = fs.readFileSync(args[4]);
      return args[0] === '/Query' ? exists : 0;
    };
    assert.equal(await setKeepAlive(true, { exe: 'C:\\ملفات\\Sareea DL.exe', dataDir, run }), true);
    assert.deepEqual([xml[0], xml[1]], [0xff, 0xfe]);
    assert.ok(xml.toString('utf16le').includes('C:\\ملفات\\Sareea DL.exe'));
    assert.deepEqual(fs.readdirSync(dataDir), []);
    calls.length = 0;
    assert.equal(await setKeepAlive(false, { exe: 'x', dataDir, run }), true);
    assert.deepEqual(calls.map((c) => c[0]), ['/Query']);
    exists = 0;
    await setKeepAlive(false, { exe: 'x', dataDir, run });
    assert.deepEqual(calls.at(-1), ['/Delete', '/TN', TASK_NAME, '/F']);
    assert.equal(await setKeepAlive(true, { exe: 'x', dataDir, run: async () => 5 }), false);
  });

  it('has the same name in the installer', () => {
    const nsh = fs.readFileSync(new URL('../build/installer.nsh', import.meta.url), 'utf8');
    assert.ok(nsh.includes(`/Delete /TN "${TASK_NAME}" /F`));
  });
});

describe('life sign', () => {
  it('ends nobody who answers, and nobody without a file', () => {
    const dir = fresh();
    const sign = new LifeSign(dir);
    assert.equal(sign.endHung(sign.stamp(), 100), false);
    sign.claim(); // this very process: it would not survive a mistake
    const before = sign.stamp();
    fs.utimesSync(path.join(dir, 'running'), new Date(), new Date(Date.now() + 5000));
    assert.equal(sign.endHung(before, 100), false);
    fs.writeFileSync(path.join(dir, 'running'), 'x');
    assert.equal(sign.endHung(sign.stamp(), 100), false);
  });

  it('ends one who does not answer', async () => {
    const dir = fresh();
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { stdio: 'ignore' });
    const gone = new Promise((r) => other.once('exit', r));
    fs.writeFileSync(path.join(dir, 'running'), String(other.pid));
    const sign = new LifeSign(dir);
    assert.equal(sign.endHung(sign.stamp(), 300), true);
    await gone;
  });
});

describe('runs.log', () => {
  const lines = (dir: string): string[] => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').trim().split('\n').map((l) => l.replace(/^\S+ /, ''));

  it('knows whether the user quit, or the app just vanished', () => {
    const dir = fresh();
    const first = new RunLog(dir);
    assert.deepEqual([first.crashed, first.quitByUser], [false, false]);
    first.start('manual', '1.0.0');
    first.exit('quit');
    first.exit('unexpected', 'code 0'); // the first reason counts
    const second = new RunLog(dir);
    assert.deepEqual([second.crashed, second.quitByUser], [false, true]);
    second.start('sign-in', '1.0.0');
    second.note('GPU process gone: crashed (1)');
    const third = new RunLog(dir);
    assert.deepEqual([third.crashed, third.quitByUser, third.gpuFailures], [true, false, 1]);
    third.start('keep-alive', '1.0.0');
    third.exit('session end');
    assert.deepEqual([new RunLog(dir).crashed, new RunLog(dir).quitByUser], [false, false]);
    assert.deepEqual(lines(dir).filter((l) => !l.startsWith('note the last run')), ['start manual 1.0.0', 'exit quit', 'start sign-in 1.0.0', 'note GPU process gone: crashed (1)', 'start keep-alive 1.0.0', 'exit session end']);
    assert.ok(lines(dir).some((l) => l.startsWith('note the last run ended without a word, last seen alive 20')));
  });

  it('stays short, and a copy that never started writes no end', () => {
    const dir = fresh();
    fs.writeFileSync(path.join(dir, 'runs.log'), 'x start manual 1\nx exit quit\n'.repeat(1000));
    new RunLog(dir).exit('quit');
    assert.equal(lines(dir).length, 200);
  });

  it('describes an error without its text', () => {
    const e = Object.assign(new TypeError('no https://secret.example/file.zip?token=1'), { code: 'ERR_BAD' });
    const text = errorPlace(e);
    assert.match(text, /^TypeError ERR_BAD at shell\.test\.ts:\d+:\d+$/);
    assert.equal(errorPlace('https://secret.example'), 'string');
  });
});

describe('window places', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: 0, width: 1280, height: 984 }];
  const min = { width: 760, height: 480 };
  it('keeps a place that fits, moves one that sticks out, forgets one on a missing screen', () => {
    const ok = { x: 100, y: 80, width: 1180, height: 760 };
    assert.deepEqual(fitBox(ok, screens, min), ok);
    assert.deepEqual(fitBox({ x: 2500, y: -30, width: 1400, height: 1200 }, screens, min), { x: 1920, y: 0, width: 1280, height: 984 });
    assert.equal(fitBox({ x: 5000, y: 0, width: 900, height: 600 }, screens, min), null);
    assert.equal(fitBox(null, screens, min), null);
  });
  it('reads damaged state as no state', () => {
    const none = { main: null, maximized: false, mini: null, trayTold: false };
    for (const raw of [null, 'x', [], { main: { x: 1 }, maximized: 1 }, { main: { x: 1e9, y: 0, width: 1, height: 1 } }]) assert.deepEqual(readWindowState(raw), none);
  });
  it('reloads a failing page only a few times a minute', () => {
    let t = 0;
    const may = rateLimit(3, 60_000, () => t);
    assert.deepEqual([may(), may(), may(), may()], [true, true, true, false]);
    t = 60_001;
    assert.equal(may(), true);
  });
});

describe('proxy', () => {
  it('reads what Windows answers', () => {
    assert.equal(proxyFromPac('DIRECT'), null);
    assert.equal(proxyFromPac('PROXY proxy.corp:8080; DIRECT'), 'http://proxy.corp:8080');
    assert.equal(proxyFromPac('SOCKS5 s:1080; HTTPS secure:443'), 'https://secure:443');
    assert.equal(proxyFromPac('SOCKS s:1080'), null);
    assert.equal(proxyFromPac(''), null);
  });
  it('follows the settings', async () => {
    const system = async () => 'PROXY sys:1';
    const base = { proxyUrl: '', proxyUser: '' };
    assert.equal(proxyRule({ ...base, proxyMode: 'none' }, '', system), null);
    assert.equal(proxyRule({ ...base, proxyMode: 'manual' }, '', system), null);
    assert.equal(await proxyRule({ ...base, proxyMode: 'system' }, '', system)?.('https://x/'), 'http://sys:1');
    assert.equal(await proxyRule({ proxyMode: 'manual', proxyUrl: 'http://p:3128/', proxyUser: 'tom' }, 'a:b@c', system)?.('https://x/'), 'http://tom:a%3Ab%40c@p:3128');
  });
  it('keeps the password only encrypted, and not at all where Windows cannot', () => {
    const file = path.join(fresh(), 'proxy-password');
    const flip = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));
    const vault = { isEncryptionAvailable: () => true, encryptString: (t: string) => flip(Buffer.from(t)), decryptString: (b: Buffer) => flip(b).toString() };
    assert.equal(new ProxyPassword(file, vault).set('secret'), true);
    assert.ok(!fs.readFileSync(file).includes('secret'));
    assert.equal(new ProxyPassword(file, vault).value, 'secret');
    new ProxyPassword(file, vault).set('');
    assert.equal(fs.existsSync(file), false);
    assert.equal(new ProxyPassword(file, { ...vault, isEncryptionAvailable: () => false }).set('x'), false);
    assert.equal(fs.existsSync(file), false);
  });
});
