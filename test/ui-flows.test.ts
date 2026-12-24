/** The window, used like a person uses it: the real page in a headless browser, with the mouse, the keyboard and the sample data. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { findBrowser, sleep, startBrowser } from './ui-browser.ts';
import type { Page, Session } from './ui-browser.ts';

const browser = findBrowser();

describe('the interface', { skip: browser ? false : 'no Chrome or Edge here; set SAREEA_TEST_BROWSER' }, () => {
  let session: Session;
  let p: Page;
  before(async () => {
    session = await startBrowser(browser as string);
    p = session.page;
  });
  after(() => session?.close());
  beforeEach(() => void (p.problems.length = 0));

  const names = (): Promise<string[]> => p.eval(`[...document.querySelectorAll('.it:not([hidden]) .nm')].map((e) => e.title)`);
  const idOf = (name: string): Promise<string> => p.eval(`[...sareeaMock.items.values()].find((i) => i.name.includes(${JSON.stringify(name)})).id`);
  const text = (selector: string): Promise<string> => p.eval(`document.querySelector(${JSON.stringify(selector)})?.innerText.trim() ?? ''`);
  const press = (label: string, within = 'document'): Promise<void> => p.eval(`[...${within}.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`);
  const DIALOG = `document.querySelector('dialog[open]')`;
  const noProblems = (): void => assert.deepEqual(p.problems, []);

  describe('deleting never touches a file that is not on the list', () => {
    it('files that a search hides leave the selection', async () => {
      await p.open('still&compact');
      const ubuntu = await idOf('ubuntu');
      await p.click(await p.row('Annual_Report'));
      await p.click(await p.row('ubuntu'), { mods: ['ctrl'] });
      await p.click(await p.row('studio-session'), { mods: ['ctrl'] });
      assert.equal(await p.eval(`document.querySelectorAll('.it[aria-selected=true]').length`), 3);
      await p.key('f', 'ctrl');
      await p.type('ubuntu');
      await p.until(`document.querySelectorAll('.it:not([hidden])').length === 1`);
      // back to the list without choosing a row again, as Tab does
      await p.eval(`document.getElementById('list').focus()`);
      await p.key('Delete', 'shift');
      await p.until(DIALOG);
      assert.match(await text('dialog[open] p'), /ubuntu-26\.04-desktop-amd64\.iso/);
      await p.key('Enter');
      const removed = await p.calls<{ ids: string[]; deleteFile: boolean }>('remove');
      assert.deepEqual(removed, [{ ids: [ubuntu], deleteFile: true }]);
      assert.equal(await p.eval(`[...sareeaMock.items.values()].some((i) => i.name.startsWith('ubuntu'))`), false);
      assert.equal(await p.eval(`[...sareeaMock.items.values()].some((i) => i.name.startsWith('Annual'))`), true);
      noProblems();
    });
    it('everything selected, then another view: only what is on that view is deleted', async () => {
      await p.open('still');
      await p.key('a', 'ctrl');
      await p.key('5', 'ctrl');
      await p.key('Delete');
      const [call] = await p.calls<{ ids: string[] }>('remove');
      const failed = await Promise.all(['studio-session', 'dataset-traffic', 'backup-website'].map((n) => p.eval<boolean>(`![...sareeaMock.items.values()].some((i) => i.name.includes('${n}'))`)));
      assert.deepEqual(failed, [true, true, true]);
      assert.equal(call.ids.length, 3);
      noProblems();
    });
  });

  it('removing can be undone from the message', async () => {
    await p.open('still');
    await p.click(await p.row('Annual_Report'));
    await p.key('Delete');
    await p.until(`document.querySelector('.toast')`);
    assert.match(await text('.toast'), /^Removed Annual_Report_2026_final_v3\.pdf/);
    assert.ok(!(await names()).some((n) => n.startsWith('Annual')));
    await press('Undo');
    await p.until(`[...document.querySelectorAll('.it:not([hidden]) .nm')].some((e) => e.title.startsWith('Annual'))`);
    noProblems();
  });

  it('adds many links at once: a range is spread out, a dead link is left out, a tick can be taken away', async () => {
    await p.open('still');
    await p.key('n', 'ctrl');
    await p.type('see https://a.example.com/part[08-10].zip and https://a.example.com/nope.zip');
    await p.until(`document.querySelectorAll('#add .lk .st.err').length === 1`);
    assert.deepEqual(await p.eval(`[...document.querySelectorAll('#add .nm')].map((e) => e.title)`), ['part08.zip', 'part09.zip', 'part10.zip', 'nope.zip']);
    await p.click('#add .lk:nth-child(2) .cb');
    await p.click('#add .foot .primary');
    await p.until(`!${DIALOG}`);
    const [r] = await p.calls<{ items: { url: string }[]; start: boolean; connections: number }>('addMany');
    assert.deepEqual(r.items.map((i) => i.url), ['https://a.example.com/part08.zip', 'https://a.example.com/part10.zip']);
    assert.equal(r.start, true);
    assert.equal(r.connections, 8);
    noProblems();
  });

  it('downloads from the browser wait for each other, and each keeps its own one-time token', async () => {
    await p.open('still');
    await p.eval(`['one', 'two'].forEach((n) => sareeaMock.prefill({ url: 'https://b.example.com/' + n + '.zip', bridgeToken: 'token-' + n, hasCookie: true }))`);
    for (const n of ['one', 'two']) {
      await p.until(`document.querySelector('#add[open] .nm')?.title === '${n}.zip'`);
      await sleep(350);
      await press('Download', DIALOG);
      await p.until(`document.querySelector('#add[open] .nm')?.title !== '${n}.zip'`);
    }
    const sent = await p.eval<string>(`JSON.stringify(sareeaMock.calls.filter((c) => c.method === 'addMany' || c.method === 'add'))`);
    assert.match(sent, /one\.zip.*token-one.*two\.zip.*token-two/);
    noProblems();
  });

  it('an Arabic name from the browser reads the same in the list and in its box, with the extension at the end', async () => {
    await p.open('still&lang=ar');
    await p.eval(`sareeaMock.prefill({ url: 'https://b.example.com/get/17', fileName: 'تقرير 2026.pdf' })`);
    await p.until(`document.querySelector('#add[open] .nm')?.title === 'تقرير 2026.pdf'`);
    await sleep(500);
    assert.deepEqual(await p.eval(`(() => { const i = document.querySelector('#add .fname'); return [document.querySelector('#add .nm').title, i.value, i.dir, getComputedStyle(i).textAlign]; })()`), ['تقرير 2026.pdf', 'تقرير 2026.pdf', 'ltr', 'right']);
    noProblems();
  });
  it('a failed file says why and offers the fix; a link to another file is refused, a good one goes on', async () => {
    await p.open('still');
    await p.key('5', 'ctrl');
    await sleep(60);
    const row = await p.row('studio-session');
    assert.match(await text(`${row} .meta`), /The link has expired/);
    await p.click(`${row} [data-act=renew]`);
    await p.until(DIALOG);
    await p.type('https://x.example.com/other.flac');
    await p.key('Enter');
    await p.until(`document.querySelector('#renew .fail:not([hidden])')`);
    assert.match(await text('#renew .fail'), /different file/);
    await p.eval(`document.querySelector('#renew input').select()`);
    await p.type('https://x.example.com/studio.flac');
    await p.key('Enter');
    await p.until(`!${DIALOG}`);
    assert.equal(await p.eval(`[...sareeaMock.items.values()].find((i) => i.name.startsWith('studio')).status`), 'downloading');
    noProblems();
  });

  it('works without a mouse', async () => {
    await p.open('still');
    await p.key('Home');
    await p.key('ArrowDown');
    await p.key(' ');
    assert.deepEqual(await p.calls('pause'), [[await idOf('course-week-07')]]);
    // the second file in the queue goes to the front
    await p.eval(`document.getElementById('list').focus()`);
    await p.key('Home');
    for (let i = 0; i < 4; i++) await p.key('ArrowDown');
    await p.key('ArrowUp', 'alt');
    const [move] = await p.calls<{ ids: string[]; before: string }>('reorder');
    assert.deepEqual(move, { ids: [await idOf('week-09')], before: await idOf('week-08') });
    await p.key('F10', 'shift');
    await p.until(`document.querySelector('.menu')`);
    assert.ok(await p.eval(`document.activeElement.closest('.menu') !== null`));
    await p.key('Escape');
    await p.until(`!document.querySelector('.menu')`);
    assert.equal(await p.eval(`document.activeElement.id`), 'list');
    noProblems();
  });

  it('the command list runs a command and finds a file', async () => {
    await p.open('still');
    await p.key('k', 'ctrl');
    await p.type('pause all');
    await sleep(60);
    await p.key('Enter');
    assert.equal((await p.calls('stopQueue')).length, 1);
    await p.key('k', 'ctrl');
    await p.type('wedding');
    await sleep(60);
    await p.key('Enter');
    await p.until(`document.querySelector('.it[aria-selected=true] .nm')?.title === 'wedding-album.jpg'`);
    noProblems();
  });

  it('settings change at once, language and theme included', async () => {
    await p.open('still');
    await p.key(',', 'ctrl');
    await p.until(`!document.getElementById('settings').hidden`);
    await press('العربية');
    await p.until(`document.documentElement.dir === 'rtl'`);
    assert.equal(await text('#btnAdd'), 'إضافة روابط');
    assert.equal(await text('#settings h1'), 'الإعدادات');
    await press('داكن');
    await sleep(60);
    assert.equal(await p.eval(`getComputedStyle(document.getElementById('content')).backgroundColor`), 'rgb(23, 26, 33)');
    assert.deepEqual(await p.calls('setSettings'), [{ language: 'ar' }, { theme: 'dark' }]);
    noProblems();
  });

  it('the countdown before a shut down can be stopped', async () => {
    await p.open('still');
    await p.eval(`sareeaMock.countdown({ action: 'shutdown', seconds: 30 })`);
    await p.until(DIALOG);
    await p.key('Escape');
    await p.until(`!${DIALOG}`);
    assert.equal((await p.calls('cancelCountdown')).length, 1);
    noProblems();
  });

  it('nothing sticks out of the smallest window, in both languages, and Settings stays reachable', async () => {
    for (const lang of ['en', 'ar']) {
      await p.open(`still&lang=${lang}`, { width: 760, height: 480 });
      assert.equal(await p.eval(`document.documentElement.scrollWidth`), 760, lang);
      assert.ok(await p.eval(`document.getElementById('btnSettings').getBoundingClientRect().bottom <= 480`), lang);
      await p.key('n', 'ctrl');
      await p.type('https://a.example.com/p[1-9].zip');
      await sleep(400);
      assert.ok(await p.eval(`document.querySelector('#add .foot').getBoundingClientRect().bottom <= 480`), lang);
    }
    noProblems();
  });

  it('every control has a name', async () => {
    await p.open('still&details');
    await p.click(await p.row('course-week-07'));
    await p.key(',', 'ctrl');
    await sleep(200);
    const nameless = await p.eval(`[...document.querySelectorAll('button, input, textarea, select, canvas, dialog')].filter((e) => {
      const by = e.getAttribute('aria-labelledby');
      return !(e.getAttribute('aria-label') || (by && document.getElementById(by)) || e.innerText?.trim() || e.closest('label')?.innerText.trim() || e.closest('.acts') || e.hidden || e.closest('[hidden]'));
    }).map((e) => e.outerHTML.slice(0, 120))`);
    assert.deepEqual(nameless, []);
    noProblems();
  });

  it('5000 files: only the rows in sight exist, and ten downloads cost little', async () => {
    await p.open('rows=5000&active=10');
    await p.send('Performance.enable', { timeDomain: 'threadTicks' });
    const busy = async (): Promise<number> => (await p.send<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0;
    assert.ok((await p.eval<number>(`document.querySelectorAll('.it').length`)) < 60);
    await sleep(1000);
    const from = await busy();
    await sleep(3000);
    const perSecond = ((await busy()) - from) * 1000 / 3;
    assert.ok(perSecond < 100, `the page works ${perSecond.toFixed(0)} ms in every second`);
    await p.key('End');
    await sleep(150);
    assert.ok((await names()).some((n) => n.startsWith('holiday-video-part-4999')));
    noProblems();
  });

  it('the mini window shows the total and pauses everything', async () => {
    await p.open('still', { width: 320, height: 84, file: 'mini.html' });
    assert.match(await text('#miniSpeed'), /MB\/s$/);
    await p.click('#miniToggle');
    assert.equal((await p.calls('stopQueue')).length, 1);
    await p.click('#miniOpen');
    assert.equal((await p.calls('showMain')).length, 1);
    noProblems();
  });
});
