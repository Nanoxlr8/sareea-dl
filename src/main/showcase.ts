/**
 * `--self-test-showcase=<dir>`: puts the real window through a few scenes and saves a picture of each. TEST FLAVOUR ONLY,
 * like selftest.ts: main.ts reaches it only through `__SAREEA_TEST_HOOKS__`, and the release gate fails a package that
 * contains the switch.
 *
 * The page runs on its built-in sample data (index.html?mock), so nothing is downloaded and no personal file, link or folder
 * can show up. `npm run screenshots` takes the README pictures from the same scenes in a headless browser.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { APP_INDEX_URL } from '../app/app-scheme.ts';
import type { Logger } from './logger.ts';

export interface ShowcaseEnv {
  win: BrowserWindow;
  log: Logger;
  outDir: string;
}

export const SHOWCASE_QUERY = 'mock&hold&details&lang=en&theme=light';
/** The speed graph covers a minute, so the first picture waits for it to fill. */
export const SHOWCASE_WARM_UP_MS = 62_000;

/** Scenes run in this order on one page. Each script leaves the page in the state of its picture. */
export const SCENES: { name: string; script: string }[] = [
  { name: 'main-window', script: `click(row('course-week-07'))` },
  { name: 'renew-link', script: `click(row('studio-session'))` },
  {
    name: 'context-menu',
    script: `const r = row('course-week-08'); const b = r.getBoundingClientRect();
      r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 300, clientY: b.top + 20 }))`,
  },
  {
    name: 'add-dialog',
    script: `document.querySelector('.menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); click('#btnAdd'); await wait(300);
      const box = document.querySelector('#add textarea'); box.value = 'https://media.academy.example/course-week-[10-13]-1080p.mp4';
      box.dispatchEvent(new Event('input', { bubbles: true })); await wait(900)`,
  },
  { name: 'settings', script: `document.querySelector('#add').close(); click('#btnSettings')` },
  { name: 'dark-theme', script: `click('[data-view=all]'); await sareea({ theme: 'dark' }); click(row('course-week-07'))` },
  { name: 'arabic-rtl', script: `await sareea({ theme: 'light', language: 'ar' })` },
  { name: 'arabic-rtl-dark', script: `await sareea({ theme: 'dark' })` },
];

/** Page code for one scene, with the few helpers the scripts use. */
export const sceneCode = (script: string): string => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const click = (x) => (typeof x === 'string' ? document.querySelector(x) : x).click();
  const row = (name) => [...document.querySelectorAll('.it:not([hidden])')].find((e) => e.querySelector('.nm').title.includes(name));
  const sareea = (patch) => window.sareeaMock.set(patch);
  ${script};
  await wait(900);
})()`;

export async function runShowcase(env: ShowcaseEnv): Promise<number> {
  const { win, log } = env;
  const ev = (code: string): Promise<unknown> => win.webContents.executeJavaScript(code, true);
  try {
    fs.mkdirSync(env.outDir, { recursive: true });
    await win.loadURL(`${APP_INDEX_URL}?${SHOWCASE_QUERY}`);
    await new Promise((r) => setTimeout(r, SHOWCASE_WARM_UP_MS));
    for (const s of SCENES) {
      await ev(sceneCode(s.script));
      win.webContents.invalidate();
      await ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      fs.writeFileSync(path.join(env.outDir, `${s.name}.png`), (await win.webContents.capturePage()).toPNG());
      log.info(`showcase ${s.name}.png`);
    }
    process.stdout.write('SHOWCASE DONE\n');
    return 0;
  } catch (e) {
    log.error('showcase failed: ' + (e instanceof Error ? e.message : String(e)));
    process.stdout.write('SHOWCASE FAILED\n');
    return 1;
  }
}
