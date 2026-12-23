/** Ctrl K: every command and every download in one list. Words match in any order, in both languages. */
import { STRINGS } from '../app/strings.ts';
import type { StringKey } from '../app/strings.ts';
import { h } from './dom.ts';
import { icon } from './icons.ts';
import type { IconName } from './icons.ts';
import { language, t } from './i18n.ts';

export interface Command {
  icon: IconName;
  name: string;
  /** Keyboard shortcut to show. */
  keys?: string;
  /** Strings that also find it, so an Arabic interface still answers to "settings" and the other way round. */
  also?: StringKey[];
  run: () => void;
}

const SHOWN_AT_REST = 12;
const SHOWN = 40;

export function openPalette(commands: Command[]): void {
  if (document.querySelector('#palette[open]')) return;
  const other = STRINGS[language() === 'ar' ? 'en' : 'ar'];
  const index = commands.map((c) => ({ command: c, text: [c.name, ...(c.also ?? []).map((k) => other[k])].join(' ').toLowerCase() }));

  const input = h('input');
  input.type = 'text';
  input.dir = 'auto';
  input.spellcheck = false;
  input.placeholder = t('palette.placeholder');
  for (const [k, v] of Object.entries({ role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'paletteList', 'aria-label': t('palette.placeholder') })) input.setAttribute(k, v);
  const list = h('div');
  list.id = 'paletteList';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('palette.label'));
  const d = h('dialog', '', h('div', 'p-top', icon('search', 18), input), list);
  d.id = 'palette';
  d.setAttribute('aria-label', t('palette.label'));

  let shown: Command[] = [];
  let at = 0;
  const mark = (i: number): void => {
    at = i;
    [...list.children].forEach((e, k) => e.setAttribute('aria-selected', String(k === at)));
    if (shown.length > 0) input.setAttribute('aria-activedescendant', `cmd-${at}`);
    else input.removeAttribute('aria-activedescendant');
  };
  const run = (i: number): void => {
    const c = shown[i];
    if (!c) return;
    d.close();
    c.run();
  };
  const draw = (): void => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = index.filter((x) => words.every((w) => x.text.includes(w))).slice(0, words.length > 0 ? SHOWN : SHOWN_AT_REST).map((x) => x.command);
    list.replaceChildren(
      ...shown.map((c, i) => {
        const e = h('div', 'p-i', icon(c.icon, 18), h('span', '', h('bdi', '', c.name)), c.keys ? h('kbd', '', c.keys) : null);
        e.id = `cmd-${i}`;
        e.setAttribute('role', 'option');
        e.addEventListener('pointermove', () => {
          if (at !== i) mark(i);
        });
        e.addEventListener('click', () => run(i));
        return e;
      }),
    );
    if (shown.length === 0) list.append(h('p', 'p-i sub', t('palette.empty')));
    list.scrollTop = 0;
    mark(0);
  };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length === 0) return;
      mark((at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
      list.children[at].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(at);
    }
  });
  d.addEventListener('click', (e) => {
    if (e.target === d) d.close();
  });
  d.addEventListener('close', () => window.setTimeout(() => d.remove(), 260));
  document.body.append(d);
  draw();
  d.showModal();
  input.focus();
}
