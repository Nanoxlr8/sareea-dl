/** Sidebar: library, file types, the live speed card with its limit menu, settings. */
import { api } from './api.ts';
import { byId, h, label, setAttr, setText } from './dom.ts';
import { drawSpeed, Surface } from './graph.ts';
import { icon } from './icons.ts';
import { limitText, rateText, spanText, t, tn } from './i18n.ts';
import { openMenu } from './menu.ts';
import type { MenuEntry } from './menu.ts';
import { live, onPaint, store } from './state.ts';
import { LIBRARY, TYPES } from './store.ts';
import type { View } from './store.ts';
import { attempt } from './toasts.ts';

/** KiB/s: 10, 5, 2, 1 MB/s and 512 KB/s. */
export const LIMIT_PRESETS = [10240, 5120, 2048, 1024, 512];

const links = new Map<View, { button: HTMLButtonElement; count: HTMLElement }>();
const samples: number[] = new Array<number>(60).fill(0);
let settingsShown = false;
let graph: Surface | null = null;

export function buildSidebar(go: (v: View) => void): void {
  links.clear();
  for (const [id, views] of [['navLib', LIBRARY], ['navType', TYPES]] as const) {
    byId(id).replaceChildren(
      ...views.map((v) => {
        const count = h('span', 'c');
        const b = h('button', `nav-i${v === 'failed' ? ' err' : ''}`, icon(v), h('span', 'l', t(`view.${v}`)), count);
        b.type = 'button';
        b.title = t(`view.${v}`);
        b.dataset.view = v;
        b.addEventListener('click', () => go(v));
        links.set(v, { button: b, count });
        return b;
      }),
    );
  }
  renderNav();
  renderSpeed();
}

export function markSettings(on: boolean): void {
  settingsShown = on;
  renderNav();
}

function renderNav(): void {
  for (const [v, { button, count }] of links) {
    const n = store.counts.get(v) ?? 0;
    setText(count, n > 0 ? n.toLocaleString('en') : '');
    setAttr(button, 'aria-current', v === store.view && !settingsShown ? 'page' : null);
    setAttr(button, 'aria-label', n > 0 ? `${t(`view.${v}`)}, ${tn('files', n)}` : t(`view.${v}`));
  }
  setAttr(byId('btnSettings'), 'aria-current', settingsShown ? 'page' : null);
}

export function renderSpeed(): void {
  const s = live.status;
  const [number, unit] = rateText(s.speed).split(' ');
  const now = byId('spNow');
  if (now.dataset.v !== number + unit) {
    now.dataset.v = number + unit;
    now.replaceChildren(number, h('small', '', unit));
  }
  const busy = s.active > 0 ? [tn('active', s.active), s.eta === null ? '' : t('fact.left', { t: spanText(s.eta) })] : [s.waiting > 0 ? t('speed.waiting') : t('speed.idle')];
  setText(byId('spSub'), busy.filter(Boolean).join(' \u00b7 '));

  const limit = byId('btnLimit');
  const text = limitText(s.limitKiBps);
  if (limit.dataset.v !== text) {
    limit.dataset.v = text;
    limit.replaceChildren(icon('gauge', 14), h('span', 'l', text));
    limit.classList.toggle('on', s.limitKiBps > 0);
    label(limit, s.quietHours ? `${t('speed.quiet')}: ${text}` : t('limit.button', { v: text }));
  }
}

const setLimit = (kib: number): void => void attempt(api.setSettings({ speedLimitKiBps: kib }));

/** "Custom [ 2.5 ] MB/s", as the last line of the limit menu. */
function customLimit(): HTMLFormElement {
  const input = h('input', 'inp');
  input.type = 'text';
  input.inputMode = 'decimal';
  input.dir = 'ltr';
  input.setAttribute('aria-label', `${t('limit.custom')} (${t('limit.unit')})`);
  const current = live.settings.speedLimitKiBps;
  if (current > 0 && !LIMIT_PRESETS.includes(current)) input.value = String(Number((current / 1024).toFixed(2)));
  const form = h('form', '', h('span', '', t('limit.custom')), input, h('span', '', t('limit.unit')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const kib = Math.round(Number(input.value.replace(',', '.')) * 1024);
    if (!Number.isFinite(kib) || kib < 1 || kib > 10_000_000) return input.setAttribute('aria-invalid', 'true');
    form.closest<HTMLElement>('.menu')?.hidePopover();
    setLimit(kib);
  });
  return form;
}

export function limitMenu(): MenuEntry[] {
  const now = live.settings.speedLimitKiBps;
  return [
    { heading: t('limit.title') },
    { label: t('limit.none'), checked: now === 0, run: () => setLimit(0) },
    ...LIMIT_PRESETS.map((kib) => ({ label: limitText(kib), checked: now === kib, run: () => setLimit(kib) })),
    '-',
    { form: customLimit() },
  ];
}

export function redrawSpeed(): void {
  if (graph) drawSpeed(graph, samples);
}

export function startSidebar(): void {
  graph = new Surface(byId<HTMLCanvasElement>('spGraph'), redrawSpeed);
  window.setInterval(() => {
    samples.push(live.status.speed);
    samples.shift();
    if (!document.hidden) redrawSpeed();
  }, 1000);
  onPaint(({ reorder }) => {
    if (reorder) renderNav();
  });
  const limit = byId('btnLimit');
  limit.addEventListener('click', () => openMenu(limit, t('limit.title'), limitMenu()));
}
