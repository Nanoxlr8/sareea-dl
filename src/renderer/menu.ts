/** Popup menus: row menu, sort and view, speed limits. A popover, so Escape, outside clicks and stacking come from the browser. */
import { h } from './dom.ts';
import { icon } from './icons.ts';
import type { IconName } from './icons.ts';
import { rtl } from './i18n.ts';

export type MenuEntry =
  | { label: string; icon?: IconName; keys?: string; danger?: boolean; checked?: boolean; /** Switches on and off by itself instead of being one of a few. */ toggle?: boolean; run: () => void }
  | { heading: string }
  | { form: HTMLFormElement }
  | '-';

export type MenuPlace = { x: number; y: number } | HTMLElement;

let current: HTMLElement | null = null;
/** The button whose menu just closed: pressing it again closes the menu, it does not open it a second time. */
let closed: { at: MenuPlace; when: number } | null = null;

export function closeMenu(): void {
  current?.hidePopover();
}

function entry(e: MenuEntry): HTMLElement {
  if (e === '-') return h('hr');
  if ('heading' in e) return h('div', 'mh', e.heading);
  if ('form' in e) return e.form;
  const b = h('button', `mi${e.danger ? ' danger' : ''}`, e.checked === undefined ? (e.icon ? icon(e.icon, 16) : h('span')) : e.checked ? icon('check', 16) : h('span'), h('span', 'l', e.label), e.keys ? h('kbd', '', e.keys) : null);
  b.type = 'button';
  b.setAttribute('role', e.checked === undefined ? 'menuitem' : e.toggle ? 'menuitemcheckbox' : 'menuitemradio');
  if (e.checked !== undefined) b.setAttribute('aria-checked', String(e.checked));
  b.addEventListener('click', () => {
    closeMenu();
    e.run();
  });
  b.addEventListener('pointermove', () => b.focus({ preventScroll: true }));
  return b;
}

function placeMenu(menu: HTMLElement, at: MenuPlace): void {
  const { width, height } = menu.getBoundingClientRect();
  const gap = 8;
  let x: number;
  let y: number;
  if (at instanceof HTMLElement) {
    const r = at.getBoundingClientRect();
    x = rtl() ? r.left : r.right - width;
    // a button on the reading side opens towards the middle of the window
    if (rtl() ? r.right > innerWidth - 260 : r.left < 260) x = rtl() ? r.right - width : r.left;
    y = r.bottom + 6 + height > innerHeight - gap ? r.top - height - 6 : r.bottom + 6;
  } else {
    x = rtl() ? at.x - width : at.x;
    y = at.y + height > innerHeight - gap ? at.y - height : at.y;
  }
  menu.style.left = `${Math.max(gap, Math.min(x, innerWidth - width - gap))}px`;
  menu.style.top = `${Math.max(gap, Math.min(y, innerHeight - height - gap))}px`;
}

export function openMenu(at: MenuPlace, label: string, entries: MenuEntry[]): void {
  if (at instanceof HTMLElement && closed?.at === at && performance.now() - closed.when < 250) return;
  closeMenu();
  const back = document.activeElement as HTMLElement | null;
  const menu = h('div', 'menu', ...entries.map(entry));
  menu.popover = 'auto';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  document.body.append(menu);
  current = menu;
  if (at instanceof HTMLElement) at.setAttribute('aria-expanded', 'true');

  const items = [...menu.querySelectorAll<HTMLElement>('.mi, form .inp')];
  let typed = '';
  let typedAt = 0;
  menu.addEventListener('keydown', (e) => {
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number): void => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home' && !(e.target instanceof HTMLInputElement)) go(0);
    else if (e.key === 'End' && !(e.target instanceof HTMLInputElement)) go(items.length - 1);
    else if (e.key === 'Tab') {
      e.preventDefault();
      closeMenu();
    } else if (e.key.length === 1 && e.key !== ' ' && !(e.target instanceof HTMLInputElement)) {
      typed = Date.now() - typedAt > 700 ? e.key : typed + e.key;
      typedAt = Date.now();
      items.find((x) => x.textContent?.toLowerCase().startsWith(typed.toLowerCase()))?.focus();
    }
    e.stopPropagation();
  });
  menu.addEventListener('contextmenu', (e) => e.preventDefault());
  menu.addEventListener('toggle', (e) => {
    if (e.newState !== 'closed') return;
    closed = { at, when: performance.now() };
    if (current === menu) current = null;
    if (at instanceof HTMLElement) at.removeAttribute('aria-expanded');
    // the focus goes back only if the menu still had it: a chosen command may have moved it somewhere else
    if (menu.contains(document.activeElement) || document.activeElement === document.body) back?.focus({ preventScroll: true });
    menu.remove();
  });

  menu.showPopover();
  placeMenu(menu, at);
  // a menu of choices starts on the current one, a menu of commands on the first
  const choices = menu.querySelectorAll('.mi:not([role="menuitemradio"])').length === 0;
  ((choices ? menu.querySelector<HTMLElement>('[aria-checked="true"]') : null) ?? items[0])?.focus({ preventScroll: true });
}
