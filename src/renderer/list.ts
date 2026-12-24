/** The list itself: drawing, selection with mouse and keyboard, the row menu, and dragging (out of the window, or inside the queue). */
import type { ViewItem } from '../app/api.ts';
import * as actions from './actions.ts';
import { api } from './api.ts';
import { toggleDetails } from './details.ts';
import { button, byId, h, iconButton, setAttr, setText } from './dom.ts';
import { icon } from './icons.ts';
import { language, sizeText, t, tn } from './i18n.ts';
import { openMenu } from './menu.ts';
import type { MenuPlace } from './menu.ts';
import { createRow, isMovable, rowAt, rowHeight } from './rows.ts';
import { invalidate, onPaint, paintNow, store } from './state.ts';
import { canPause, canResume } from './store.ts';
import { attempt } from './toasts.ts';
import { VirtualList } from './vlist.ts';

let list: HTMLElement;
let rows: VirtualList;
/** The next reorder comes from a batch, so moved rows may glide. A changed view, sort or search jumps. */
let glide = false;

// ---------------------------------------------------------------- selection

/** What an action works on. Pending changes are drawn first, so it is exactly what is on screen. */
export function selection(): string[] {
  paintNow();
  return store.order.filter((id) => store.selected.has(id));
}

export function select(ids: Iterable<string>, cursor: string | null): void {
  store.selected.clear();
  for (const id of ids) store.selected.add(id);
  store.cursor = cursor;
  rows.patchAll();
  invalidate();
}

function selectRange(to: string): void {
  const from = store.order.indexOf(store.anchor ?? store.cursor ?? to);
  const at = store.order.indexOf(to);
  store.anchor ??= store.cursor ?? to;
  select(store.order.slice(Math.min(from, at), Math.max(from, at) + 1), to);
}

function moveCursor(by: number, extend: boolean): void {
  const { order } = store;
  if (order.length === 0) return;
  const at = store.cursor ? order.indexOf(store.cursor) : by > 0 ? -1 : order.length;
  const id = order[Math.max(0, Math.min(order.length - 1, at + by))];
  if (extend) selectRange(id);
  else {
    store.anchor = id;
    select([id], id);
  }
  rows.scrollTo(id);
}

/** Show one download: select it and bring it into view. */
export function reveal(id: string): void {
  paintNow();
  store.anchor = id;
  select([id], id);
  rows.scrollTo(id);
  list.focus({ preventScroll: true });
}

// ------------------------------------------------------------------ actions

function rowMenu(at: MenuPlace): void {
  const ids = selection();
  if (ids.length > 0) openMenu(at, t('action.more'), actions.rowMenu(ids, () => toggleDetails(true)));
}

function toggleRunning(it: ViewItem): void {
  if (canPause(it)) void actions.pause([it.id]);
  else if (canResume(it)) void actions.resume([it.id]);
}

function openOrDetails(it: ViewItem): void {
  if (it.status === 'done') void actions.open(it.id);
  else toggleDetails(true);
}

function onClick(e: MouseEvent): void {
  const hit = rowAt(e.target);
  if (!hit) return select([], null);
  const { id, act, el } = hit;
  const it = store.items.get(id);
  if (!it) return;
  if (act) {
    if (act === 'pause') void actions.pause([id]);
    else if (act === 'resume') void actions.resume([id]);
    else if (act === 'open') void actions.open(id);
    else if (act === 'folder') void actions.showInFolder(id);
    else if (act === 'more') {
      if (!store.selected.has(id)) select([id], id);
      rowMenu(el.querySelector<HTMLElement>('[data-act="more"]') ?? el);
    } else actions.fix(it);
    return;
  }
  if (e.shiftKey) return selectRange(id);
  store.anchor = id;
  if (e.ctrlKey) {
    const next = new Set(store.selected);
    if (!next.delete(id)) next.add(id);
    select(next, id);
  } else select([id], id);
}

function onKey(e: KeyboardEvent): void {
  const it = store.get(store.cursor);
  const page = Math.max(1, Math.floor(list.clientHeight / rowHeight('item')) - 1);
  const move = (by: number) => () => moveCursor(by, e.shiftKey);
  let run: (() => void) | undefined;
  if (e.altKey) {
    if (e.key === 'ArrowUp') run = () => void actions.move(selection(), 'up');
    else if (e.key === 'ArrowDown') run = () => void actions.move(selection(), 'down');
    else if (e.key === 'Enter') run = () => toggleDetails();
  } else if (e.ctrlKey) {
    if (e.code === 'KeyA') run = () => select(store.order, store.cursor ?? store.order[0] ?? null);
  } else {
    const keys: Record<string, (() => void) | undefined> = {
      ArrowDown: move(1),
      ArrowUp: move(-1),
      PageDown: move(page),
      PageUp: move(-page),
      Home: move(-Infinity),
      End: move(Infinity),
      Enter: it && (() => openOrDetails(it)),
      ' ': it && (() => toggleRunning(it)),
      Delete: () => void actions.remove(selection(), e.shiftKey),
      ContextMenu: it && (() => keyboardMenu(it.id)),
      F10: it && e.shiftKey ? () => keyboardMenu(it.id) : undefined,
    };
    run = keys[e.key];
  }
  if (!run) return;
  e.preventDefault();
  run();
}

/** The row menu from the keyboard opens under the row, not at the mouse. */
function keyboardMenu(id: string): void {
  rows.scrollTo(id);
  const r = document.getElementById(`r-${id}`)?.querySelector('.tile')?.getBoundingClientRect();
  if (r) rowMenu({ x: document.dir === 'rtl' ? r.right : r.left, y: r.bottom + 4 });
}

// ----------------------------------------------------------------- dragging

let lifted: string[] = [];
let target: { el: HTMLElement; id: string; after: boolean } | null = null;

function markTarget(next: typeof target): void {
  target?.el.classList.remove('before', 'after');
  target = next;
  target?.el.classList.add(target.after ? 'after' : 'before');
}

export const isDraggingRows = (): boolean => lifted.length > 0;

function onDragStart(e: DragEvent): void {
  const hit = rowAt(e.target);
  const it = hit && store.items.get(hit.id);
  if (!hit || !it || !isMovable(it) || !e.dataTransfer) {
    e.preventDefault(); // a finished file is dragged out by Windows itself, everything else stays where it is
    if (it?.status === 'done') void attempt(api.startDrag(it.id));
    return;
  }
  if (!store.selected.has(it.id)) select([it.id], it.id);
  lifted = selection().filter((id) => isMovable(store.get(id)));
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('application/x-sareea-rows', String(lifted.length));
  requestAnimationFrame(() => {
    for (const id of lifted) document.getElementById(`r-${id}`)?.classList.add('lifted');
  });
}

function onDragOver(e: DragEvent): void {
  if (!isDraggingRows()) return;
  const hit = rowAt(e.target);
  if (!hit || lifted.includes(hit.id) || !isMovable(store.get(hit.id))) return markTarget(null);
  e.preventDefault();
  const r = hit.el.getBoundingClientRect();
  const after = e.clientY > r.top + r.height / 2;
  if (target?.id !== hit.id || target.after !== after) markTarget({ el: hit.el, id: hit.id, after });
}

function onDrop(e: DragEvent): void {
  if (!isDraggingRows() || !target) return;
  e.preventDefault();
  const line = store.order.filter((id) => isMovable(store.get(id)) && !lifted.includes(id));
  const before = target.after ? (line[line.indexOf(target.id) + 1] ?? null) : target.id;
  void actions.move(lifted, { before });
}

function onDragEnd(): void {
  for (const el of list.querySelectorAll('.lifted')) el.classList.remove('lifted');
  lifted = [];
  markTarget(null);
}

// ------------------------------------------------------------ selection bar

let shownBar = '';

function renderSelectionBar(): void {
  const items = store.pick(store.selected);
  const bar = byId('selbar');
  const key = items.length < 2 ? '' : `${items.length}|${items.map((it) => it.status).join()}|${language()}`;
  if (key === shownBar) return;
  shownBar = key;
  bar.hidden = key === '';
  if (key === '') return;
  const action = (ic: 'pause' | 'play' | 'remove' | 'trash', text: string, run: (ids: string[]) => void, cls = ''): HTMLElement => {
    const b = button(`btn ghost ${cls}`.trim(), ic, text, () => run(selection()));
    b.title = text;
    return b;
  };
  const size = items.reduce((sum, it) => sum + (it.size ?? 0), 0);
  bar.replaceChildren(
    h('b', '', tn('selected', items.length)),
    h('span', 'sub n', size > 0 ? sizeText(size) : ''),
    h('span', 'vsep'),
    ...(items.some(canPause) ? [action('pause', t('action.pause'), (ids) => void actions.pause(ids))] : []),
    ...(items.some(canResume) ? [action('play', t('action.resume'), (ids) => void actions.resume(ids))] : []),
    action('remove', t('action.removeShort'), (ids) => void actions.remove(ids, false)),
    ...(items.some((it) => it.status === 'done') ? [action('trash', t('action.trash'), (ids) => void actions.remove(ids, true), 'warnish')] : []),
    h('span', 'vsep'),
    iconButton('close', t('action.clear'), () => select([], null)),
  );
}

// ------------------------------------------------------------------- drawing

function renderEmpty(): void {
  const none = store.order.length === 0;
  byId('empty').hidden = !none;
  list.hidden = none;
  if (!none) return;
  const first = store.items.size === 0 && !store.searching;
  const text = (): string => {
    if (first) return t('empty.text');
    if (store.searching) return t('empty.noneSearch');
    switch (store.view) {
      case 'active': return t('empty.noneActive');
      case 'queue': return t('empty.noneQueue');
      case 'done': return t('empty.noneDone');
      case 'failed': return t('empty.noneFailed');
      default: return t('empty.noneType');
    }
  };
  setText(byId('emptyTitle'), t(first ? 'empty.title' : 'empty.none'));
  setText(byId('emptyText'), text());
  byId('emptyArt').classList.toggle('small', !first);
  byId('emptyArt').replaceChildren(icon(first ? 'link' : store.searching ? 'search' : store.view === 'all' ? 'all' : store.view, first ? 40 : 26));
  byId('emptyAdd').hidden = !first;
  byId('emptyHint').hidden = !first;
  byId('emptyClear').hidden = !store.searching;
}

export function batchArrived(): void {
  glide = true;
}

/** Row heights changed: place everything again. */
export function relayout(): void {
  document.body.classList.toggle('compact', rowHeight('item') < 60);
  invalidate({ reorder: true });
}

export function startList(): void {
  list = byId('list');
  rows = new VirtualList({
    scroller: list,
    spacer: byId('spacer'),
    create: createRow,
    heightOf: rowHeight,
    painted: () => setAttr(list, 'aria-activedescendant', store.cursor && rows?.isLive(store.cursor) ? `r-${store.cursor}` : null),
  });
  onPaint(({ reorder, changed }) => {
    if (reorder) {
      rows.setRows(store.rebuild(), glide);
      glide = false;
      setText(byId('viewTitle'), t(`view.${store.view}`));
      setText(byId('viewCount'), store.searching ? tn('results', store.order.length) : store.order.length > 0 ? tn('files', store.order.length) : '');
      setAttr(list, 'aria-rowcount', String(store.order.length));
      renderEmpty();
    } else if (changed.size > 0) rows.patch(changed);
    setAttr(list, 'aria-activedescendant', store.cursor && rows.isLive(store.cursor) ? `r-${store.cursor}` : null);
    renderSelectionBar();
  });

  list.addEventListener('click', onClick);
  list.addEventListener('dblclick', (e) => {
    const hit = rowAt(e.target);
    const it = hit && !hit.act ? store.items.get(hit.id) : undefined;
    if (it) openOrDetails(it);
  });
  list.addEventListener('keydown', onKey);
  list.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const hit = rowAt(e.target);
    if (!hit) return;
    if (!store.selected.has(hit.id)) {
      store.anchor = hit.id;
      select([hit.id], hit.id);
    }
    rowMenu({ x: e.clientX, y: e.clientY });
  });
  list.addEventListener('dragstart', onDragStart);
  list.addEventListener('dragover', onDragOver);
  list.addEventListener('drop', onDrop);
  list.addEventListener('dragend', onDragEnd);

  // "tries again in 12 s" counts down by itself
  window.setInterval(() => {
    if (document.hidden) return;
    const waiting = [...store.items.values()].filter((it) => it.status === 'waiting').map((it) => it.id);
    if (waiting.length > 0) invalidate({ ids: waiting });
  }, 1000);
}
