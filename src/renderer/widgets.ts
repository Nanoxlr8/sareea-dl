/** Small controls used by the settings page, the Add dialog and the details panel. */
import { h, iconButton, label, setText } from './dom.ts';

export function toggle(checked: boolean, change: (on: boolean) => void): HTMLInputElement {
  const i = h('input', 'sw');
  i.type = 'checkbox';
  i.setAttribute('role', 'switch');
  i.checked = checked;
  i.addEventListener('change', () => change(i.checked));
  return i;
}

/** - 8 +. Takes the arrow keys as one control. */
export function stepper(o: { value: number; min: number; max: number; name: string; change: (v: number) => void }): HTMLElement {
  let value = o.value;
  const out = h('output', '', String(value));
  const less = iconButton('close', '', () => set(value - 1));
  const more = iconButton('add', '', () => set(value + 1));
  less.replaceChildren('\u2212');
  more.replaceChildren('+');
  label(less, `${o.name}: \u2212 1`);
  label(more, `${o.name}: + 1`);
  const show = (): void => {
    setText(out, String(value));
    less.disabled = value <= o.min;
    more.disabled = value >= o.max;
  };
  const set = (v: number): void => {
    const next = Math.max(o.min, Math.min(o.max, v));
    if (next === value) return;
    value = next;
    show();
    o.change(value);
  };
  const box = h('div', 'step', less, out, more);
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', o.name);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp') set(value + 1);
    else if (e.key === 'ArrowDown') set(value - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  show();
  return box;
}

/** One of a few choices, side by side. */
export function segments<T extends string>(value: T, choices: readonly (readonly [T, string])[], change: (v: T) => void): HTMLElement {
  const buttons: HTMLButtonElement[] = [];
  const choose = (i: number, focus: boolean): void => {
    buttons.forEach((b, k) => {
      b.setAttribute('aria-checked', String(k === i));
      b.tabIndex = k === i ? 0 : -1;
    });
    if (focus) buttons[i].focus();
    change(choices[i][0]);
  };
  const box = h('div', 'seg');
  box.setAttribute('role', 'radiogroup');
  choices.forEach(([v, text], i) => {
    const b = h('button', '', text);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(v === value));
    b.tabIndex = v === value ? 0 : -1;
    b.addEventListener('click', () => choose(i, false));
    buttons.push(b);
    box.append(b);
  });
  box.addEventListener('keydown', (e) => {
    const forward = document.documentElement.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const back = forward === 'ArrowRight' ? 'ArrowLeft' : 'ArrowRight';
    if (e.key !== forward && e.key !== back) return;
    e.preventDefault();
    const at = buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    choose((at + (e.key === forward ? 1 : -1) + buttons.length) % buttons.length, true);
  });
  return box;
}
