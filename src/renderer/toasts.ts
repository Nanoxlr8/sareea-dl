/** Short messages at the bottom of the list, with one action at most. */
import type { RefusalCode, Result, ToastKind } from '../app/api.ts';
import { byId, h, iconButton } from './dom.ts';
import { icon } from './icons.ts';
import type { IconName } from './icons.ts';
import { t } from './i18n.ts';

const MAX = 3;
const LIFE_MS = 4500;
const LOOK: Record<ToastKind, IconName> = { info: 'alert', error: 'failed', success: 'done' };

export interface ToastOptions {
  kind?: ToastKind;
  action?: { label: string; run: () => void };
  /** How long it stays; an Undo stays as long as undoing is possible. */
  ms?: number;
}

export function toast(text: string, o: ToastOptions = {}): () => void {
  const root = byId('toasts');
  const kind = o.kind ?? 'info';
  let timer = 0;
  let left = o.ms ?? LIFE_MS;
  let since = 0;
  const message = h('span', 't', text);
  message.title = text;
  const el = h('div', `bar toast ${kind}`, icon(LOOK[kind], 18), message);
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  const close = (): void => {
    clearTimeout(timer);
    el.classList.add('leaving');
    window.setTimeout(() => el.remove(), 200);
  };
  if (o.action) {
    const { label, run } = o.action;
    const b = h('button', 'btn ghost small', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      close();
      run();
    });
    el.append(b);
  }
  el.append(iconButton('close', t('action.close'), close, 16));
  // reading or aiming for the button stops the clock
  const start = (): void => {
    since = Date.now();
    timer = window.setTimeout(close, left);
  };
  el.addEventListener('pointerenter', () => {
    clearTimeout(timer);
    left = Math.max(1200, left - (Date.now() - since));
  });
  el.addEventListener('pointerleave', start);
  while (root.childElementCount >= MAX) root.firstElementChild?.remove();
  root.append(el);
  start();
  return close;
}

const REFUSALS = ['duplicate', 'mismatch', 'folderNotAllowed', 'fileMissing', 'notPossible', 'undoExpired', 'notPackaged', 'integration', 'invalid', 'internal'] as const;
type OwnRefusal = (typeof REFUSALS)[number];
const isOwn = (code: RefusalCode): code is OwnRefusal => (REFUSALS as readonly string[]).includes(code);

/** A refusal as a sentence. */
export function refusalText(code: RefusalCode): string {
  if (code === 'cancelled') return t('state.cancelled');
  return isOwn(code) ? t(`refusal.${code}`) : t(`error.${code}`);
}

/** Wait for a request; when it was refused, say why. Returns the result only when it worked. */
export async function attempt<T extends object>(request: Promise<Result<T>>): Promise<({ ok: true } & T) | null> {
  const r = await request;
  if (r.ok) return r;
  if (r.error !== 'cancelled') toast(refusalText(r.error), { kind: 'error' });
  return null;
}
