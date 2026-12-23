/** Settings model and validation. Pure. */
import path from 'node:path';

export type Theme = 'light' | 'dark' | 'system';
export type Language = 'en' | 'ar';
export type SortBy = 'added' | 'name' | 'size';
export type ProxyMode = 'system' | 'none' | 'manual';

/** A daily time window. `stop` before `start` runs past midnight; equal times mean the whole day. Local time. */
export interface TimeWindow {
  enabled: boolean;
  /** "HH:MM" */
  start: string;
  stop: string;
  /** Days the window starts on, 0 = Sunday .. 6 = Saturday. */
  days: number[];
}
export interface QuietHours extends TimeWindow {
  /** Global limit inside the window, KiB/s. */
  limitKiBps: number;
}

export interface Settings {
  /** Absolute folder. Downloads go here (plus a category subfolder when categorySubfolders is on). */
  defaultDir: string;
  categorySubfolders: boolean;
  /** Downloads running at once, 1..10. */
  maxConcurrent: number;
  /** Default connections per download, 1..16. */
  defaultConnections: number;
  /** Global speed limit in KiB/s, 0 = unlimited. */
  speedLimitKiBps: number;
  startWithWindows: boolean;
  theme: Theme;
  language: Language;
  /** Closing the window hides it to the tray instead of quitting. */
  closeToTray: boolean;
  /** Offer to download http(s) links to downloadable files when they are copied. */
  clipboardWatch: boolean;
  /** Downloads sent by the browser extension start without showing the Add dialog. */
  browserAutoStart: boolean;
  notifyOnComplete: boolean;
  notifyOnError: boolean;
  /** Continue unfinished downloads when the app starts. */
  resumeOnStart: boolean;
  /** Keep the PC from sleeping while something downloads. */
  keepAwake: boolean;
  /** List density. */
  compact: boolean;
  sortBy: SortBy;
  detailsOpen: boolean;
  sidebarCollapsed: boolean;
  /** The queue only runs inside this window. A download started by hand always runs. */
  schedule: TimeWindow;
  quiet: QuietHours;
  proxyMode: ProxyMode;
  /** "host:port", used when proxyMode is 'manual'. Never holds a user name or password. */
  proxyUrl: string;
  proxyUser: string;
}

export const LIMITS = {
  maxConcurrent: { min: 1, max: 10 },
  connections: { min: 1, max: 16 },
  speedLimitKiBps: { min: 0, max: 10_000_000 },
  pathLength: 1024,
  proxyUrl: 260,
  proxyUser: 128,
} as const;

export function defaultSettings(userProfile: string): Settings {
  return {
    defaultDir: path.win32.join(userProfile, 'Downloads', 'Sareea'),
    categorySubfolders: true,
    maxConcurrent: 3,
    defaultConnections: 8,
    speedLimitKiBps: 0,
    startWithWindows: false,
    theme: 'system',
    language: 'en',
    closeToTray: true,
    clipboardWatch: false,
    browserAutoStart: false,
    notifyOnComplete: true,
    notifyOnError: true,
    resumeOnStart: false,
    keepAwake: true,
    compact: false,
    sortBy: 'added',
    detailsOpen: false,
    sidebarCollapsed: false,
    schedule: { enabled: false, start: '01:00', stop: '07:00', days: [0, 1, 2, 3, 4, 5, 6] },
    quiet: { enabled: false, start: '08:00', stop: '18:00', days: [0, 1, 2, 3, 4], limitKiBps: 1024 },
    proxyMode: 'system',
    proxyUrl: '',
    proxyUser: '',
  };
}

const KEYS: (keyof Settings)[] = [
  'defaultDir', 'categorySubfolders', 'maxConcurrent', 'defaultConnections', 'speedLimitKiBps', 'startWithWindows',
  'theme', 'language', 'closeToTray', 'clipboardWatch', 'browserAutoStart', 'notifyOnComplete', 'notifyOnError', 'resumeOnStart',
  'keepAwake', 'compact', 'sortBy', 'detailsOpen', 'sidebarCollapsed', 'schedule', 'quiet', 'proxyMode', 'proxyUrl', 'proxyUser',
];

export function isAbsoluteWindowsPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0 || p.length > LIMITS.pathLength) return false;
  if (p.includes('\0')) return false;
  if (p.startsWith('\\\\.\\') || p.startsWith('\\\\?\\')) return false; // device and extended paths
  if (/[<>:"|?*]/.test(p.slice(2))) return false; // also blocks alternate data streams (C:\x:stream)
  if (p.split(/[\\/]/).some((part) => part === '..')) return false;
  return path.win32.isAbsolute(p) && /^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(p);
}

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isWindow(v: unknown, extra: string[] = []): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const w = v as Record<string, unknown>;
  const keys = ['enabled', 'start', 'stop', 'days', ...extra];
  if (Object.keys(w).length !== keys.length || !keys.every((k) => k in w)) return false;
  return (
    typeof w.enabled === 'boolean' && typeof w.start === 'string' && TIME_RE.test(w.start) && typeof w.stop === 'string' && TIME_RE.test(w.stop) &&
    Array.isArray(w.days) && w.days.length <= 7 && w.days.every((d) => isInt(d, 0, 6)) && new Set(w.days).size === w.days.length
  );
}

/** "host:port", with an optional http:// in front. No credentials, no path. */
export function isProxyAddress(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > LIMITS.proxyUrl) return false;
  const m = /^(?:http:\/\/)?((?:[A-Za-z0-9_.-]+|\[[0-9A-Fa-f:.]+\])):(\d{1,5})\/?$/.exec(v);
  return m !== null && Number(m[2]) >= 1 && Number(m[2]) <= 65535;
}

function checkField(key: keyof Settings, v: unknown): string | null {
  switch (key) {
    case 'defaultDir':
      return isAbsoluteWindowsPath(v) ? null : 'defaultDir must be an absolute Windows folder path';
    case 'categorySubfolders':
    case 'startWithWindows':
    case 'closeToTray':
    case 'clipboardWatch':
    case 'browserAutoStart':
    case 'notifyOnComplete':
    case 'notifyOnError':
    case 'resumeOnStart':
    case 'keepAwake':
    case 'compact':
    case 'detailsOpen':
    case 'sidebarCollapsed':
      return typeof v === 'boolean' ? null : `${key} must be true or false`;
    case 'maxConcurrent':
      return isInt(v, LIMITS.maxConcurrent.min, LIMITS.maxConcurrent.max) ? null : `maxConcurrent must be an integer ${LIMITS.maxConcurrent.min}-${LIMITS.maxConcurrent.max}`;
    case 'defaultConnections':
      return isInt(v, LIMITS.connections.min, LIMITS.connections.max) ? null : `defaultConnections must be an integer ${LIMITS.connections.min}-${LIMITS.connections.max}`;
    case 'speedLimitKiBps':
      return isInt(v, LIMITS.speedLimitKiBps.min, LIMITS.speedLimitKiBps.max) ? null : 'speedLimitKiBps must be a non-negative integer';
    case 'theme':
      return v === 'light' || v === 'dark' || v === 'system' ? null : 'theme must be light, dark or system';
    case 'language':
      return v === 'en' || v === 'ar' ? null : 'language must be en or ar';
    case 'sortBy':
      return v === 'added' || v === 'name' || v === 'size' ? null : 'sortBy must be added, name or size';
    case 'schedule':
      return isWindow(v) ? null : 'schedule must be { enabled, start, stop, days }';
    case 'quiet':
      return isWindow(v, ['limitKiBps']) && isInt(v.limitKiBps, 1, LIMITS.speedLimitKiBps.max) ? null : 'quiet must be { enabled, start, stop, days, limitKiBps }';
    case 'proxyMode':
      return v === 'system' || v === 'none' || v === 'manual' ? null : 'proxyMode must be system, none or manual';
    case 'proxyUrl':
      return v === '' || isProxyAddress(v) ? null : 'proxyUrl must be host:port';
    case 'proxyUser':
      return typeof v === 'string' && v.length <= LIMITS.proxyUser && !/[\u0000-\u001f\u007f:]/.test(v) ? null : 'proxyUser is not valid';
  }
}

export type PatchResult = { ok: true; value: Partial<Settings> } | { ok: false; error: string };

/** Strict validation of a settings change coming from the UI. Unknown keys and bad values are rejected. */
export function validateSettingsPatch(raw: unknown): PatchResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'settings must be an object' };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!(KEYS as string[]).includes(k)) return { ok: false, error: `unknown setting ${k}` };
    const err = checkField(k as keyof Settings, v);
    if (err) return { ok: false, error: err };
    out[k] = v;
  }
  return { ok: true, value: out as Partial<Settings> };
}

/** Lenient load of a settings file: every invalid or missing field falls back to its default. */
export function sanitizeLoadedSettings(raw: unknown, defaults: Settings): Settings {
  const out: Settings = { ...defaults };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  const rec = raw as Record<string, unknown>;
  for (const key of KEYS) {
    if (key in rec && checkField(key, rec[key]) === null) (out as unknown as Record<string, unknown>)[key] = rec[key];
  }
  return out;
}
