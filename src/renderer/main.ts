/** The main window: puts the parts together, listens to the main process, owns the keys that work everywhere. */
import type { WhenFinished } from '../app/api.ts';
import { extractLinks } from '../app/links.ts';
import type { SortBy } from '../app/settings.ts';
import type { StringKey } from '../app/strings.ts';
import { openAdd } from './add.ts';
import { api } from './api.ts';
import { redrawDetails, startDetails, toggleDetails } from './details.ts';
import { showCountdown } from './dialogs.ts';
import { byId, h, label, setAttr, setText } from './dom.ts';
import { forgetColors } from './graph.ts';
import { icon } from './icons.ts';
import type { IconName } from './icons.ts';
import { limitText, setLanguage, t } from './i18n.ts';
import { batchArrived, isDraggingRows, relayout, reveal, select, startList } from './list.ts';
import { closeMenu, openMenu } from './menu.ts';
import type { MenuEntry } from './menu.ts';
import { openPalette } from './palette.ts';
import type { Command } from './palette.ts';
import { FINISH, renderSettings, sectionIcon, SECTIONS, showSettings, startSettings } from './settings.ts';
import type { Section } from './settings.ts';
import { buildSidebar, LIMIT_PRESETS, markSettings, redrawSpeed, renderSpeed, startSidebar } from './sidebar.ts';
import { invalidate, live, onPaint, store } from './state.ts';
import { LIBRARY, TYPES } from './store.ts';
import type { View } from './store.ts';
import { attempt, toast } from './toasts.ts';

const search = byId<HTMLInputElement>('search');
const list = byId('list');
const narrow = matchMedia('(max-width: 860px)');
/** On a narrow window the sidebar starts collapsed; this is whether it was opened there. */
let openedNarrow = false;

// ----------------------------------------------------------------- pages

const settingsShown = (): boolean => !byId('settings').hidden;

function goTo(view: View): void {
  closeSettings();
  if (store.view !== view) list.scrollTop = 0;
  store.view = view;
  invalidate({ reorder: true });
}

function openSettings(section?: Section): void {
  byId('listPane').hidden = true;
  byId('details').classList.add('covered');
  markSettings(true);
  showSettings(section);
}

function closeSettings(): void {
  if (!settingsShown()) return;
  byId('settings').hidden = true;
  byId('listPane').hidden = false;
  byId('details').classList.remove('covered');
  markSettings(false);
}

function applyRail(): void {
  document.body.classList.toggle('rail', narrow.matches ? !openedNarrow : live.settings.sidebarCollapsed);
}

// ---------------------------------------------------------------- header

const setSort = (sortBy: SortBy): void => void attempt(api.setSettings({ sortBy }));
const setFinish = (action: WhenFinished): void => void attempt(api.setWhenFinished(action));
const SORTS: SortBy[] = ['added', 'name', 'size'];
const FINISH_ICON: Record<WhenFinished, IconName> = { none: 'close', quit: 'close', sleep: 'moon', shutdown: 'power' };

const sortMenu = (): MenuEntry[] => [{ heading: t('list.sort') }, ...SORTS.map((s) => ({ label: t(`sort.${s}`), checked: live.settings.sortBy === s, run: () => setSort(s) }))];
const finishMenu = (): MenuEntry[] => [
  { heading: t('finish.title') },
  ...FINISH.map((f) => ({ label: t(`finish.${f}`), checked: live.status.whenFinished === f, run: () => setFinish(f) })),
];
const moreMenu = (): MenuEntry[] => [
  { heading: t('list.view') },
  { label: t('list.compact'), checked: live.settings.compact, toggle: true, run: () => void attempt(api.setSettings({ compact: !live.settings.compact })) },
  { label: t('list.mini'), checked: live.status.miniOpen, toggle: true, run: () => void attempt(api.showMini(!live.status.miniOpen)) },
  '-',
  ...finishMenu(),
];

const canPauseAll = (): boolean => live.status.active + live.status.waiting + live.status.queued > 0;

function renderHead(): void {
  const s = live.status;
  const all = byId('btnAll');
  const pausing = canPauseAll();
  all.hidden = !pausing && s.paused === 0;
  const text = t(pausing ? 'list.pauseAll' : 'list.resumeAll');
  if (all.dataset.v !== text) {
    all.dataset.v = text;
    all.replaceChildren(icon(pausing ? 'pause' : 'play', 16), h('span', 'l', text));
    label(all, text);
  }
  const sort = byId('btnSort');
  const by = t(`sort.${live.settings.sortBy}`);
  if (sort.dataset.v !== by) {
    sort.dataset.v = by;
    sort.replaceChildren(icon('sort', 16), h('span', 'l', by));
    label(sort, `${t('list.sort')}: ${by}`);
  }
  const chip = byId('finishChip');
  chip.hidden = s.whenFinished === 'none';
  if (s.whenFinished !== 'none') chip.replaceChildren(icon(FINISH_ICON[s.whenFinished], 14), h('span', 'l', t(`finish.chip.${s.whenFinished}`)));
  setAttr(byId('btnDetails'), 'aria-pressed', String(live.settings.detailsOpen));
}

// ---------------------------------------------------------------- search

function runSearch(text: string): void {
  if (search.value !== text) search.value = text;
  if (text) closeSettings();
  store.query = text;
  byId('searchClear').hidden = text === '';
  byId('searchHints').hidden = text !== '' || document.activeElement !== search;
  list.scrollTop = 0;
  invalidate({ reorder: true });
}

function buildSearchHints(): void {
  const hint = (key: StringKey, text: string): HTMLElement => {
    const b = h('button', 'chip', t(key));
    b.type = 'button';
    b.tabIndex = -1;
    b.title = text;
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault(); // the search field keeps the focus
      runSearch(text);
      search.setSelectionRange(text.length, text.length);
    });
    return b;
  };
  byId('searchHints').replaceChildren(
    h('span', 'sub', t('search.hint')),
    hint('search.type', 'type:video '),
    hint('search.size', 'size>1gb '),
    hint('search.site', 'site:'),
    hint('search.failed', 'is:failed '),
  );
}

// -------------------------------------------------------------- commands

function commands(): Command[] {
  const s = live.settings;
  const setting = (icon: IconName, name: string, patch: Parameters<typeof api.setSettings>[0], also: StringKey[]): Command => ({ icon, name, also, run: () => void attempt(api.setSettings(patch)) });
  return [
    { icon: 'add', name: t('add.button'), keys: 'Ctrl N', also: ['add.button'], run: () => openAdd() },
    canPauseAll()
      ? { icon: 'pause', name: t('list.pauseAll'), also: ['list.pauseAll'], run: () => void attempt(api.stopQueue()) }
      : { icon: 'play', name: t('list.resumeAll'), also: ['list.resumeAll'], run: () => void attempt(api.startQueue()) },
    { icon: 'gear', name: t('nav.settings'), keys: 'Ctrl ,', also: ['nav.settings'], run: () => openSettings() },
    { icon: 'panel', name: t('list.details'), keys: 'Alt Enter', also: ['list.details'], run: () => toggleDetails() },
    { icon: 'mini', name: t('list.mini'), also: ['list.mini'], run: () => void attempt(api.showMini(!live.status.miniOpen)) },
    s.speedLimitKiBps > 0
      ? setting('gauge', t('palette.noLimit'), { speedLimitKiBps: 0 }, ['palette.noLimit'])
      : setting('gauge', t('palette.limit', { v: limitText(1024) }), { speedLimitKiBps: 1024 }, ['limit.title']),
    ...LIBRARY.map((v, i): Command => ({ icon: v, name: t('palette.go', { v: t(`view.${v}`) }), keys: `Ctrl ${i + 1}`, also: [`view.${v}`], run: () => goTo(v) })),
    ...TYPES.map((v): Command => ({ icon: v, name: t('palette.go', { v: t(`view.${v}`) }), also: [`view.${v}`], run: () => goTo(v) })),
    ...LIMIT_PRESETS.filter((kib) => kib !== s.speedLimitKiBps && (kib !== 1024 || s.speedLimitKiBps > 0)).map((kib) => setting('gauge', t('palette.limit', { v: limitText(kib) }), { speedLimitKiBps: kib }, ['limit.title'])),
    ...(['system', 'light', 'dark'] as const).filter((x) => x !== s.theme).map((x) => setting(x === 'dark' ? 'moon' : 'sun', t('palette.theme', { v: t(`set.${x}`) }), { theme: x }, ['set.theme', `set.${x}`])),
    s.language === 'en' ? setting('language', 'العربية', { language: 'ar' }, ['set.language']) : setting('language', 'English', { language: 'en' }, ['set.language']),
    setting('rows', t('list.compact'), { compact: !s.compact }, ['list.compact']),
    ...FINISH.filter((f) => f !== live.status.whenFinished).map((f): Command => ({ icon: FINISH_ICON[f], name: t('palette.finish', { v: t(`finish.${f}`) }), also: ['finish.title', `finish.${f}`], run: () => setFinish(f) })),
    ...SECTIONS.map((x): Command => ({ icon: sectionIcon(x), name: t('palette.settings', { v: t(`set.${x}`) }), also: ['nav.settings', `set.${x}`], run: () => openSettings(x) })),
    ...[...store.items.values()].map((it): Command => ({
      icon: it.category,
      name: it.name,
      run: () => {
        runSearch('');
        goTo('all');
        reveal(it.id);
      },
    })),
  ];
}

// ------------------------------------------------------------------- keys

const typing = (e: Event): boolean => e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && !['checkbox', 'radio'].includes(e.target.type));

function onKey(e: KeyboardEvent): void {
  if (document.querySelector('dialog[open]')) return;
  // physical keys, so they also work while an Arabic keyboard layout is on
  if (e.ctrlKey && !e.altKey && !e.shiftKey) {
    const digit = /^Digit([1-5])$/.exec(e.code);
    const run =
      e.code === 'KeyN' ? () => openAdd()
      : e.code === 'KeyK' ? () => openPalette(commands())
      : e.code === 'KeyF' ? () => search.select()
      : e.code === 'Comma' ? () => openSettings()
      : digit ? () => goTo(LIBRARY[Number(digit[1]) - 1])
      : null;
    if (!run) return;
    e.preventDefault();
    closeMenu();
    run();
    return;
  }
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if (document.activeElement === search) {
    if (search.value) runSearch('');
    else list.focus();
  } else if (settingsShown()) closeSettings();
  else if (live.settings.detailsOpen && store.cursor) toggleDetails(false);
  else if (store.selected.size > 0) select([], null);
}

// ------------------------------------------------------------ paste and drop

function addFromText(text: string): void {
  if (extractLinks(text, 1).length > 0) openAdd({ text });
  else toast(t('toast.noLink'));
}

const carriesLink = (e: DragEvent): boolean => !isDraggingRows() && !!e.dataTransfer && [...e.dataTransfer.types].some((x) => x === 'text/uri-list' || x === 'text/plain');

function startPasteAndDrop(): void {
  document.addEventListener('paste', (e) => {
    if (typing(e) || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    addFromText(e.clipboardData?.getData('text/plain') ?? '');
  });
  window.addEventListener('dragover', (e) => {
    if (isDraggingRows()) return;
    e.preventDefault();
    const ok = carriesLink(e);
    if (e.dataTransfer) e.dataTransfer.dropEffect = ok ? 'copy' : 'none';
    byId('drop').hidden = !ok;
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) byId('drop').hidden = true;
  });
  window.addEventListener('drop', (e) => {
    byId('drop').hidden = true;
    if (isDraggingRows()) return;
    e.preventDefault();
    if (carriesLink(e)) addFromText(e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || '');
  });
}

// ------------------------------------------------------------------ start

/** Fill in everything that depends on the language. */
function translatePage(): void {
  setLanguage(live.settings.language);
  for (const e of document.querySelectorAll<HTMLElement>('[data-icon]')) {
    const text = e.dataset.text as StringKey | undefined;
    e.replaceChildren(icon(e.dataset.icon as IconName, Number(e.dataset.size ?? 18)), ...(text ? [h('span', 'l', t(text))] : []));
  }
  for (const e of document.querySelectorAll<HTMLElement>('[data-text]:not([data-icon])')) setText(e, t(e.dataset.text as StringKey));
  for (const e of document.querySelectorAll<HTMLElement>('[data-label]')) {
    const text = t(e.dataset.label as StringKey);
    if (e instanceof HTMLButtonElement) label(e, text);
    else e.setAttribute('aria-label', text);
  }
  for (const e of document.querySelectorAll<HTMLElement>('[data-title]')) e.title = t(e.dataset.title as StringKey);
  for (const e of document.querySelectorAll<HTMLInputElement>('[data-placeholder]')) e.placeholder = t(e.dataset.placeholder as StringKey);
  buildSearchHints();
  buildSidebar(goTo);
}

function wireHeader(): void {
  const menuOn = (id: string, name: StringKey, entries: () => MenuEntry[]): void => {
    const b = byId(id);
    b.addEventListener('click', () => openMenu(b, t(name), entries()));
  };
  menuOn('btnSort', 'list.sort', sortMenu);
  menuOn('btnMore', 'list.more', moreMenu);
  menuOn('finishChip', 'finish.title', finishMenu);
  byId('btnAll').addEventListener('click', () => void attempt(canPauseAll() ? api.stopQueue() : api.startQueue()));
  byId('btnDetails').addEventListener('click', () => toggleDetails());
  byId('btnAdd').addEventListener('click', () => openAdd());
  byId('emptyAdd').addEventListener('click', () => openAdd());
  byId('emptyClear').addEventListener('click', () => runSearch(''));
  byId('btnSettings').addEventListener('click', () => openSettings());
  byId('btnRail').addEventListener('click', () => {
    if (narrow.matches) {
      openedNarrow = !openedNarrow;
      applyRail();
    } else void attempt(api.setSettings({ sidebarCollapsed: !live.settings.sidebarCollapsed }));
  });
  search.addEventListener('input', () => runSearch(search.value));
  search.addEventListener('focus', () => (byId('searchHints').hidden = search.value !== ''));
  search.addEventListener('blur', () => (byId('searchHints').hidden = true));
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'Enter') return;
    e.preventDefault();
    if (store.order.length > 0) reveal(store.order[0]);
  });
  byId('searchClear').addEventListener('click', () => {
    runSearch('');
    search.focus();
  });
  byId('searchKeys').addEventListener('click', () => openPalette(commands()));
  document.addEventListener('keydown', onKey);
  // the focus ring in the list belongs to the keyboard
  document.addEventListener('keydown', () => document.body.classList.add('keyboard'), true);
  document.addEventListener('pointerdown', () => document.body.classList.remove('keyboard'), true);
}

async function start(): Promise<void> {
  const s = await api.getState();
  live.settings = s.settings;
  live.status = s.status;
  live.version = s.version;
  store.sort = s.settings.sortBy;
  store.apply({ upserts: s.items, removed: [] });

  // the list draws first: it works out the order, the counts and the cursor that the others show
  startList();
  startSidebar();
  startDetails();
  startSettings();
  onPaint(renderHead);
  translatePage();
  applyRail();
  relayout();
  wireHeader();
  startPasteAndDrop();

  narrow.addEventListener('change', () => {
    openedNarrow = false;
    applyRail();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    forgetColors();
    redrawSpeed();
    redrawDetails();
  });

  api.onItems((batch) => {
    const { changed, reorder } = store.apply(batch);
    if (reorder) batchArrived();
    invalidate({ reorder, ids: changed });
  });
  api.onStatus((status) => {
    live.status = status;
    renderSpeed();
    invalidate();
  });
  api.onSettings((next) => {
    const before = live.settings;
    live.settings = next;
    store.sort = next.sortBy;
    if (before.language !== next.language) {
      closeMenu();
      translatePage();
    }
    if (before.compact !== next.compact || before.language !== next.language || before.sortBy !== next.sortBy) relayout();
    applyRail();
    renderSettings();
    renderSpeed();
    invalidate();
  });
  api.onShowAdd((prefill) => openAdd({ prefill }));
  api.onToast((m) => toast(t(`toast.${m.code}`, { name: m.name ?? '' }), { kind: m.kind }));
  api.onCountdown(showCountdown);
  api.onNavigate(() => openSettings());
  await api.ready();
  document.body.dataset.ready = '1';
  list.focus({ preventScroll: true });
}

void start();
