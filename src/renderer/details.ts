/** The panel beside the list: everything about the one download the keyboard is on. */
import type { DetailView, ViewItem } from '../app/api.ts';
import * as actions from './actions.ts';
import { api } from './api.ts';
import { button, byId, h, hostOf, iconButton, ltr, setName, setText } from './dom.ts';
import { drawParts, drawSpeed, Surface } from './graph.ts';
import { icon } from './icons.ts';
import { dateText, language, limitText, percentText, progressText, rateText, sizeText, spanText, t } from './i18n.ts';
import { openMenu } from './menu.ts';
import { fixFor } from './rows.ts';
import { LIMIT_PRESETS } from './sidebar.ts';
import { live, onPaint, store } from './state.ts';
import { canPause, isRunning } from './store.ts';
import { attempt, toast } from './toasts.ts';
import { stepper } from './widgets.ts';

let panel: HTMLElement;
/** What the panel was last built for; it is rebuilt only when this changes. */
let built = '';
let watched: string | null = null;
let detail: DetailView | null = null;
let moreOpen = false;

/** Parts that change while a download runs. */
let parts: Surface | null = null;
let graph: Surface | null = null;
let percentEl: HTMLElement | null = null;
let doneEl: HTMLElement | null = null;
let partsCount: HTMLElement | null = null;
let peak: HTMLElement | null = null;
let retry: HTMLElement | null = null;
let hashing: HTMLElement | null = null;
let warnings: HTMLElement | null = null;

const IMAGE = /\.(?:png|jpe?g|webp|gif|bmp)$/i;

function current(): ViewItem | undefined {
  return live.settings.detailsOpen ? store.get(store.cursor) : undefined;
}

function watch(id: string | null): void {
  if (watched === id) return;
  watched = id;
  detail = null;
  void api.watch(id);
}

function render(): void {
  const it = current();
  panel.hidden = !it;
  watch(it?.id ?? null);
  if (!it) {
    built = '';
    panel.replaceChildren();
    return;
  }
  const key = [it.id, it.status, it.errorCode, it.held, it.size, it.name, it.url, it.sha256, it.hashing !== null, it.speedLimitKiBps, it.connections, it.resumable, language()].join('|');
  if (key !== built) {
    built = key;
    build(it);
  }
  update(it);
}

function build(it: ViewItem): void {
  parts = graph = null;
  percentEl = doneEl = partsCount = peak = retry = hashing = warnings = null;
  const y = panel.scrollTop;
  panel.replaceChildren(head(it));
  const add = (e: HTMLElement | null): void => {
    if (e) panel.append(e);
  };
  if (it.status === 'done' && IMAGE.test(it.name)) add(preview(it));
  add(note(it));
  add(mainActions(it));
  if (it.status !== 'done') add(progress(it));
  if (isRunning(it) && it.status !== 'waiting') add(speed());
  add(facts(it));
  warnings = h('p', 'sub');
  add(warnings);
  if (it.status === 'done') add(hashBox(it));
  else add(options(it));
  add(more(it));
  panel.scrollTop = y;
}

function head(it: ViewItem): HTMLElement {
  const tile = h('div', 'tile', icon(it.category, 22));
  tile.dataset.c = it.category;
  const name = h('div', 'nm');
  setName(name, it.name);
  return h('div', 'd-head', tile, h('h2', '', name), iconButton('close', t('action.close'), () => toggleDetails(false)));
}

function preview(it: ViewItem): HTMLElement {
  const img = h('img', 'd-preview');
  img.alt = '';
  img.hidden = true;
  void api.thumbnail(it.id).then((r) => {
    if (!r.ok || !r.dataUrl) return;
    img.src = r.dataUrl;
    img.hidden = false;
  });
  return img;
}

function note(it: ViewItem): HTMLElement | null {
  if (it.status !== 'error' && it.status !== 'waiting') return null;
  const code = it.errorCode ?? (it.status === 'waiting' ? 'network' : 'unknown');
  const text = h('p', '', it.status === 'error' ? t(`advice.${code}`) : '');
  if (it.status === 'waiting') retry = text;
  const box = h('div', `note${it.status === 'waiting' ? ' wait' : ''}`, icon(it.status === 'waiting' ? 'clock' : 'alert', 18), h('b', '', t(`error.${code}`)), text);
  return box;
}

function mainActions(it: ViewItem): HTMLElement {
  if (it.status === 'done') {
    return h('div', 'd-acts', button('btn primary', 'open', t('action.open'), () => void actions.open(it.id)), button('btn', 'folder', t('action.folder'), () => void actions.showInFolder(it.id)));
  }
  if (it.status === 'error') {
    const how = fixFor(it.errorCode);
    return h(
      'div',
      'd-acts',
      button('btn primary', how === 'renew' ? 'link' : 'retry', t(`action.${how}`), () => actions.fix(it)),
      how === 'redownload'
        ? null
        : it.errorCode === 'changed'
          ? button('btn', 'retry', t('action.startOver'), () => void actions.redownload([it.id]))
          : how === 'renew'
            ? button('btn', 'retry', t('action.retry'), () => void actions.resume([it.id]))
            : null,
    );
  }
  return h(
    'div',
    'd-acts',
    canPause(it) ? button('btn', 'pause', t('action.pause'), () => void actions.pause([it.id])) : button('btn primary', 'play', t(it.held ? 'action.startNow' : 'action.resume'), () => void actions.resume([it.id])),
  );
}

function progress(it: ViewItem): HTMLElement {
  percentEl = h('strong');
  doneEl = h('span', 'sub n');
  partsCount = h('span', 'n');
  const canvas = h('canvas');
  canvas.id = 'segMap';
  canvas.setAttribute('role', 'img');
  if (it.size !== null) parts = new Surface(canvas, redrawDetails);
  return h('section', '', h('div', 'big', percentEl, doneEl), it.size === null ? null : h('h3', '', t('details.parts'), partsCount), it.size === null ? null : canvas);
}

function speed(): HTMLElement {
  peak = h('span', 'n');
  const canvas = h('canvas');
  canvas.id = 'dGraph';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', t('details.speed'));
  graph = new Surface(canvas, redrawDetails);
  return h('section', '', h('h3', '', t('details.speed'), peak), canvas);
}

function facts(it: ViewItem): HTMLElement {
  const list = h('dl', 'facts');
  const row = (k: string, v: Node | string): void => {
    const dd = h('dd', '', v);
    if (typeof v === 'string') dd.title = v;
    list.append(h('dt', '', k), dd);
  };
  row(t('details.size'), it.size === null ? t('details.unknownSize') : sizeText(it.size));
  row(t('details.site'), ltr('', hostOf(it.url)));
  row(t('details.savedTo'), ltr('', it.path ?? it.dir));
  row(t('details.added'), dateText(it.createdAt));
  if (it.finishedAt) row(t('details.finished'), dateText(it.finishedAt));
  return list;
}

/** For one file: its own speed limit, and how many connections it uses. */
function options(it: ViewItem): HTMLElement {
  const limit = button('chip', 'gauge', limitText(it.speedLimitKiBps), () => {
    const set = (kib: number) => () => void attempt(api.setItemOptions({ id: it.id, speedLimitKiBps: kib }));
    openMenu(limit, t('details.limitLabel'), [
      { heading: t('details.limitLabel') },
      { label: t('limit.none'), checked: it.speedLimitKiBps === 0, run: set(0) },
      ...LIMIT_PRESETS.map((kib) => ({ label: limitText(kib), checked: it.speedLimitKiBps === kib, run: set(kib) })),
    ]);
  });
  limit.classList.toggle('on', it.speedLimitKiBps > 0);
  const connections = stepper({
    value: it.connections,
    min: 1,
    max: 16,
    name: t('details.connections'),
    change: (n) => void attempt(api.setItemOptions({ id: it.id, connections: n })),
  });
  if (isRunning(it)) connections.title = t('details.connectionsNext');
  return h('section', 'hash', h('div', 'd-row', h('span', '', t('details.limitLabel')), limit), h('div', 'd-row', h('span', '', t('details.connections')), connections));
}

function verdict(ok: boolean, text: string): HTMLElement {
  return h('div', `verdict ${ok ? 'ok' : 'err'}`, icon(ok ? 'done' : 'failed', 16), text);
}

function hashBox(it: ViewItem): HTMLElement {
  const title = h('h3', '', t('hash.title'));
  if (it.sha256 === null) {
    if (it.hashing !== null) {
      hashing = h('i');
      return h('section', '', title, h('div', 'pb', hashing));
    }
    return h('section', '', h('div', 'd-row', h('span', '', t('hash.title')), button('btn small', 'shield', t('hash.compute'), () => void attempt(api.computeHash(it.id)))));
  }
  const sum = it.sha256;
  if (it.expectedSha256) return h('section', 'hash', title, h('code', '', sum), verdict(it.expectedSha256.toLowerCase() === sum, t(it.expectedSha256.toLowerCase() === sum ? 'hash.checked' : 'hash.differs')));
  const input = h('input', 'inp');
  input.type = 'text';
  input.dir = 'ltr';
  input.spellcheck = false;
  input.placeholder = t('hash.compare');
  input.setAttribute('aria-label', t('hash.compare'));
  const result = h('div');
  result.setAttribute('aria-live', 'polite');
  input.addEventListener('input', () => {
    const given = input.value.trim().toLowerCase();
    result.replaceChildren(...(given ? [verdict(given === sum, t(given === sum ? 'hash.match' : 'hash.differs'))] : []));
  });
  const copy = iconButton('copy', t('hash.copy'), () => {
    // the page has no clipboard permission; selecting the text and the copy command need none
    getSelection()?.selectAllChildren(code);
    if (document.execCommand('copy')) toast(t('hash.copied'), { kind: 'success' });
    getSelection()?.removeAllRanges();
  }, 16);
  const code = h('code', '', sum);
  return h('section', 'hash', h('div', 'd-row', h('span', '', t('hash.title')), copy), code, input, result);
}

function more(it: ViewItem): HTMLElement {
  const list = h('dl', 'facts');
  const row = (k: string, v: Node | string, cls = ''): void => void list.append(h('dt', '', k), h('dd', cls, v));
  const link = h('bdi', '', it.url);
  link.dir = 'ltr';
  row(t('details.link'), link, 'wrap');
  if (it.resumable !== null) row(t('details.resume'), t(it.resumable ? 'details.yes' : 'details.no'));
  if (it.hadHeaders) row(t('details.cookies'), t('details.cookiesUsed'), 'wrap');
  if (it.error) {
    const raw = h('bdi', '', it.error);
    raw.dir = 'ltr';
    row(t('details.message'), raw, 'wrap');
  }
  const fold = h('details', 'fold', h('summary', '', icon('chevron', 16), t('details.more')), h('div', '', list));
  fold.open = moreOpen;
  fold.addEventListener('toggle', () => {
    moreOpen = fold.open;
  });
  return fold;
}

/** The numbers that move. Called on every drawn frame that has news about this download. */
function update(it: ViewItem): void {
  if (percentEl) setText(percentEl, it.size === null ? progressText(it.downloaded, null) : percentText(it, 1));
  if (doneEl) setText(doneEl, it.size === null ? '' : progressText(it.downloaded, it.size));
  if (parts) parts.canvas.setAttribute('aria-label', t('details.partsLabel', { p: percentText(it) }));
  if (hashing && it.hashing !== null) hashing.style.transform = `scaleX(${it.hashing.toFixed(4)})`;
  if (retry) {
    const wait = it.retryAt ? (Date.parse(it.retryAt) - Date.now()) / 1000 : 0;
    setText(retry, wait >= 1 ? t('state.retryIn', { t: spanText(wait) }) : t('state.retryNow'));
  }
}

export function redrawDetails(): void {
  const it = current();
  if (!it || detail?.id !== it.id) return;
  if (parts && it.size) {
    const active = detail.segments.filter((s) => s.active).length;
    drawParts(parts, detail.segments, it.size);
    if (partsCount) setText(partsCount, active > 0 ? String(active) : '');
  }
  if (graph) {
    drawSpeed(graph, detail.speedHistory);
    if (peak) setText(peak, detail.speedHistory.length > 1 ? t('details.peak', { v: rateText(Math.max(...detail.speedHistory)) }) : '');
  }
  if (warnings) setText(warnings, detail.warnings.map((w) => t(`warning.${w}`)).join(' '));
}

export function toggleDetails(on = !live.settings.detailsOpen): void {
  if (on && !store.cursor && store.order.length > 0) store.cursor = store.order[0];
  void api.setSettings({ detailsOpen: on });
  if (!on) byId('list').focus({ preventScroll: true });
}

export function startDetails(): void {
  panel = byId('details');
  onPaint(render);
  let frame = 0;
  api.onDetail((d) => {
    detail = d;
    if (!frame && !document.hidden) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        redrawDetails();
      });
    }
  });
}
