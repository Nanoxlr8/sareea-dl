/** The mini window: what is downloading, how fast, how long, and one button to pause or resume. */
import type { AppStatus, Countdown } from '../app/api.ts';
import type { Language } from '../app/settings.ts';
import { api } from './api.ts';
import { byId, label, setAttr, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { IconName } from './icons.ts';
import { rateText, setLanguage, spanText, t, tn } from './i18n.ts';

const fill = byId('miniBar').firstElementChild as HTMLElement;
let status: AppStatus;
let countdown: { action: Countdown['action']; end: number } | null = null;

function setButton(id: string, ic: IconName, text: string): void {
  const b = byId(id);
  if (b.dataset.v === ic + text) return;
  b.dataset.v = ic + text;
  b.replaceChildren(icon(ic, 17));
  label(b, text);
}

function render(): void {
  const busy = status.active + status.waiting > 0;
  const part = status.total > 0 ? Math.min(1, status.downloaded / status.total) : 0;
  const left = countdown ? Math.max(0, Math.ceil((countdown.end - Date.now()) / 1000)) : 0;
  setText(byId('miniName'), countdown ? t(`countdown.${countdown.action}`) : busy ? (status.single?.name ?? tn('files', status.active + status.waiting)) : t('mini.idle'));
  byId('miniName').title = status.single?.name ?? '';
  setText(byId('miniPct'), busy && status.total > 0 ? `${Math.floor(part * 100)}%` : '');
  byId('miniBar').classList.toggle('idle', status.active === 0);
  setAttr(byId('miniBar'), 'aria-valuenow', String(Math.floor(part * 100)));
  fill.style.transform = `scaleX(${busy ? part.toFixed(4) : 0})`;
  setText(byId('miniSpeed'), status.active > 0 ? rateText(status.speed) : '');
  setText(byId('miniLeft'), countdown ? tn('secondsToGo', left) : status.active > 0 ? (status.eta === null ? '' : t('fact.left', { t: spanText(status.eta) })) : status.waiting > 0 ? t('speed.waiting') : status.paused > 0 ? `${t('group.paused')}: ${status.paused}` : '');
  const pausing = busy || status.queued > 0;
  byId('miniToggle').hidden = !countdown && !pausing && status.paused === 0;
  if (countdown) setButton('miniToggle', 'close', t('countdown.stop'));
  else setButton('miniToggle', pausing ? 'pause' : 'play', t(pausing ? 'list.pauseAll' : 'list.resumeAll'));
  setButton('miniOpen', 'open', t('mini.open'));
  setButton('miniClose', 'close', t('action.close'));
}

function applyLanguage(language: Language): void {
  setLanguage(language);
  setAttr(byId('miniBar'), 'aria-label', t('mini.label'));
}

async function start(): Promise<void> {
  const s = await api.getState();
  status = s.status;
  applyLanguage(s.settings.language);
  render();
  api.onStatus((next) => {
    status = next;
    render();
  });
  api.onSettings((next) => {
    applyLanguage(next.language);
    render();
  });
  api.onCountdown((c) => {
    countdown = c && { action: c.action, end: Date.now() + c.seconds * 1000 };
    render();
  });
  window.setInterval(() => {
    if (countdown) render();
  }, 500);
  byId('miniToggle').addEventListener('click', () => {
    if (countdown) void api.cancelCountdown();
    else void (status.active + status.waiting + status.queued > 0 ? api.stopQueue() : api.startQueue());
  });
  byId('miniOpen').addEventListener('click', () => void api.showMain());
  byId('miniClose').addEventListener('click', () => void api.showMini(false));
  await api.ready();
  document.body.dataset.ready = '1';
}

void start();
