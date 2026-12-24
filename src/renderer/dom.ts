/** Small DOM helpers. Text goes in with textContent and attributes with setAttribute; nothing here parses HTML. */
import { icon } from './icons.ts';
import type { IconName } from './icons.ts';

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing element #${id}`);
  return e as T;
};

export type Child = Node | string | null | false | undefined;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}

/** Write text only when it changed, so an update that changes nothing costs no layout. */
export function setText(e: HTMLElement, s: string): void {
  if (e.textContent !== s) e.textContent = s;
}

export function setAttr(e: HTMLElement, name: string, value: string | null): void {
  if (value === null) {
    if (e.hasAttribute(name)) e.removeAttribute(name);
  } else if (e.getAttribute(name) !== value) e.setAttribute(name, value);
}

/** Name for assistive technology, and the same text as the tooltip. */
export function label(e: HTMLElement, text: string, key = ''): void {
  setAttr(e, 'aria-label', text);
  setAttr(e, 'title', key ? `${text} (${key})` : text);
}

export function button(cls: string, ic: IconName | null, text: string, onClick?: (e: MouseEvent) => void): HTMLButtonElement {
  const b = h('button', cls, ic ? icon(ic, 16) : null, text ? h('span', 'l', text) : null);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export function iconButton(ic: IconName, text: string, onClick?: (e: MouseEvent) => void, size = 18): HTMLButtonElement {
  const b = h('button', 'ib', icon(ic, size));
  b.type = 'button';
  label(b, text);
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/**
 * A file name in two boxes, [stem][.ext], always in that order as Explorer shows it. The stem follows its own
 * direction and takes the ellipsis; the extension is never cut, so "invoice.pdf.exe" cannot hide what it is.
 */
export function setName(el: HTMLElement, name: string): void {
  if (el.dataset.name === name) return;
  el.dataset.name = name;
  el.title = name;
  const dot = name.lastIndexOf('.');
  const cut = dot > 0 && name.length - dot <= 9 ? dot : name.length;
  const stem = h('span', 'stem', name.slice(0, cut));
  stem.dir = 'auto';
  el.dir = 'ltr';
  el.replaceChildren(stem, h('span', 'ext', name.slice(cut)));
}

/** Text that always reads left to right (paths, links) but sits on the reading side of the page. */
export function ltr(cls: string, text: string): HTMLElement {
  const e = h('span', `ltr ${cls}`.trim(), h('bdi', '', text));
  e.title = text;
  return e;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** The best guess at a file name before the site has been asked. */
export function nameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).at(-1);
    return last ? decodeURIComponent(last) : u.host;
  } catch {
    return url;
  }
}
