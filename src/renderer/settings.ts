/** The settings page. Everything applies at once; there is nothing to confirm. */
import type { IntegrationView, WhenFinished } from '../app/api.ts';
import type { QuietHours, Settings, TimeWindow } from '../app/settings.ts';
import type { StringKey } from '../app/strings.ts';
import { api } from './api.ts';
import { button, byId, h, ltr, setText } from './dom.ts';
import type { Child } from './dom.ts';
import { icon } from './icons.ts';
import type { IconName } from './icons.ts';
import { limitText, t, weekdays } from './i18n.ts';
import { openMenu } from './menu.ts';
import { limitMenu, LIMIT_PRESETS } from './sidebar.ts';
import { live } from './state.ts';
import { attempt, toast } from './toasts.ts';
import { segments, stepper, toggle } from './widgets.ts';

export const SECTIONS = ['saving', 'speed', 'schedule', 'look', 'app', 'browser', 'network', 'about'] as const;
export type Section = (typeof SECTIONS)[number];

const SECTION_ICON: Record<Section, IconName> = { saving: 'folder', speed: 'gauge', schedule: 'clock', look: 'sun', app: 'programs', browser: 'browser', network: 'globe', about: 'alert' };
export const sectionIcon = (s: Section): IconName => SECTION_ICON[s];

export const FINISH: readonly WhenFinished[] = ['none', 'quit', 'sleep', 'shutdown'];

let root: HTMLElement;
let integration: IntegrationView | null = null;
let rowIds = 0;

const change = (patch: Partial<Settings>): void => void attempt(api.setSettings(patch));

/** One line: icon, title, a line of help, and its control at the end. The title names the control for assistive technology. */
function row(ic: IconName | null, title: string, help: Child, ...control: HTMLElement[]): HTMLElement {
  const cap = h('span', 'cap', title);
  cap.id = `set-${++rowIds}`;
  for (const c of control) if (!c.hasAttribute('aria-label') && !c.textContent) c.setAttribute('aria-labelledby', cap.id);
  return h('div', `set-r${ic ? '' : ' in'}`, ic ? icon(ic, 20) : h('span'), h('div', '', cap, help ? h('span', 'sub', help) : null), h('div', 'ctl', ...control));
}

function onOff(ic: IconName, key: { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings], title: StringKey, help?: StringKey): HTMLElement {
  const sw = toggle(live.settings[key], (on) => change({ [key]: on }));
  sw.dataset.k = key;
  return row(ic, t(title), help ? t(help) : null, sw);
}

const number = (ic: IconName, key: 'maxConcurrent' | 'defaultConnections', max: number, title: StringKey, help: StringKey): HTMLElement =>
  row(ic, t(title), t(help), stepper({ value: live.settings[key], min: 1, max, name: t(title), change: (v) => change({ [key]: v }) }));

function timeInput(value: string, name: string, set: (v: string) => void): HTMLInputElement {
  const i = h('input', 'inp time');
  i.type = 'time';
  i.value = value;
  i.setAttribute('aria-label', name);
  i.addEventListener('change', () => {
    if (i.value) set(i.value);
  });
  return i;
}

function dayPicker(days: number[], set: (d: number[]) => void): HTMLElement {
  const chosen = new Set(days);
  const box = h('div', 'days');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', t('set.days'));
  weekdays().forEach((name, i) => {
    const b = h('button', '', name);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(chosen.has(i)));
    b.addEventListener('click', () => {
      if (!chosen.delete(i)) chosen.add(i);
      if (chosen.size === 0) chosen.add(i); // no day at all would silently stop the queue for good
      b.setAttribute('aria-pressed', String(chosen.has(i)));
      set([...chosen].sort());
    });
    box.append(b);
  });
  return box;
}

/** Switch, and while it is on: from, to, days. */
function timeWindow<W extends TimeWindow>(w: W, ic: IconName, title: StringKey, help: StringKey, set: (w: W) => void): HTMLElement[] {
  const sw = toggle(w.enabled, (on) => set({ ...w, enabled: on }));
  sw.dataset.k = title;
  const out = [row(ic, t(title), t(help), sw)];
  if (!w.enabled) return out;
  const overnight = w.stop <= w.start ? h('span', 'sub', t('set.nextDay')) : null;
  out.push(
    h(
      'div',
      'set-r in',
      h('span'),
      h('span', 'cap', t('set.from')),
      h('div', 'ctl', timeInput(w.start, t('set.from'), (start) => set({ ...w, start })), h('span', 'sub', t('set.to')), timeInput(w.stop, t('set.to'), (stop) => set({ ...w, stop })), ...(overnight ? [overnight] : [])),
    ),
    row(null, t('set.days'), null, dayPicker(w.days, (days) => set({ ...w, days }))),
  );
  return out;
}

/** A button that opens a menu of values. */
function choice(text: string, open: () => void): HTMLButtonElement {
  const b = button('btn', null, text, open);
  b.append(icon('chevron', 16));
  b.setAttribute('aria-haspopup', 'menu');
  return b;
}

function quietLimit(q: QuietHours): HTMLElement {
  const b = choice(limitText(q.limitKiBps), () =>
    openMenu(b, t('set.quietLimit'), LIMIT_PRESETS.map((kib) => ({ label: limitText(kib), checked: q.limitKiBps === kib, run: () => change({ quiet: { ...q, limitKiBps: kib } }) }))),
  );
  return row(null, t('set.quietLimit'), null, b);
}

// ------------------------------------------------------------------ browser

const STATE_TONE = { installed: 'ok', missing: '', stale: 'warn' } as const;

function browserRows(): HTMLElement[] {
  const auto = onOff('active', 'browserAutoStart', 'set.auto');
  if (!integration) return [auto];
  const v = integration;
  const ready = v.chrome === 'installed' && v.edge === 'installed';
  const any = v.chrome !== 'missing' || v.edge !== 'missing';
  const stale = v.chrome === 'stale' || v.edge === 'stale';
  const install = button('btn primary', null, t(stale ? 'set.update' : 'set.install'), () => void setIntegration(true));
  const remove = button('btn', null, t('set.uninstall'), () => void setIntegration(false));
  const folder = button('btn', 'folder', t('set.extension.open'), () => void attempt(api.openExtensionFolder()));
  return [
    row('browser', t('set.integration'), t(v.supported ? 'set.integration.d' : 'set.integration.dev'), ...(v.supported ? [...(ready ? [] : [install]), ...(any ? [remove] : [])] : [])),
    ...(v.supported ? [row(null, 'Chrome', null, stateText(v.chrome)), row(null, 'Edge', null, stateText(v.edge))] : []),
    ...(v.extensionDir ? [row('parts', t('set.extension'), t('set.extension.d'), folder)] : []),
    auto,
  ];
}

const stateText = (s: IntegrationView['chrome']): HTMLElement => h('span', `state ${STATE_TONE[s]}`.trim(), t(`set.state.${s}`));

async function setIntegration(on: boolean): Promise<void> {
  const r = await attempt(on ? api.installIntegration() : api.removeIntegration());
  if (!r) return;
  integration = r.integration;
  toast(t(on ? 'toast.integrationInstalled' : 'toast.integrationRemoved'), { kind: 'success' });
  renderSettings();
}

// ------------------------------------------------------------------ network

const ADDRESS = /^(?:\[[0-9a-f:.]+\]|[^\s:/@]+):\d{1,5}$/i;

function proxyRows(): HTMLElement[] {
  const s = live.settings;
  const mode = segments(s.proxyMode, [['system', t('set.proxy.system')], ['none', t('set.proxy.none')], ['manual', t('set.proxy.manual')]] as const, (proxyMode) => change({ proxyMode }));
  const out = [row('globe', t('set.proxy'), t('set.proxy.d'), mode)];
  if (s.proxyMode !== 'manual') return out;

  const field = (value: string, type: string): HTMLInputElement => {
    const i = h('input', 'inp');
    i.type = type;
    i.value = value;
    i.dir = 'ltr';
    i.spellcheck = false;
    i.autocomplete = 'off';
    return i;
  };
  const address = field(s.proxyUrl, 'text');
  address.dataset.k = 'proxyUrl';
  address.placeholder = 'proxy.local:8080';
  const addressRow = row(null, t('set.proxy.address'), t('set.proxy.address.d'), address);
  address.addEventListener('change', () => {
    const v = address.value.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '');
    const bad = v !== '' && !ADDRESS.test(v);
    address.setAttribute('aria-invalid', String(bad));
    setText(addressRow.querySelector('.sub') as HTMLElement, t(bad ? 'set.proxy.bad' : 'set.proxy.address.d'));
    if (!bad) change({ proxyUrl: v });
  });
  const user = field(s.proxyUser, 'text');
  user.dataset.k = 'proxyUser';
  user.addEventListener('change', () => change({ proxyUser: user.value.trim() }));
  const password = field('', 'password');
  password.dataset.k = 'proxyPassword';
  password.placeholder = live.status.proxyPasswordSet ? '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' : '';
  password.addEventListener('change', () => {
    void attempt(api.setProxyPassword(password.value)).then((r) => {
      if (r) toast(t('set.proxy.saved'), { kind: 'success' });
    });
  });
  out.push(addressRow, row(null, t('set.proxy.user'), null, user), row(null, t('set.proxy.password'), t('set.proxy.password.d'), password));
  return out;
}

// -------------------------------------------------------------------- about

function about(): HTMLElement[] {
  const logo = document.querySelector('.brand svg')?.cloneNode(true) as SVGElement;
  logo.setAttribute('width', '44');
  logo.setAttribute('height', '44');
  const keys: [string, StringKey][] = [
    ['Ctrl N', 'keys.add'],
    ['Ctrl K', 'keys.palette'],
    ['Ctrl F', 'keys.search'],
    ['Space', 'keys.space'],
    ['Enter', 'keys.enter'],
    ['Shift F10', 'keys.menu'],
    ['Alt \u2191 \u2193', 'keys.move'],
    ['Del', 'keys.delete'],
  ];
  return [
    h('div', 'about', logo, h('div', '', h('span', 'cap', `${t('app.name')} \u00b7 ${t('set.version', { v: live.version })}`), h('span', 'sub', t('set.privacy')))),
    h('div', 'set-keys', ...keys.map(([k, what]) => h('div', '', t(what), h('kbd', '', k)))),
  ];
}

// --------------------------------------------------------------------- page

export function renderSettings(): void {
  if (root.hidden) return;
  const s = live.settings;
  const y = root.scrollTop;
  const focused = (document.activeElement as HTMLElement | null)?.dataset.k;

  const change1 = button('btn', null, t('set.change'), () => {
    void api.pickFolder().then((r) => {
      if (r.ok && r.dir) change({ defaultDir: r.dir });
    });
  });
  const limit = choice(limitText(s.speedLimitKiBps), () => openMenu(limit, t('limit.title'), limitMenu()));

  const content: Record<Section, HTMLElement[]> = {
    saving: [row('folder', t('set.folder'), ltr('', s.defaultDir), change1), onOff('sort', 'categorySubfolders', 'set.subfolders', 'set.subfolders.d')],
    speed: [
      row('gauge', t('set.limit'), t('set.limit.d'), limit),
      number('queue', 'maxConcurrent', 10, 'set.concurrent', 'set.concurrent.d'),
      number('parts', 'defaultConnections', 16, 'set.connections', 'set.connections.d'),
    ],
    schedule: [
      ...timeWindow(s.schedule, 'clock', 'set.window', 'set.window.d', (schedule) => change({ schedule })),
      ...timeWindow(s.quiet, 'moon', 'set.quiet', 'set.quiet.d', (quiet) => change({ quiet })),
      ...(s.quiet.enabled ? [quietLimit(s.quiet)] : []),
    ],
    look: [
      row('sun', t('set.theme'), null, segments(s.theme, [['system', t('set.system')], ['light', t('set.light')], ['dark', t('set.dark')]] as const, (theme) => change({ theme }))),
      row('language', t('set.language'), null, segments(s.language, [['en', 'English'], ['ar', 'العربية']] as const, (language) => change({ language }))),
      onOff('rows', 'compact', 'set.compact', 'set.compact.d'),
    ],
    app: [
      onOff('tray', 'closeToTray', 'set.tray', 'set.tray.d'),
      onOff('power', 'startWithWindows', 'set.startup'),
      onOff('play', 'resumeOnStart', 'set.resume'),
      onOff('sun', 'keepAwake', 'set.awake'),
      onOff('done', 'notifyOnComplete', 'set.notifyDone'),
      onOff('bell', 'notifyOnError', 'set.notifyError'),
      onOff('copy', 'clipboardWatch', 'set.clipboard', 'set.clipboard.d'),
    ],
    browser: browserRows(),
    network: proxyRows(),
    about: about(),
  };

  const toc = h('nav', 'set-toc');
  toc.setAttribute('aria-label', t('nav.settings'));
  const main = h('div', 'set-main', h('h1', '', t('nav.settings')));
  for (const id of SECTIONS) {
    const section = h('section', '', h('h2', '', t(`set.${id}`)), h('div', 'set-g', ...content[id]));
    section.id = `set-${id}`;
    main.append(section);
    const link = h('button', '', t(`set.${id}`));
    link.type = 'button';
    link.dataset.section = id;
    link.addEventListener('click', () => section.scrollIntoView({ block: 'start' }));
    toc.append(link);
  }
  root.replaceChildren(h('div', 'set-in', toc, main));
  root.scrollTop = y;
  if (focused) root.querySelector<HTMLElement>(`[data-k="${focused}"]`)?.focus({ preventScroll: true });
  markSection();
}

/** The section being read is marked in the side index. */
function markSection(): void {
  const top = root.getBoundingClientRect().top + 90;
  const atEnd = root.scrollTop + root.clientHeight >= root.scrollHeight - 4;
  let here: Section = 'saving';
  for (const id of SECTIONS) if (byId(`set-${id}`).getBoundingClientRect().top <= top) here = id;
  if (atEnd && root.scrollTop > 0) here = 'about';
  for (const b of root.querySelectorAll<HTMLElement>('.set-toc button')) b.setAttribute('aria-current', String(b.dataset.section === here));
}

export function showSettings(section?: Section): void {
  root.hidden = false;
  renderSettings();
  if (section) byId(`set-${section}`).scrollIntoView({ block: 'start' });
  void api.getIntegration().then((r) => {
    if (!r.ok) return;
    integration = r.integration;
    renderSettings();
  });
}

export function startSettings(): void {
  root = byId('settings');
  root.addEventListener('scroll', markSection, { passive: true });
}
