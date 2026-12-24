/**
 * A stand-in for the main process, so the page runs in a plain browser: index.html?mock. TEST FLAVOUR ONLY: api.ts reaches it
 * through __SAREEA_TEST_HOOKS__, and the release bundle does not contain it (test/ui-bundle.test.ts).
 *
 * Options in the address: lang=ar, theme=dark, compact, empty, details, integration, rows=5000, active=10, still (nothing moves),
 * hold (speeds move, amounts stay: for pictures).
 * window.sareeaMock lets a test look at the calls the page made and push events into it.
 */
import type { AddManyResult, AddPrefill, AppStatus, Countdown, DetailView, ErrorCode, ItemsBatch, RefusalCode, SareeaApi, ToastMessage, ViewItem } from '../app/api.ts';
import { categoryOf, subfolderFor } from '../app/categories.ts';
import type { Settings } from '../app/settings.ts';
import { nameFromUrl } from './dom.ts';
import { forgetColors } from './graph.ts';

export interface MockHandle {
  calls: { method: string; arg: unknown }[];
  items: Map<string, ViewItem>;
  push(batch: ItemsBatch): void;
  prefill(p: Partial<AddPrefill> & { url: string }): void;
  toast(m: ToastMessage): void;
  countdown(c: Countdown | null): void;
  set(patch: Partial<Settings>): Promise<unknown>;
  status(patch: Partial<AppStatus>): void;
}

declare global {
  interface Window {
    sareeaMock?: MockHandle;
  }
}

const MB = 1024 * 1024;
const GB = 1024 * MB;
const DIR = 'C:\\Users\\Nora\\Downloads\\Sareea';
const HOUR = 3_600_000;

type Seed = [name: string, size: number, host: string, hoursAgo: number, patch?: Partial<ViewItem>];
const failed = (errorCode: ErrorCode, error: string, share: number): Partial<ViewItem> => ({ status: 'error', errorCode, error, downloaded: share });

/**
 * Names are ordinary and invented; hosts are reserved example domains. A function, like everything here: a table that runs code
 * when the file loads would stay in the release bundle.
 */
const seeds = (): Seed[] => [
  ['Blender-4.6-windows-x64.msi', 412 * MB, 'mirror.blender.example', 0.02, { status: 'downloading', downloaded: 0.62, speed: 9.4 * MB }],
  ['course-week-07-1080p.mp4', 1.84 * GB, 'media.academy.example', 0.05, { status: 'downloading', downloaded: 0.31, speed: 14.2 * MB }],
  ['linux-6.18.tar.xz', 148 * MB, 'cdn.kernel.example', 0.08, { status: 'downloading', downloaded: 0.86, speed: 2.7 * MB }],
  ['قائمة الأسعار 2026.xlsx', 18 * MB, 'files.souq.example', 0.1, { status: 'waiting', downloaded: 0.44, errorCode: 'network', error: 'connect ETIMEDOUT 203.0.113.7:443' }],
  ['course-week-08-1080p.mp4', 1.71 * GB, 'media.academy.example', 0.12, { status: 'queued', downloaded: 0 }],
  ['course-week-09-1080p.mp4', 1.92 * GB, 'media.academy.example', 0.13, { status: 'queued', downloaded: 0 }],
  ['fonts-collection.zip', 96 * MB, 'type.example', 0.4, { status: 'paused', held: true, downloaded: 0 }],
  ['ubuntu-26.04-desktop-amd64.iso', 5.9 * GB, 'releases.ubuntu.example', 1.2],
  ['Annual_Report_2026_final_v3.pdf', 24 * MB, 'invest.example.com', 2.1],
  ['محاضرة المحاسبة المالية - الجزء الأول.mp4', 736 * MB, 'media.academy.example', 3.4],
  ['studio-session-master.flac', 212 * MB, 'music.example.org', 4.2, failed('expired', 'HTTP 403 Forbidden', 0.35)],
  ['photos-istanbul.zip', 2.3 * GB, 'share.example.net', 4.8, { status: 'paused', downloaded: 0.58 }],
  ['node-v24.24.0-x64.msi', 31 * MB, 'nodejs.example', 5.5],
  ['فاتورة ديسمبر 2026.pdf', 1.2 * MB, 'billing.example.com', 6],
  ['SoundHelix-Song-1.mp3', 8.5 * MB, 'music.example.org', 26],
  ['invoice.pdf.exe', 3.1 * MB, 'unknown-files.example', 27],
  ['dataset-traffic-2025.parquet', 640 * MB, 'data.example.org', 28, failed('diskFull', 'ENOSPC: no space left on device, write', 0.71)],
  ['trailer-4k.mkv', 890 * MB, 'cinema.example', 30],
  ['obs-studio-32.0-windows.exe', 156 * MB, 'obsproject.example', 74],
  ['holiday-video-part-3.mov', 1.1 * GB, 'share.example.net', 76],
  ['backup-website.tar.gz', 480 * MB, 'hosting.example.com', 98, failed('auth', 'HTTP 401 Unauthorized', 0)],
  ['README', 4096, 'git.example.org', 120],
  ['design-system-v4.fig', 88 * MB, 'share.example.net', 260],
  ['wedding-album.jpg', 6.4 * MB, 'share.example.net', 300],
  ['arabic-fonts-pack.7z', 54 * MB, 'type.example', 420],
  ['old-archive.rar', 1.4 * GB, 'files.souq.example', 900],
  ['podcast-episode-112.mp3', 64 * MB, 'music.example.org', 1100],
];

function makeItem(i: number, seed: Seed): ViewItem {
  const [name, size, host, hoursAgo, patch = {}] = seed;
  const status = patch.status ?? 'done';
  const bytes = Math.round(size);
  const share = patch.downloaded ?? 1;
  const category = categoryOf(name);
  const dir = `${DIR}\\${subfolderFor(category)}`;
  const created = new Date(Date.now() - hoursAgo * HOUR).toISOString();
  return {
    id: `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`,
    url: `https://${host}/files/${encodeURIComponent(name)}`,
    name,
    dir,
    path: status === 'done' ? `${dir}\\${name}` : null,
    held: false,
    size: bytes,
    speed: 0,
    eta: null,
    createdAt: created,
    finishedAt: status === 'done' ? created : null,
    errorCode: null,
    error: null,
    retryAt: status === 'waiting' ? new Date(Date.now() + 14_000).toISOString() : null,
    resumable: true,
    connections: 8,
    hadHeaders: false,
    category,
    sha256: null,
    expectedSha256: null,
    hashing: null,
    speedLimitKiBps: 0,
    priority: 'normal',
    order: i,
    startAt: null,
    ...patch,
    status,
    downloaded: Math.round(share * bytes),
  };
}

/** Any number of rows for the speed measurement: the shape and rate main really sends. */
function manyItems(rows: number, active: number): ViewItem[] {
  const ext = ['zip', 'pdf', 'mp4', 'exe', 'mp3', 'bin'];
  return Array.from({ length: rows }, (_, i) => {
    const patch: Partial<ViewItem> = i < active ? { status: 'downloading', downloaded: (i % 7) / 10, speed: 3 * MB } : i % 4 === 2 ? { status: 'paused', downloaded: 0.3 } : i % 4 === 3 ? failed('server', 'HTTP 503', 0.3) : {};
    return makeItem(i, [`holiday-video-part-${i}-1080p-x265.${ext[i % 6]}`, 900 * MB, 'downloads.example.com', i / 6, patch]);
  });
}

function mockSettings(q: URLSearchParams): Settings {
  return {
    defaultDir: DIR, categorySubfolders: true, maxConcurrent: 3, defaultConnections: 8, speedLimitKiBps: 0, startWithWindows: true,
    theme: (q.get('theme') as Settings['theme'] | null) ?? 'system', language: q.get('lang') === 'ar' ? 'ar' : 'en', closeToTray: true, clipboardWatch: false,
    browserAutoStart: false, notifyOnComplete: true, notifyOnError: true, resumeOnStart: false, keepAwake: true, compact: q.has('compact'),
    sortBy: 'added', detailsOpen: q.has('details'), sidebarCollapsed: false,
    schedule: { enabled: false, start: '01:00', stop: '07:00', days: [0, 1, 2, 3, 4, 5, 6] },
    quiet: { enabled: false, start: '08:00', stop: '18:00', days: [0, 1, 2, 3, 4], limitKiBps: 1024 },
    proxyMode: 'system', proxyUrl: '', proxyUser: '',
  };
}

const RUNNING = ['probing', 'downloading', 'waiting', 'verifying'];

export function createMockApi(): SareeaApi {
  const q = new URLSearchParams(location.search);
  const rows = Number(q.get('rows') ?? 0);
  const active = Number(q.get('active') ?? 10);
  const list = q.has('empty') ? [] : rows > 0 ? manyItems(rows, active) : seeds().map((s, i) => makeItem(i, s));
  const items = new Map(list.map((it) => [it.id, it]));
  let settings = mockSettings(q);
  let extra: Partial<AppStatus> = {};
  let watched: string | null = null;
  let nextId = 1_000_000;
  const speeds = new Map<string, number[]>();
  const trash = new Map<string, ViewItem[]>();
  const calls: MockHandle['calls'] = [];
  const hub = { items: new Set<(b: ItemsBatch) => void>(), status: new Set<(s: AppStatus) => void>(), settings: new Set<(s: Settings) => void>(), detail: new Set<(d: DetailView) => void>(), showAdd: new Set<(p: AddPrefill) => void>(), toast: new Set<(t: ToastMessage) => void>(), countdown: new Set<(c: Countdown | null) => void>(), navigate: new Set<(p: 'settings') => void>() };
  const emit = <T>(set: Set<(v: T) => void>, v: T): void => {
    for (const cb of set) cb(v);
  };
  const on = <T>(set: Set<(v: T) => void>) => (cb: (v: T) => void): (() => void) => {
    set.add(cb);
    return () => set.delete(cb);
  };
  const fail = (error: RefusalCode) => ({ ok: false as const, error });

  function status(): AppStatus {
    const all = [...items.values()];
    const running = all.filter((it) => it.status === 'downloading' || it.status === 'probing' || it.status === 'verifying');
    const sum = (f: (it: ViewItem) => number): number => running.reduce((n, it) => n + f(it), 0);
    const speed = sum((it) => it.speed);
    const total = sum((it) => it.size ?? 0);
    const downloaded = sum((it) => (it.size === null ? 0 : it.downloaded));
    return {
      active: running.length, waiting: all.filter((it) => it.status === 'waiting').length, queued: all.filter((it) => it.status === 'queued').length, paused: all.filter((it) => it.status === 'paused').length,
      speed, downloaded, total, eta: speed > 0 ? (total - downloaded) / speed : null,
      single: running.length === 1 ? { id: running[0].id, name: running[0].name } : null,
      limitKiBps: settings.speedLimitKiBps, quietHours: false, schedule: null, whenFinished: 'none', miniOpen: false, proxyPasswordSet: false, ...extra,
    };
  }

  function detail(): void {
    const it = watched ? items.get(watched) : undefined;
    if (!it) return;
    const size = it.size ?? 1;
    const n = it.connections;
    const running = it.status === 'downloading';
    const segments = Array.from({ length: n }, (_, i) => {
      const start = Math.floor((size * i) / n);
      const end = Math.floor((size * (i + 1)) / n) - 1;
      const share = Math.min(1, (it.downloaded / size) * (0.8 + ((i * 37) % 10) / 24));
      return { start, end, pos: Math.floor(start + (end - start + 1) * (it.status === 'done' ? 1 : share)), active: running && share < 1 };
    });
    emit(hub.detail, { id: it.id, segments, warnings: [], speedHistory: running ? (speeds.get(it.id) ?? []) : [] });
  }

  const upsert = (changed: ViewItem[], removed: string[] = []): void => {
    for (const it of changed) items.set(it.id, it);
    for (const id of removed) items.delete(id);
    emit(hub.items, { upserts: changed, removed });
    emit(hub.status, status());
    detail();
  };
  const each = (ids: string[], f: (it: ViewItem) => Partial<ViewItem> | null): void =>
    upsert(ids.flatMap((id) => {
      const it = items.get(id);
      const patch = it && f(it);
      return it && patch ? [{ ...it, ...patch }] : [];
    }));

  function add(url: string, fileName: string | null, start: boolean, patch: Partial<ViewItem> = {}): AddManyResult {
    if ([...items.values()].some((it) => it.url === url && it.status !== 'done')) return { url, ok: false, error: 'duplicate' };
    const id = nextId++;
    const it = makeItem(id, [fileName ?? nameFromUrl(url), (40 + (id % 9) * 70) * MB, new URL(url).host, 0, start ? { status: 'downloading', downloaded: 0, speed: 5 * MB } : { status: 'paused', held: true, downloaded: 0 }]);
    upsert([{ ...it, url, ...patch }]);
    return { url, ok: true, id: it.id };
  }

  const wave = (i: number, at: number): number => 1 + 0.18 * Math.sin(at / 3 + i) + 0.1 * Math.sin(at / 1.3 + i * 2);
  for (const it of list) if (it.status === 'downloading') speeds.set(it.id, Array.from({ length: 90 }, (_, k) => it.speed * wave(it.order, k) * Math.min(1, 0.3 + k / 14)));
  let beat = 90;
  const hold = q.has('hold');
  if (!q.has('still')) {
    window.setInterval(() => {
      beat += 0.2;
      const moving = [...items.values()].filter((it) => it.status === 'downloading');
      if (moving.length === 0) return;
      upsert(moving.map((it, i) => {
        const base = speeds.get(it.id)?.[60] ?? 4 * MB;
        const speed = base * wave(i, beat);
        const size = it.size ?? 1;
        const next = hold ? it.downloaded : rows > 0 ? (it.downloaded + 9e6) % size : Math.min(size, it.downloaded + speed / 5);
        if (next >= size) return { ...it, status: 'done' as const, downloaded: size, speed: 0, eta: null, path: `${it.dir}\\${it.name}`, finishedAt: new Date().toISOString() };
        const history = speeds.get(it.id) ?? [];
        history.push(speed);
        if (history.length > 120) history.shift();
        speeds.set(it.id, history);
        return { ...it, downloaded: next, speed, eta: (size - next) / speed };
      }));
    }, 200);
  }

  const integration = { supported: true, chrome: 'installed' as const, edge: 'missing' as const, extensionId: 'mock', extensionDir: 'C:\\Program Files\\Sareea DL\\resources\\extension' };
  const ok = async () => ({ ok: true as const });
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  const api: SareeaApi = {
    getState: async () => ({ items: [...items.values()], settings, status: status(), version: '0.2.0', packaged: true }),
    ready: ok,
    probe: async ({ url }) => {
      await wait(180);
      const name = nameFromUrl(url);
      if (/nope/.test(url)) return fail('notFound');
      return { ok: true, info: { fileName: name, size: /unknown/.test(url) ? null : Math.round((30 + (name.length * 47) % 900) * MB), resumable: !/noresume/.test(url), mime: null } };
    },
    add: async (r) => {
      const x = add(r.url, r.fileName, r.start);
      return x.ok ? { ok: true, id: x.id } : fail(x.error);
    },
    addMany: async (r) => ({ ok: true, results: r.items.map((i) => add(i.url, i.fileName, r.start, { connections: r.connections, speedLimitKiBps: r.speedLimitKiBps, expectedSha256: r.expectedSha256, startAt: r.startAt })) }),
    pause: async (ids) => {
      each(ids, (it) => (RUNNING.includes(it.status) || it.status === 'queued' ? { status: 'paused', speed: 0, eta: null, errorCode: null, retryAt: null } : null));
      return { ok: true };
    },
    resume: async (ids) => {
      each(ids, (it) => (it.status === 'done' ? null : { status: 'downloading', held: false, speed: 5 * MB, errorCode: null, error: null }));
      return { ok: true };
    },
    remove: async ({ ids }) => {
      const undo = `undo-${nextId++}`;
      trash.set(undo, ids.flatMap((id) => items.get(id) ?? []));
      upsert([], ids);
      return { ok: true, undo };
    },
    undoRemove: async (token) => {
      const back = trash.get(token);
      if (!back) return fail('undoExpired');
      trash.delete(token);
      upsert(back);
      return { ok: true };
    },
    redownload: async (ids) => {
      each(ids, () => ({ status: 'downloading', downloaded: 0, speed: 5 * MB, errorCode: null, error: null, path: null, finishedAt: null, sha256: null }));
      return { ok: true };
    },
    renewLink: async ({ id, url }) => {
      await wait(200);
      if (/other/.test(url)) return fail('mismatch');
      each([id], () => ({ url, status: 'downloading', speed: 5 * MB, errorCode: null, error: null }));
      return { ok: true };
    },
    reorder: async ({ ids, before }) => {
      const line = [...items.values()].filter((it) => it.status === 'queued' || it.held).sort((a, b) => a.order - b.order).map((it) => it.id).filter((id) => !ids.includes(id));
      line.splice(before ? line.indexOf(before) : line.length, 0, ...ids);
      each(line, (it) => ({ order: line.indexOf(it.id) }));
      return { ok: true };
    },
    setItemOptions: async ({ id, ...patch }) => {
      each([id], () => patch);
      return { ok: true };
    },
    computeHash: async (id) => {
      for (const p of [0.2, 0.5, 0.8]) {
        each([id], () => ({ hashing: p }));
        await wait(150);
      }
      each([id], () => ({ hashing: null, sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08' }));
      return { ok: true };
    },
    thumbnail: async () => ({ ok: true, dataUrl: null }),
    startDrag: ok,
    openFile: ok,
    openFolder: ok,
    copyLink: ok,
    startQueue: async () => {
      each([...items.keys()], (it) => (it.status === 'paused' ? { status: 'downloading', held: false, speed: 5 * MB } : null));
      return { ok: true };
    },
    stopQueue: async () => api.pause([...items.keys()]),
    setWhenFinished: async (whenFinished) => {
      extra = { ...extra, whenFinished };
      emit(hub.status, status());
      return { ok: true };
    },
    cancelCountdown: ok,
    setSettings: async (patch) => {
      settings = { ...settings, ...patch };
      if (patch.theme) {
        // the app changes the theme of the window, and the page hears it from the browser
        document.documentElement.style.colorScheme = patch.theme === 'system' ? '' : patch.theme;
        forgetColors();
      }
      emit(hub.settings, settings);
      emit(hub.status, status());
      return { ok: true, settings };
    },
    setProxyPassword: async (password) => {
      extra = { ...extra, proxyPasswordSet: password !== '' };
      emit(hub.status, status());
      return { ok: true };
    },
    pickFolder: async () => ({ ok: true, dir: 'D:\\Films' }),
    readClipboardUrl: async () => ({ ok: true, url: null, links: [] }),
    watch: async (id) => {
      watched = id;
      detail();
      return { ok: true };
    },
    showMini: async (miniOpen) => {
      extra = { ...extra, miniOpen };
      emit(hub.status, status());
      return { ok: true };
    },
    showMain: ok,
    getIntegration: async () => ({ ok: true, integration }),
    installIntegration: async () => ({ ok: true, integration: { ...integration, edge: 'installed' } }),
    removeIntegration: async () => ({ ok: true, integration: { ...integration, chrome: 'missing' } }),
    openExtensionFolder: ok,
    onItems: on(hub.items),
    onStatus: on(hub.status),
    onSettings: on(hub.settings),
    onDetail: on(hub.detail),
    onShowAdd: on(hub.showAdd),
    onToast: on(hub.toast),
    onCountdown: on(hub.countdown),
    onNavigate: on(hub.navigate),
  };

  document.documentElement.style.colorScheme = settings.theme === 'system' ? '' : settings.theme;
  window.sareeaMock = {
    calls,
    items,
    push: (b) => upsert(b.upserts, b.removed),
    prefill: (p) => emit(hub.showAdd, { fileName: null, size: null, mime: null, bridgeToken: null, hasCookie: false, source: 'bridge', ...p }),
    toast: (m) => emit(hub.toast, m),
    countdown: (c) => emit(hub.countdown, c),
    set: (patch) => api.setSettings(patch),
    status: (patch) => {
      extra = { ...extra, ...patch };
      emit(hub.status, status());
    },
  };
  return new Proxy(api, {
    get(target, method: keyof SareeaApi) {
      const f = target[method] as (arg?: unknown) => unknown;
      return (arg?: unknown) => {
        if (!method.startsWith('on')) calls.push({ method, arg });
        return f(arg);
      };
    },
  });
}
