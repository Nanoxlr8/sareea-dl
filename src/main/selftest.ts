/**
 * `--self-test`: proves the whole chain works inside the real app, then the caller quits.
 * It runs in a throw-away profile (temp userData), downloads from a server of its own on 127.0.0.1 (no internet needed) and
 * checks, through the real window:
 *   - the page was served from app://sareea/ (not file:), the scheme handler serves only the renderer files and
 *     refuses traversal, and the page loaded with no console errors (CSP violations show up as console errors) and has no Node access
 *   - hostile IPC calls from the page are refused and create nothing
 *   - the bridge answers ping, rejects bad lines, leaves a sign-in page to the browser, and an "add" opens the prefilled Add dialog
 *   - "Download" fetches the file whole, with a pause and a resume on the way; removing it can be undone
 *   - Settings, the mini window, and Arabic with the dark theme
 * Result goes to stdout and (with --self-test-out=file) to a JSON file. Exit code 0 = pass.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import type { BrowserWindow } from 'electron';
import type { AppController } from './controller.ts';
import type { Logger } from './logger.ts';

const SIZE = 12_582_912; // 12 MiB, written out so that the release build can drop it
const NAME = 'proof-video.mp4';

/** Serves one file with range support, slowly enough to be paused on the way, and one sign-in page. */
async function startServer(data: Buffer): Promise<{ base: string; close(): void }> {
  const server = http.createServer((req, res) => {
    if (req.url !== `/${NAME}`) return void res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Please sign in</html>');
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const from = m ? Number(m[1]) : 0;
    const to = m?.[2] ? Math.min(Number(m[2]), SIZE - 1) : SIZE - 1;
    if (from >= SIZE) return void res.writeHead(416, { 'content-range': `bytes */${SIZE}` }).end();
    res.writeHead(m ? 206 : 200, {
      'content-type': 'video/mp4', 'accept-ranges': 'bytes', etag: '"proof"', 'content-length': to - from + 1,
      ...(m ? { 'content-range': `bytes ${from}-${to}/${SIZE}` } : {}),
    });
    let at = from;
    const timer = setInterval(() => {
      const end = Math.min(at + 12 * 1024, to + 1);
      if (res.writableLength < 256 * 1024) {
        res.write(data.subarray(at, end));
        at = end;
      }
      if (at > to) {
        clearInterval(timer);
        res.end();
      }
    }, 20);
    res.on('close', () => clearInterval(timer));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export interface SelfTestEnv {
  controller: AppController;
  win: BrowserWindow;
  mini: () => BrowserWindow | null;
  pipe: string;
  log: Logger;
  outFile: string | null;
  screenshotDir: string | null;
  downloadDir: string;
  consoleErrors: string[];
  packaged: boolean;
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, fn: () => Promise<T | null | false | undefined> | T | null | false | undefined, timeoutMs: number, everyMs = 150): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

/** Send lines to the pipe and collect one reply per line (or until the server closes). */
function pipeExchange(pipe: string, payload: string, expectReplies: number): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(pipe);
    sock.setEncoding('utf8');
    let buf = '';
    const out: unknown[] = [];
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('pipe exchange timed out'));
    }, 8000);
    const finish = () => {
      clearTimeout(timer);
      sock.destroy();
      resolve(out);
    };
    sock.on('connect', () => sock.write(payload));
    sock.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        try {
          out.push(JSON.parse(buf.slice(0, i)));
        } catch {
          out.push({ unparsable: buf.slice(0, i) });
        }
        buf = buf.slice(i + 1);
        if (out.length >= expectReplies) return finish();
      }
    });
    sock.on('close', finish);
    sock.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

export async function runSelfTest(env: SelfTestEnv): Promise<number> {
  const { controller, win, log } = env;
  const checks: Check[] = [];
  const started = Date.now();
  const ev = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code, true) as Promise<T>;
  const check = (name: string, ok: boolean, detail = ''): void => {
    checks.push({ name, ok, detail });
    log.info(`self-test ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`);
  };
  const shot = async (name: string): Promise<void> => {
    if (!env.screenshotDir) return;
    try {
      fs.mkdirSync(env.screenshotDir, { recursive: true });
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(env.screenshotDir, `${name}.png`), img.toPNG());
    } catch (e) {
      log.warn(`screenshot ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const summary: Record<string, unknown> = {};
  const data = randomBytes(SIZE);
  const server = await startServer(data);
  const url = `${server.base}/${NAME}`;
  try {
    // 1. the page is up, sandboxed and clean
    await waitFor('the UI to be ready', () => ev<boolean>(`document.body && document.body.dataset.ready === '1'`), 20000);
    const page = await ev<{ api: string; fn: number; node: string; csp: string; dir: string; title: string; href: string; origin: string }>(`({
      href: location.href, origin: location.origin,
      api: typeof window.sareea, fn: Object.keys(window.sareea || {}).length,
      node: typeof require + ',' + typeof process + ',' + typeof module + ',' + typeof Buffer,
      csp: (document.querySelector('meta[http-equiv="Content-Security-Policy"]') || {}).content || '',
      dir: document.documentElement.dir, title: document.title })`);
    check('page exposes window.sareea and nothing from Node', page.api === 'object' && page.fn === 42 && page.node === 'undefined,undefined,undefined,undefined', JSON.stringify(page.node));
    check('page is served from app://sareea/index.html with origin app://sareea (not file:)', page.href === 'app://sareea/index.html' && page.origin === 'app://sareea', `${page.href} ${page.origin}`);
    const served = await Promise.all(
      ['index.html', 'app.js', 'mini.html', 'mini.js', 'styles.css', '', '..%2fmain.cjs', '%2e%2e/main.cjs', '../preload.cjs', 'main.cjs', 'sub/../index.html', 'index.html%00.js', '..%5cmain.cjs'].map(async (p) => {
        const r = await win.webContents.session.fetch(`app://sareea/${p}`).catch(() => null);
        return `${p || '/'}=${r ? r.status : 'err'}`;
      }),
    );
    const wantOk = ['index.html=200', 'app.js=200', 'mini.html=200', 'mini.js=200', 'styles.css=200', '/=200'];
    check(
      'app:// serves the renderer files and refuses traversal, parent files and odd paths',
      wantOk.every((x) => served.includes(x)) && served.filter((x) => !wantOk.includes(x) && !x.startsWith('sub/../index.html')).every((x) => /=(404|err)$/.test(x)),
      served.join(' '),
    );
    const wrongHost = await win.webContents.session.fetch('app://evil/index.html').catch(() => null);
    check('another app:// host is refused', !!wrongHost && wrongHost.status === 404, String(wrongHost?.status));
    check('strict CSP meta present', page.csp.includes("default-src 'self'") && page.csp.includes("connect-src 'none'") && page.csp.includes("object-src 'none'"));
    check('window title and LTR layout in English', page.title === 'Sareea DL' && page.dir === 'ltr');

    // 2. hostile calls from the page are refused and create nothing
    const hostile = await ev<{ ok: boolean }[]>(`Promise.all([
      window.sareea.add({url:'file:///C:/Windows/System32/calc.exe',fileName:null,dir:null,connections:8,start:true,bridgeToken:null}),
      window.sareea.add({url:'ftp://example.com/a.bin',fileName:null,dir:null,connections:8,start:true,bridgeToken:null}),
      window.sareea.add({url:'https://example.test/a.bin',fileName:null,dir:'C:\\\\Windows\\\\System32',connections:8,start:true,bridgeToken:null}),
      window.sareea.add({url:'https://example.test/a.bin',fileName:null,dir:null,connections:99,start:true,bridgeToken:null}),
      window.sareea.add({url:'https://example.test/a.bin',fileName:null,dir:null,connections:8,start:true,bridgeToken:null,extra:1}),
      window.sareea.openFile('C:\\\\Windows\\\\System32\\\\calc.exe'),
      window.sareea.openFolder('../../x'),
      window.sareea.remove({ids:['x'],deleteFile:true}),
      window.sareea.setSettings({defaultDir:'C:\\\\Windows'}),
      window.sareea.setSettings({bogus:1}),
      window.sareea.setSettings({maxConcurrent:9999}),
      window.sareea.probe({url:'javascript:alert(1)',bridgeToken:null}),
      window.sareea.addMany({items:[{url:'ftp://x/a',fileName:null}],dir:null,connections:8,start:true,speedLimitKiBps:0,expectedSha256:null,startAt:null,bridgeToken:null}),
      window.sareea.startDrag('x'),
    ])`);
    check('14 hostile IPC calls are all refused', hostile.length === 14 && hostile.every((r) => r.ok === false), hostile.map((r) => (r.ok ? '1' : '0')).join(''));
    check('refused calls created no downloads', controller.queue.list().length === 0);

    // 3. the bridge
    const [pong] = await pipeExchange(env.pipe, '{"v":1,"id":"t1","type":"ping"}\n', 1);
    check('bridge answers ping', JSON.stringify(pong) === '{"v":1,"id":"t1","ok":true}', JSON.stringify(pong));
    const bad = await pipeExchange(
      env.pipe,
      '{"v":1,"id":"b1","type":"add","url":"ftp://x.test/a.zip"}\n{"v":2,"id":"b2","type":"ping"}\nnot json\n{"v":1,"id":"b4","type":"add","url":"https://x.test/a.zip","headers":{"cookie":"a=b\\r\\nX: y"}}\n',
      4,
    );
    check('bridge rejects ftp, wrong version, junk and header injection', bad.length === 4 && bad.every((r) => (r as { ok: boolean }).ok === false), JSON.stringify(bad).slice(0, 300));
    const big = await pipeExchange(env.pipe, 'x'.repeat(70000) + '\n', 1);
    check('bridge refuses an oversized line', (big[0] as { ok?: boolean }).ok === false);
    check('bridge adds nothing by itself', controller.queue.list().length === 0);

    const add = (id: string, link: string, more: object = {}) => pipeExchange(env.pipe, JSON.stringify({ v: 1, id, type: 'add', url: link, ...more }) + '\n', 1);
    const [page2] = await add('s1', `${server.base}/files/signin.zip`, { fileName: 'signin.zip', mime: 'application/zip', totalBytes: 5_000_000 });
    check('a sign-in page is left to the browser', (page2 as { ok?: boolean }).ok === false, JSON.stringify(page2));
    const [added] = await add('a1', url, { referrer: `${server.base}/`, totalBytes: SIZE, headers: { cookie: 'selftest=1', userAgent: 'SareeaSelfTest/1' } });
    check('bridge add is accepted', (added as { ok?: boolean }).ok === true, JSON.stringify(added));

    // 4. the prefilled Add dialog appears in the real UI, already checked
    await waitFor('the Add dialog to open prefilled', () => ev<boolean>(`document.querySelector('#add[open] .nm')?.title === '${NAME}'`), 10000);
    const dialog = await waitFor('the size in the dialog', async () => {
      const t = await ev<string>(`document.querySelector('#add').innerText`);
      return t.includes('12') ? t : null;
    }, 15000);
    check('dialog says the browser sign-in is used', /sign-in|cookie/i.test(dialog), dialog.replace(/\s+/g, ' ').slice(0, 200));
    await shot('01-add-dialog');

    // 5. Download, pause on the way, resume, whole file
    const t0 = Date.now();
    await ev(`document.querySelector('#add .foot .primary').click()`);
    const { id } = await waitFor('the download to be added', () => controller.queue.list()[0], 10000);
    const at = (status: string, bytes = 0) =>
      waitFor(`the download to be ${status}`, () => {
        const it = controller.queue.get(id);
        if (it?.status === 'error') throw new Error(`download failed: ${it.error ?? ''}`);
        return it?.status === status && it.downloaded >= bytes ? it : null;
      }, 60000, 50);
    await at('downloading', SIZE / 4);
    await ev(`document.querySelector('.it').click()`);
    await sleep(700);
    await shot('02-downloading');
    await ev(`document.querySelector('.it [data-act=pause]').click()`);
    const paused = await at('paused');
    check('pause keeps what is there', paused.downloaded >= SIZE / 4 && paused.downloaded < SIZE, `${paused.downloaded} bytes`);
    await waitFor('the row to offer Resume', () => ev<boolean>(`!!document.querySelector('.it [data-act=resume]')`), 5000);
    await ev(`document.querySelector('.it [data-act=resume]').click()`);
    const final = await at('done');
    const finalPath = final.path as string;
    const got = fs.readFileSync(finalPath);
    summary.sha256 = createHash('sha256').update(got).digest('hex');
    summary.bytes = got.length;
    summary.seconds = Number(((Date.now() - t0) / 1000).toFixed(1));
    check('the file is the one the server has', got.equals(data), `${got.length} bytes`);
    check('file landed in the folder of its kind under the test folder', path.dirname(finalPath) === path.join(env.downloadDir, 'Video'), finalPath);
    const leftovers = fs.readdirSync(path.dirname(finalPath)).filter((f) => f !== NAME);
    check('nothing else is left behind', leftovers.length === 0, leftovers.join(','));
    await waitFor('the finished row', () => ev<boolean>(`document.querySelector('.it .nm')?.title === '${NAME}' && !document.querySelector('.it [data-act=pause]')`), 5000);
    await shot('03-completed');

    // 6. remove and undo
    await ev(`document.querySelector('.it').click(); document.getElementById('list').focus();
      document.getElementById('list').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true, cancelable: true }))`);
    await waitFor('the row to go', () => controller.queue.list().length === 0, 5000);
    await waitFor('the Undo button', () => ev<boolean>(`!!document.querySelector('.toast button')`), 5000);
    await shot('04-undo');
    await ev(`document.querySelector('.toast button').click()`);
    await waitFor('the row to come back', () => controller.queue.get(id), 5000);
    check('a removed download comes back with Undo, its file untouched', fs.existsSync(finalPath) && controller.queue.get(id)?.status === 'done');

    // 7. settings, with the state of the browser integration (reads the registry, writes nothing)
    await ev(`document.getElementById('btnSettings').click()`);
    await waitFor('the settings', () => ev<boolean>(`!document.getElementById('settings').hidden && document.getElementById('settings').innerText.length > 200`), 5000);
    await sleep(300);
    await shot('05-settings');
    const integration = await ev<{ ok: boolean; integration?: { supported: boolean } }>(`window.sareea.getIntegration()`);
    check('the browser integration is reported', integration.ok && integration.integration?.supported === env.packaged);

    // 8. Arabic / RTL, dark
    await ev(`window.sareea.setSettings({language:'ar', theme:'dark'})`);
    await waitFor('RTL layout', () => ev<boolean>(`document.documentElement.dir === 'rtl' && document.getElementById('btnAdd').innerText.includes('إضافة')`), 5000);
    await sleep(400);
    const back = await ev<string>(`getComputedStyle(document.getElementById('content')).backgroundColor`);
    check('Arabic and the dark theme apply at once', back === 'rgb(23, 26, 33)', back);
    await shot('06-arabic-dark');
    await ev(`window.sareea.setSettings({language:'en', theme:'light'})`);
    await waitFor('English again', () => ev<boolean>(`document.documentElement.dir === 'ltr'`), 5000);

    // 9. the mini window has its own page and may ask for little
    await ev(`window.sareea.showMini(true)`);
    const mini = await waitFor('the mini window', () => env.mini(), 5000);
    const inMini = <T>(code: string) => mini.webContents.executeJavaScript(code, true) as Promise<T>;
    await waitFor('the mini page', () => inMini<boolean>(`document.body?.dataset.ready === '1'`), 10000);
    const refused = await inMini<{ ok: boolean }[]>(`Promise.all([window.sareea.setSettings({language:'ar'}), window.sareea.openFile('${id}'), window.sareea.remove({ids:['${id}'],deleteFile:true})])`);
    const list = await inMini<{ items: unknown[] }>(`window.sareea.getState()`);
    check('the mini window gets no list and cannot change anything', refused.every((r) => !r.ok) && list.items.length === 0);
    void inMini(`window.sareea.showMini(false)`).catch(() => undefined); // no answer: it closes under the call
    await waitFor('the mini window to close', () => mini.isDestroyed(), 5000);

    // 10. the clipboard watcher starts and stops without trouble (it only offers real download links)
    const clipOn = await ev<{ ok: boolean }>(`window.sareea.setSettings({clipboardWatch:true})`);
    await sleep(1400);
    const clipOff = await ev<{ ok: boolean }>(`window.sareea.setSettings({clipboardWatch:false})`);
    check('clipboard watch can be switched on and off', clipOn.ok === true && clipOff.ok === true);

    // 11. nothing went wrong in the page
    check('no console errors or CSP violations in the page', env.consoleErrors.length === 0, env.consoleErrors.join(' | ').slice(0, 400));
  } catch (e) {
    check('self-test run', false, e instanceof Error ? e.message : String(e));
    await shot('99-failure');
  }
  server.close();

  const failed = checks.filter((c) => !c.ok);
  const result = {
    result: failed.length === 0 ? 'PASS' : 'FAIL',
    passed: checks.length - failed.length,
    failed: failed.length,
    packaged: env.packaged,
    electron: process.versions.electron,
    elapsedSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    ...summary,
    checks,
  };
  const text = JSON.stringify(result, null, 2);
  process.stdout.write(`SELF-TEST ${result.result} (${result.passed}/${checks.length})\n${text}\n`);
  if (env.outFile) {
    try {
      fs.writeFileSync(env.outFile, text);
    } catch {
      /* stdout already has it */
    }
  }
  return failed.length === 0 ? 0 : 1;
}
