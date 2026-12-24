/** One row of the list: tile, name, progress bar, a quiet line of facts, percentage or actions. */
import type { ErrorCode, ViewItem } from '../app/api.ts';
import { percent } from '../app/fmt.ts';
import { button, h, hostOf, iconButton, label, setAttr, setName, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { IconName } from './icons.ts';
import { clockText, language, progressText, rateText, sizeText, spanText, t, whenText } from './i18n.ts';
import { live, store } from './state.ts';
import { canPause, isFailed, isInLine, isRunning } from './store.ts';
import type { Group } from './store.ts';
import type { RowKind, RowView } from './vlist.ts';

export const GROUP_HEIGHT = 36;
export const ROW_HEIGHT = 64;
export const COMPACT_HEIGHT = 40;

export type Fix = 'renew' | 'retry' | 'redownload';
/** What gets a failed download going again. */
export function fixFor(code: ErrorCode | null): Fix {
  switch (code) {
    case 'expired':
    case 'forbidden':
    case 'auth':
    case 'webPage':
    case 'notFound':
    case 'changed':
      return 'renew';
    case 'hash':
      return 'redownload';
    default:
      return 'retry';
  }
}

interface Facts {
  state: string;
  tone: '' | 'run' | 'warn' | 'err';
  a: string;
  b: string;
  x: string;
}

function factsOf(it: ViewItem): Facts {
  const host = hostOf(it.url);
  const size = it.size === null ? '' : sizeText(it.size);
  const partly = it.downloaded > 0 ? progressText(it.downloaded, it.size) : size;
  switch (it.status) {
    case 'downloading':
      return { state: rateText(it.speed), tone: 'run', a: partly, b: it.eta === null ? '' : t('fact.left', { t: spanText(it.eta) }), x: host };
    case 'waiting': {
      const wait = it.retryAt ? (Date.parse(it.retryAt) - Date.now()) / 1000 : 0;
      return { state: t(`error.${it.errorCode ?? 'network'}`), tone: 'warn', a: partly, b: wait >= 1 ? t('state.retryIn', { t: spanText(wait) }) : t('state.retryNow'), x: host };
    }
    case 'probing':
    case 'verifying':
      return { state: t(`state.${it.status}`), tone: 'run', a: partly, b: '', x: host };
    case 'done':
      return { state: '', tone: '', a: size, b: it.hashing === null ? whenText(it.finishedAt ?? it.createdAt) : t('state.hashing', { p: `${Math.floor(it.hashing * 100)}%` }), x: host };
    case 'error':
      return { state: t(`error.${it.errorCode ?? 'unknown'}`), tone: 'err', a: partly, b: '', x: host };
    case 'cancelled':
      return { state: t('state.cancelled'), tone: 'warn', a: partly, b: '', x: host };
    case 'paused':
      return { state: t(it.held ? 'state.held' : 'state.paused'), tone: it.held ? '' : 'warn', a: partly, b: '', x: host };
    default:
      return { state: it.startAt ? t('state.scheduled', { t: clockText(it.startAt) }) : t('state.queued'), tone: '', a: partly, b: '', x: host };
  }
}

type RowAct = 'pause' | 'resume' | 'open' | 'folder' | 'more' | Fix;
const ACT_ICON: Record<RowAct, IconName> = { pause: 'pause', resume: 'play', open: 'open', folder: 'folder', more: 'more', renew: 'link', retry: 'retry', redownload: 'retry' };

function actionsFor(it: ViewItem): RowAct[] {
  if (it.status === 'done') return ['open', 'folder'];
  if (it.status === 'error') return [fixFor(it.errorCode), 'more'];
  return [canPause(it) ? 'pause' : 'resume', 'more'];
}

/** The row under an event target, and the button in it if there was one. */
export function rowAt(target: EventTarget | null): { id: string; act: RowAct | null; el: HTMLElement } | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>('.it');
  if (!el?.dataset.id) return null;
  return { id: el.dataset.id, act: (target.closest<HTMLElement>('[data-act]')?.dataset.act as RowAct | undefined) ?? null, el };
}

function groupView(): RowView {
  const el = h('div', 'vr grp');
  el.setAttribute('role', 'presentation');
  return { el, bind: (key) => setText(el, t(`group.${key.slice(2) as Group}`)) };
}

function itemView(): RowView {
  const el = h('div', 'vr it');
  el.setAttribute('role', 'row');
  el.draggable = true;
  const tile = h('div', 'tile');
  const name = h('div', 'nm');
  const fill = h('i');
  const bar = h('div', 'pb', fill);
  bar.setAttribute('role', 'progressbar');
  const state = h('span', 'st');
  const a = h('span', 'a n');
  const b = h('span', 'b n');
  const x = h('span', 'x');
  const mid = h('div', 'mid', name, bar, h('div', 'meta', state, a, b, x));
  mid.setAttribute('role', 'gridcell');
  const pct = h('span', 'pct');
  const acts = h('div', 'acts');
  const end = h('div', 'end', pct, acts);
  end.setAttribute('role', 'gridcell');
  el.append(h('div', 'card', tile, mid, end));

  let id = '';
  let category = '';
  let shownActs = '';
  let shownScale = '';
  let wasDone = false;

  const bind = (key: string, index: number): void => {
    const it = store.items.get(key);
    if (!it) return;
    const reused = id !== key;
    if (reused) {
      id = key;
      el.id = `r-${key}`;
      el.dataset.id = key;
    }
    setAttr(el, 'aria-rowindex', String(index + 1));
    setAttr(el, 'aria-selected', String(store.selected.has(key)));
    el.classList.toggle('cur', store.cursor === key);

    if (category !== it.category) {
      category = it.category;
      tile.dataset.c = it.category;
      tile.replaceChildren(icon(it.category, 20));
    }
    setName(name, it.name);

    const running = isRunning(it);
    const done = it.status === 'done';
    el.classList.toggle('run', running);
    el.classList.toggle('err', it.status === 'error');

    // the bar: gone for finished files. When a file finishes in view it fades first, then the row changes its height of content
    const p = percent(it.downloaded, it.size);
    const hasBar = !done && it.status !== 'error' && it.size !== null && (running || p > 0);
    const justDone = done && !wasDone && !reused && !bar.hidden;
    wasDone = done;
    bar.classList.toggle('gone', justDone);
    if (!justDone) bar.hidden = !hasBar;
    const scale = `scaleX(${((done ? 100 : p) / 100).toFixed(4)})`;
    if (scale !== shownScale) {
      shownScale = scale;
      if (reused) {
        // a recycled row must not animate from the previous file's progress
        fill.style.transition = 'none';
        requestAnimationFrame(() => {
          fill.style.transition = '';
        });
      }
      fill.style.transform = scale;
    }
    bar.classList.toggle('idle', !running || it.status === 'waiting');
    setAttr(bar, 'aria-valuenow', p.toFixed(0));
    setAttr(bar, 'aria-label', it.name);

    const f = factsOf(it);
    setAttr(state, 'class', f.tone ? `st ${f.tone}` : 'st');
    setText(state, f.state);
    setText(a, f.a);
    setText(b, f.b);
    setText(x, f.x);
    setText(pct, hasBar ? `${Math.floor(p)}%` : '');

    const want = actionsFor(it);
    const wantKey = want.join() + language();
    if (shownActs !== wantKey) {
      shownActs = wantKey;
      acts.replaceChildren(
        ...want.map((act) => {
          const text = act === 'more' ? t('action.more') : t(`action.${act}`);
          const node = act === 'renew' || act === 'retry' || act === 'redownload' ? button('btn small', ACT_ICON[act], text) : iconButton(ACT_ICON[act], text);
          label(node, text);
          node.dataset.act = act;
          node.tabIndex = -1; // the list is one tab stop; the same actions are in the row menu and on keys
          return node;
        }),
      );
    }
  };
  return { el, bind };
}

export const createRow = (kind: RowKind): RowView => (kind === 'group' ? groupView() : itemView());
export const rowHeight = (kind: RowKind): number => (kind === 'group' ? GROUP_HEIGHT : live.settings.compact ? COMPACT_HEIGHT : ROW_HEIGHT);

/** Can this row be moved inside the queue? */
export const isMovable = (it: ViewItem | undefined): boolean => it !== undefined && isInLine(it) && !isFailed(it);
