/**
 * Runs the real interface (index.html?mock, test flavour) in a headless Chrome or Edge, driven over the DevTools protocol.
 * No dependency: Node has WebSocket and fetch. Set SAREEA_TEST_BROWSER to use a browser that is not in a usual place.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildRenderer } from '../scripts/build.mjs';

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

export function findBrowser(): string | null {
  const pf = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']].filter((x) => x !== undefined);
  const places = [
    process.env.SAREEA_TEST_BROWSER,
    ...pf.flatMap((d) => [path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/microsoft-edge',
  ];
  return places.find((p): p is string => !!p && fs.existsSync(p)) ?? null;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const CODES: Record<string, [code: string, vk: number]> = {
  Enter: ['Enter', 13], Escape: ['Escape', 27], ' ': ['Space', 32], Delete: ['Delete', 46], Tab: ['Tab', 9], Home: ['Home', 36], End: ['End', 35],
  ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39], F10: ['F10', 121], ',': ['Comma', 188],
};
const MOD = { alt: 1, ctrl: 2, shift: 8 };
export type Mod = keyof typeof MOD;

export class Page {
  /** Console errors, uncaught exceptions and CSP refusals. */
  readonly problems: string[] = [];
  private readonly ws: WebSocket;
  private readonly waiting = new Map<number, { done: (v: never) => void; fail: (e: Error) => void }>();
  private id = 0;
  private readonly base: string;

  constructor(ws: WebSocket, base: string) {
    this.ws = ws;
    this.base = base;
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id) {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) w?.fail(new Error(m.error.message));
        else w?.done(m.result as never);
      } else if (m.method === 'Runtime.exceptionThrown') this.problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') this.problems.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    });
  }

  send<T = Record<string, unknown>>(method: string, params: object = {}): Promise<T> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise<T>((done, fail) => this.waiting.set(id, { done: done as (v: never) => void, fail }));
  }

  async eval<T>(code: string): Promise<T> {
    const r = await this.send<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string }; text: string } }>('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}\n${code}`);
    return r.result.value;
  }

  async until(code: string, ms = 5000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await this.eval<boolean>(`!!(${code})`))) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${code}`);
      await sleep(40);
    }
  }

  async open(query = '', o: { width?: number; height?: number; scale?: number; dark?: boolean; file?: string } = {}): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', { width: o.width ?? 1180, height: o.height ?? 760, deviceScaleFactor: o.scale ?? 1, mobile: false });
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: o.dark ? 'dark' : 'light' }] });
    await this.send('Page.navigate', { url: `${this.base}/${o.file ?? 'index.html'}?mock${query ? `&${query}` : ''}` });
    await this.until(`location.search.startsWith('?mock') && document.body?.dataset.ready === '1'`, 15_000);
    await sleep(120);
  }

  async key(key: string, ...mods: Mod[]): Promise<void> {
    const letter = /^[a-z0-9]$/i.test(key);
    const [code, vk] = CODES[key] ?? [letter && /\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
    const modifiers = mods.reduce((n, m) => n | MOD[m], 0);
    const text = modifiers & ~MOD.shift ? undefined : key === 'Enter' ? '\r' : key.length === 1 ? key : undefined;
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
    await sleep(40);
  }

  type(text: string): Promise<unknown> {
    return this.send('Input.insertText', { text });
  }

  /** A real mouse click in the middle of the first element that matches. */
  async click(selector: string, o: { button?: 'left' | 'right'; mods?: Mod[]; count?: number } = {}): Promise<void> {
    const at = await this.eval<{ x: number; y: number } | null>(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!at) throw new Error(`nothing to click: ${selector}`);
    await this.clickAt(at.x, at.y, o);
  }

  async clickAt(x: number, y: number, o: { button?: 'left' | 'right'; mods?: Mod[]; count?: number } = {}): Promise<void> {
    const common = { x, y, button: o.button ?? 'left', clickCount: o.count ?? 1, modifiers: (o.mods ?? []).reduce((n, m) => n | MOD[m], 0) };
    await this.send('Input.dispatchMouseEvent', { ...common, type: 'mouseMoved', button: 'none' });
    await this.send('Input.dispatchMouseEvent', { ...common, type: 'mousePressed' });
    await this.send('Input.dispatchMouseEvent', { ...common, type: 'mouseReleased' });
    await sleep(60);
  }

  async screenshot(file: string): Promise<void> {
    const r = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }

  /** Selector of the row with this text in its name. */
  async row(text: string): Promise<string> {
    const id = await this.eval<string | null>(`[...document.querySelectorAll('.it:not([hidden])')].find((r) => r.querySelector('.nm').title.includes(${JSON.stringify(text)}))?.id ?? null`);
    if (!id) throw new Error(`no row called ${text}`);
    return `[id="${id}"]`;
  }

  /** What the page asked the main process for, by method. */
  calls<T = unknown>(method: string): Promise<T[]> {
    return this.eval<T[]>(`sareeaMock.calls.filter((c) => c.method === ${JSON.stringify(method)}).map((c) => c.arg)`);
  }
}

export interface Session {
  page: Page;
  close(): Promise<void>;
}

export async function startBrowser(browser: string): Promise<Session> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sareea-ui-'));
  const site = path.join(dir, 'renderer');
  await buildRenderer(site, true);
  const server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const file = path.join(site, path.basename(new URL(req.url ?? '/', 'http://x').pathname));
    const mime = MIME[path.extname(file)];
    if (!mime || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': mime }).end(fs.readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const profile = path.join(dir, 'profile');
  const child: ChildProcess = spawn(browser, ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', '--force-color-profile=srgb', '--hide-scrollbars=false', 'about:blank'], { stdio: 'ignore' });
  const close = async (): Promise<void> => {
    server.close();
    server.closeAllConnections();
    if (child.exitCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill();
      await Promise.race([gone, sleep(3000)]);
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const end = Date.now() + 30_000;
    while (!fs.existsSync(portFile) || !fs.readFileSync(portFile, 'utf8').includes('\n')) {
      if (Date.now() > end || child.exitCode !== null) throw new Error('the browser did not start');
      await sleep(100);
    }
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const tabs = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    const ws = new WebSocket(tabs.find((t) => t.type === 'page')?.webSocketDebuggerUrl as string);
    await new Promise((done, fail) => {
      ws.addEventListener('open', done);
      ws.addEventListener('error', fail);
    });
    const page = new Page(ws, base);
    for (const d of ['Page', 'Runtime', 'Log']) await page.send(`${d}.enable`);
    return {
      page,
      close: async () => {
        ws.close();
        await close();
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
