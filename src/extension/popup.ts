/**
 * Popup page. Shows the app status, the capture switch, the 5-minute pause, the per-site cookie
 * permissions (grant and revoke) and the capture rules. Everything that is text from the browser or a
 * site goes into the page with textContent. Permission requests are made straight from the click that
 * asks for them, because the browser only allows that with a user gesture.
 */
import { defaultCaptureSettings, isHttpUrl, PAUSE_MINUTES, parseExtensionList, pauseMinutesLeft, sanitizeSettings } from './capture.ts';
import type { CaptureSettings } from './capture.ts';
import { originFromPattern, originOf, originPattern } from './cookies.ts';
import { classifyReply, NATIVE_HOST_NAME } from './native.ts';
import type { NativeOutcome } from './native.ts';
import { languageOf, outcomeKey, TEXTS } from './text.ts';
import type { TextKey } from './text.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any;

const language = languageOf(chrome.i18n.getUILanguage());
const text = TEXTS[language];
const SETTINGS_KEY = 'settings';
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error('missing element ' + id);
  return e as T;
};

function renderTexts(): void {
  document.documentElement.lang = language;
  document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  for (const e of document.querySelectorAll<HTMLElement>('[data-text]')) e.textContent = text[e.dataset.text as TextKey];
  for (const e of document.querySelectorAll<HTMLElement>('[data-label]')) e.setAttribute('aria-label', text[e.dataset.label as TextKey]);
}

let settings: CaptureSettings = defaultCaptureSettings();

async function loadSettings(): Promise<void> {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  settings = sanitizeSettings(r?.[SETTINGS_KEY]);
}

async function saveSettings(patch: Partial<CaptureSettings>): Promise<void> {
  settings = { ...settings, ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

function sendNative(message: Record<string, unknown>): Promise<NativeOutcome> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, message, (reply: unknown) => {
        const err = chrome.runtime.lastError;
        resolve(classifyReply(reply, err ? String(err.message ?? 'error') : null));
      });
    } catch {
      resolve({ kind: 'failed' });
    }
  });
}

// ------------------------------------------------------------------ status

async function refreshStatus(): Promise<void> {
  const o = await sendNative({ type: 'ping' });
  $('statusText').textContent = text[outcomeKey(o)];
  $('dot').className = 'dot ' + (o.kind === 'ok' ? 'ok' : 'bad');
  $('openApp').hidden = o.kind === 'host-missing';
  if (o.kind === 'ok') {
    void chrome.action.setBadgeText({ text: '' });
    void chrome.action.setTitle({ title: 'Sareea DL' });
  }
}

$('openApp').addEventListener('click', () => {
  void sendNative({ type: 'open' }).then(() => setTimeout(() => void refreshStatus(), 1500));
});

// ------------------------------------------------------------ switch, pause

function renderSwitches(): void {
  $<HTMLInputElement>('enabled').checked = settings.enabled;
  const left = pauseMinutesLeft(settings, Date.now());
  const pause = $<HTMLButtonElement>('pause');
  pause.textContent = left > 0 ? text.resume : text.pause;
  $('pauseNote').textContent = left > 0 ? text.paused.replace('{n}', String(left)) : '';
  pause.disabled = !settings.enabled;
}

$('enabled').addEventListener('change', (e) => {
  void saveSettings({ enabled: (e.target as HTMLInputElement).checked }).then(renderSwitches);
});
$('pause').addEventListener('click', () => {
  const left = pauseMinutesLeft(settings, Date.now());
  void saveSettings({ pausedUntil: left > 0 ? 0 : Date.now() + PAUSE_MINUTES * 60_000 }).then(renderSwitches);
});

// ------------------------------------------------------- cookie permissions

function addListItem(list: HTMLElement, origin: string, label: string, onClick: () => void, primary = false): void {
  const li = document.createElement('li');
  const site = document.createElement('span');
  site.className = 'site';
  site.dir = 'ltr';
  site.textContent = origin;
  site.title = origin;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn' + (primary ? ' primary' : '');
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  li.append(site, btn);
  list.appendChild(li);
}

async function grantedOrigins(): Promise<string[]> {
  const all = await chrome.permissions.getAll();
  const out: string[] = [];
  for (const p of (all?.origins ?? []) as string[]) {
    const o = originFromPattern(p);
    if (o && !out.includes(o)) out.push(o);
  }
  return out;
}

function showSiteError(message: string | null): void {
  const e = $('siteError');
  e.hidden = message === null;
  e.textContent = message ?? '';
}

// Called straight from a click: permissions.request needs the user gesture.
function allow(origin: string): void {
  showSiteError(null);
  const pattern = originPattern(origin);
  if (!pattern) return showSiteError(text.badSite);
  chrome.permissions.request({ origins: [pattern] }).then(
    (granted: boolean) => {
      if (!granted) showSiteError(text.notGranted);
      else if (settings.declinedOrigins.includes(origin)) void saveSettings({ declinedOrigins: settings.declinedOrigins.filter((o) => o !== origin) });
      void renderSites();
    },
    () => showSiteError(text.notGranted),
  );
}

function revoke(origin: string): void {
  const pattern = originPattern(origin);
  if (!pattern) return;
  void chrome.permissions.remove({ origins: [pattern] }).then(() => renderSites());
}

async function renderSites(): Promise<void> {
  const granted = await grantedOrigins();
  const recentRaw = (await chrome.storage.session.get('recentSites').catch(() => ({})))?.recentSites;
  const recent = (Array.isArray(recentRaw) ? (recentRaw as unknown[]) : []).filter((o): o is string => typeof o === 'string' && originOf(o) === o && !granted.includes(o));

  const recentList = $('recent');
  recentList.replaceChildren();
  for (const o of recent) addListItem(recentList, o, text.allow, () => allow(o), true);

  const grantedList = $('granted');
  grantedList.replaceChildren();
  for (const o of granted) addListItem(grantedList, o, text.revoke, () => revoke(o));
  $('noGranted').hidden = granted.length > 0;
}

$('addSite').addEventListener('submit', (e) => {
  e.preventDefault();
  let address = $<HTMLInputElement>('siteInput').value.trim();
  if (address && !/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) address = 'https://' + address;
  const origin = isHttpUrl(address) ? originOf(address) : null;
  if (!origin) return showSiteError(text.badSite);
  $<HTMLInputElement>('siteInput').value = '';
  allow(origin);
});

// ------------------------------------------------------------------- rules

function renderRules(): void {
  $<HTMLTextAreaElement>('types').value = settings.extensions.join(', ');
  $<HTMLInputElement>('minSize').value = String(settings.minSizeMB);
  $<HTMLInputElement>('askMenu').checked = settings.askCookiesOnMenu;
}

$('types').addEventListener('change', (e) => {
  void saveSettings({ extensions: parseExtensionList((e.target as HTMLTextAreaElement).value) }).then(renderRules);
});
$('minSize').addEventListener('change', (e) => {
  const v = Number((e.target as HTMLInputElement).value);
  void saveSettings({ minSizeMB: Number.isFinite(v) && v >= 0 ? Math.min(v, 1_000_000) : defaultCaptureSettings().minSizeMB }).then(renderRules);
});
$('askMenu').addEventListener('change', (e) => {
  void saveSettings({ askCookiesOnMenu: (e.target as HTMLInputElement).checked });
});
$('resetRules').addEventListener('click', () => {
  const d = defaultCaptureSettings();
  void saveSettings({ extensions: d.extensions, minSizeMB: d.minSizeMB, askCookiesOnMenu: d.askCookiesOnMenu }).then(renderRules);
});

// -------------------------------------------------------------------- start

void (async () => {
  renderTexts();
  await loadSettings();
  renderSwitches();
  renderRules();
  await renderSites();
  document.body.dataset.ready = '1'; // lets automated tests know the buttons are wired
  void refreshStatus();
})();
