/** Dialogs: the shared frame, the Recycle Bin question, renewing a link, and the countdown before sleep or shut down. */
import type { Countdown, ViewItem } from '../app/api.ts';
import { normalizeLink } from '../app/links.ts';
import { api } from './api.ts';
import { button, h, setName, setText } from './dom.ts';
import type { Child } from './dom.ts';
import { icon } from './icons.ts';
import { progressText, t, tn } from './i18n.ts';
import { refusalText, toast } from './toasts.ts';

let titles = 0;

export interface Dialog {
  el: HTMLDialogElement;
  body: HTMLElement;
  close(): void;
}

/** A modal dialog with a title. It leaves the page after its closing animation. */
export function openDialog(id: string, title: string, o: { cls?: string; onClose?: () => void } = {}, ...kids: Child[]): Dialog {
  const head = h('h2', '', title);
  head.id = `dlg-title-${++titles}`;
  const body = h('div', 'dlg', head, ...kids);
  const el = h('dialog', o.cls ?? '', body);
  el.id = id;
  el.setAttribute('aria-labelledby', head.id);
  el.addEventListener('close', () => {
    o.onClose?.();
    window.setTimeout(() => el.remove(), 260);
  });
  // a press that starts and ends on the dimmed page closes it; a text selection that ends there does not
  let outside = false;
  el.addEventListener('pointerdown', (e) => {
    outside = e.target === el;
  });
  el.addEventListener('click', (e) => {
    if (e.target === el && outside) el.close();
  });
  document.body.append(el);
  el.showModal();
  return { el, body, close: () => el.close() };
}

/** Asks before finished files go to the Recycle Bin. Names the file, or says how many. */
export function askTrash(items: ViewItem[]): Promise<boolean> {
  return new Promise((resolve) => {
    let yes = false;
    const go = button('btn danger', 'trash', t('trash.go'), () => {
      yes = true;
      d.close();
    });
    const text = h('p', '', items.length === 1 ? t('trash.one', { name: `\u2068${items[0].name}\u2069` }) : tn('trashFiles', items.length));
    const d = openDialog(
      'trash',
      t('trash.title'),
      { cls: 'ask', onClose: () => resolve(yes) },
      text,
      h('div', 'foot', h('span', 'grow'), button('btn ghost', null, t('action.cancel'), () => d.close()), go),
    );
    go.focus();
  });
}

/** A fresh address for a file whose link stopped working. The partial data stays. */
export function openRenew(it: ViewItem, prefill?: { url: string; bridgeToken: string | null }): void {
  const tile = h('div', 'tile', icon(it.category, 20));
  tile.dataset.c = it.category;
  const name = h('div', 'nm');
  setName(name, it.name);
  const input = h('input', 'inp');
  input.type = 'url';
  input.dir = 'ltr';
  input.spellcheck = false;
  input.placeholder = 'https://';
  input.value = prefill?.url ?? '';
  const fail = h('p', 'fail');
  fail.setAttribute('role', 'alert');
  fail.hidden = true;
  const showFail = (text: string | null): void => {
    fail.hidden = text === null;
    setText(fail, text ?? '');
    input.setAttribute('aria-invalid', String(text !== null));
  };

  const go = button('btn primary', 'play', t('renew.go'), () => void submit());
  const submit = async (): Promise<void> => {
    const url = normalizeLink(input.value.trim());
    if (!url) return showFail(t('renew.invalid'));
    showFail(null);
    go.disabled = true;
    const r = await api.renewLink({ id: it.id, url, bridgeToken: prefill?.url === url ? prefill.bridgeToken : null });
    go.disabled = false;
    if (!r.ok) return showFail(r.error === 'mismatch' ? t('renew.mismatch') : refusalText(r.error));
    d.close();
    toast(t('toast.renewed'), { kind: 'success' });
  };
  input.addEventListener('input', () => showFail(null));
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    void submit();
  });

  const d = openDialog(
    'renew',
    t('add.titleRenew'),
    { cls: 'renew' },
    h('div', 'lk-list', h('div', 'lk one', tile, h('div', 'mid', name, h('span', 'sub n', progressText(it.downloaded, it.size))))),
    h('p', '', t('renew.text')),
    h('label', 'field', h('span', 'cap', t('renew.label')), input),
    fail,
    h('div', 'foot', h('span', 'grow'), button('btn ghost', null, t('action.cancel'), () => d.close()), go),
  );
  input.focus();
  if (prefill) return;
  // the fresh link is usually on the clipboard already
  void api.readClipboardUrl().then((r) => {
    if (r.ok && r.url && r.url !== it.url && input.value === '') {
      input.value = r.url;
      input.select();
    }
  });
}

const RING = 2 * Math.PI * 47;
const SVG = 'http://www.w3.org/2000/svg';
let countdown: { dialog: Dialog; timer: number } | null = null;

function ring(): { svg: SVGSVGElement; arc: SVGCircleElement } {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 108 108');
  svg.setAttribute('aria-hidden', 'true');
  const circle = (cls: string): SVGCircleElement => {
    const c = document.createElementNS(SVG, 'circle');
    const attrs = { class: cls, cx: '54', cy: '54', r: '47', fill: 'none', stroke: 'currentColor', 'stroke-width': '6', 'stroke-linecap': 'round' };
    for (const [k, v] of Object.entries(attrs)) c.setAttribute(k, v);
    svg.append(c);
    return c;
  };
  circle('bg');
  const arc = circle('arc');
  arc.setAttribute('stroke-dasharray', String(RING));
  return { svg, arc };
}

/** Shown for the last minute before the PC sleeps or shuts down. Every way out of it cancels. */
export function showCountdown(c: Countdown | null): void {
  if (countdown) {
    clearInterval(countdown.timer);
    const old = countdown.dialog;
    countdown = null;
    old.close();
  }
  if (!c) return;
  const end = Date.now() + c.seconds * 1000;
  const { svg, arc } = ring();
  const number = h('strong');
  const spoken = h('p', 'sub');
  const tick = (): void => {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    setText(number, String(left));
    setText(spoken, tn('secondsToGo', left));
    arc.setAttribute('stroke-dashoffset', String(RING * (1 - left / Math.max(1, c.seconds))));
  };
  const cancel = button('btn', null, t('countdown.stop'), () => dialog.close());
  const dialog = openDialog(
    'countdown',
    t(`countdown.${c.action}`),
    {
      cls: 'ask',
      onClose: () => {
        if (countdown?.dialog !== dialog) return; // main ended it
        clearInterval(countdown.timer);
        countdown = null;
        void api.cancelCountdown();
      },
    },
    h('p', '', t('countdown.text')),
    h('div', 'ring', svg, number),
    spoken,
    cancel,
  );
  dialog.body.classList.add('count');
  countdown = { dialog, timer: window.setInterval(tick, 250) };
  tick();
  cancel.focus();
}
