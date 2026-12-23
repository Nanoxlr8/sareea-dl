/**
 * Types shared by main, preload and renderer. Types only.
 * IPC channel names are deliberately NOT constants here: each one is written as a string literal in
 * src/main/preload.ts (ipcRenderer.invoke / on) and in src/main/main.ts (ipcMain.handle / webContents.send),
 * so that a reader or a static tool can pair every call with its handler. test/ipc-channels.test.ts checks the pairing.
 */
import type { ErrorCode, WarningCode } from '../errors.ts';
import type { Category } from './categories.ts';
import type { Settings } from './settings.ts';

export type { ErrorCode, WarningCode } from '../errors.ts';

/** 'waiting' = the network or the server is away; the download retries by itself (see retryAt) and is not an error. */
export type ItemStatus = 'queued' | 'idle' | 'probing' | 'downloading' | 'waiting' | 'verifying' | 'paused' | 'done' | 'error' | 'cancelled';

export type Priority = 'high' | 'normal' | 'low';

export interface ViewItem {
  id: string;
  url: string;
  name: string;
  dir: string;
  /** Final path, only once finished. */
  path: string | null;
  status: ItemStatus;
  /** Paused on purpose and waiting for "Start queue" (added with "Add to queue"). */
  held: boolean;
  size: number | null;
  downloaded: number;
  speed: number;
  eta: number | null;
  createdAt: string;
  finishedAt: string | null;
  /** Why it failed (status 'error') or what it is waiting for (status 'waiting'). The UI turns it into a sentence. */
  errorCode: ErrorCode | null;
  /** Raw technical text (English) for the details panel only. */
  error: string | null;
  /** Status 'waiting': when the next try starts (ISO), else null. */
  retryAt: string | null;
  /** null until the server has answered once. */
  resumable: boolean | null;
  connections: number;
  hadHeaders: boolean;
  category: Category;
  /** Computed hash (lower-case hex), if one was asked for. */
  sha256: string | null;
  expectedSha256: string | null;
  /** 0..1 while a hash is being computed on demand, else null. */
  hashing: number | null;
  /** Limit for this file alone in KiB/s, 0 = none. The global limit always applies as well. */
  speedLimitKiBps: number;
  priority: Priority;
  /** Position in the queue, lower starts first (within the same priority). */
  order: number;
  /** "Not before" (ISO), or null. Status is 'queued' until then. */
  startAt: string | null;
}

export interface SegmentView {
  start: number;
  end: number;
  pos: number;
  /** True while a connection is writing into this piece. */
  active: boolean;
}

/** Live details for the one download the detail panel is watching. */
export interface DetailView {
  id: string;
  /** At most 64 entries: neighbouring finished pieces are merged. Sorted, no gaps. */
  segments: SegmentView[];
  warnings: WarningCode[];
  /** Speed samples (bytes/s), oldest first, one about every 500 ms, at most 120. Kept per download while it runs. */
  speedHistory: number[];
}

/** Sent at most 5 times a second, and not at all while the window is hidden (one catch-up batch comes on show). */
export interface ItemsBatch {
  upserts: ViewItem[];
  removed: string[];
}

export type WhenFinished = 'none' | 'quit' | 'sleep' | 'shutdown';

/** Totals over the whole list. Pushed when something changes, to the main window and to the mini window. */
export interface AppStatus {
  /** Downloads connecting, downloading or verifying. */
  active: number;
  /** Downloads waiting for the network. */
  waiting: number;
  /** Downloads waiting for a free slot or for the schedule. */
  queued: number;
  /** Paused or held downloads. */
  paused: number;
  /** Combined speed in bytes/s. */
  speed: number;
  /** Totals over the running downloads whose size is known. */
  downloaded: number;
  total: number;
  /** Seconds until all running downloads are done, null = unknown. */
  eta: number | null;
  /** The running download when there is exactly one, else null. */
  single: { id: string; name: string } | null;
  /** Limit in force right now (KiB/s, 0 = none): the global limit, or the quiet-hours limit when that is lower. */
  limitKiBps: number;
  quietHours: boolean;
  /** With the schedule on: is the queue allowed to run now, and when does that change (ISO)? */
  schedule: { open: boolean; next: string | null } | null;
  whenFinished: WhenFinished;
  miniOpen: boolean;
  /** A proxy password is stored (encrypted by Windows). The value never comes back to the page. */
  proxyPasswordSet: boolean;
}

export interface InitialState {
  /** Empty for the mini window, which only needs `status` and `settings`. */
  items: ViewItem[];
  settings: Settings;
  status: AppStatus;
  version: string;
  packaged: boolean;
}

export interface ProbeInfo {
  fileName: string;
  size: number | null;
  resumable: boolean;
  mime: string | null;
}

export interface ProbeRequest {
  url: string;
  bridgeToken: string | null;
}

export interface AddRequest {
  url: string;
  fileName: string | null;
  /** null = the default folder (plus category subfolder if that setting is on). */
  dir: string | null;
  connections: number;
  /** true = start now, false = add to the queue (starts with "Start queue"). */
  start: boolean;
  bridgeToken: string | null;
}

export interface AddManyRequest {
  /** 1 to 500 links. Use extractLinks() from src/app/links.ts to get them out of any text (it also expands file[01-20].zip). */
  items: { url: string; fileName: string | null }[];
  dir: string | null;
  connections: number;
  start: boolean;
  /** KiB/s for each of these files, 0 = none. */
  speedLimitKiBps: number;
  /** Only with exactly one link. */
  expectedSha256: string | null;
  /** ISO date and time, or null. */
  startAt: string | null;
  /** Only with exactly one link. */
  bridgeToken: string | null;
}

/** Same order as the request. */
export type AddManyResult = { url: string; ok: true; id: string } | { url: string; ok: false; error: RefusalCode };

export interface RemoveRequest {
  ids: string[];
  /** Also move the finished file to the Recycle Bin. */
  deleteFile: boolean;
}

export interface RenewRequest {
  id: string;
  url: string;
  /** From an AddPrefill sent by the browser, so the new sign-in cookie is used too. */
  bridgeToken: string | null;
}

export interface ReorderRequest {
  ids: string[];
  /** Put ids in front of this one; null = at the end. */
  before: string | null;
}

/** Every field but id is optional; only what is given changes. A running download takes speedLimitKiBps at once, connections on its next start. */
export interface ItemOptionsRequest {
  id: string;
  speedLimitKiBps?: number;
  connections?: number;
  priority?: Priority;
  startAt?: string | null;
}

/** Add-dialog prefill pushed by main (browser extension, clipboard offer, tray). */
export interface AddPrefill {
  /** From the tray ("Add links from the clipboard") possibly several, one per line, or empty. */
  url: string;
  fileName: string | null;
  /** Known for links sent by the browser (already checked), else null. */
  size: number | null;
  mime: string | null;
  bridgeToken: string | null;
  /** True when the browser handed over a cookie for this download (value never leaves main). */
  hasCookie: boolean;
  source: 'bridge' | 'clipboard' | 'tray';
}

/** Refusals of a request. Codes, never sentences. */
export type RefusalCode =
  | ErrorCode
  /** This link is already in the list and not finished. */
  | 'duplicate'
  /** renewLink: the new link is another file (size or version differ). */
  | 'mismatch'
  /** The folder was not chosen with the folder dialog. */
  | 'folderNotAllowed'
  /** The finished file (or folder) is no longer on disk. */
  | 'fileMissing'
  /** No such download, or it is not in a state that allows this. */
  | 'notPossible'
  /** The undo time is over. */
  | 'undoExpired'
  /** The user said no in a system dialog. */
  | 'cancelled'
  /** Browser integration: only the packaged app can do this. */
  | 'notPackaged'
  /** Browser integration: the host program or the registry write failed. */
  | 'integration'
  /** The request itself was malformed (a bug in the caller; details are in the log). */
  | 'invalid'
  | 'internal';

export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: RefusalCode };

export type ToastKind = 'info' | 'error' | 'success';
export type ToastCode =
  /** The browser bridge could not start (another copy of the app is running?). */
  | 'bridgeFailed'
  /** A link sent by the browser continued an expired download ({name}). */
  | 'linkRenewed'
  /** The browser sent a link and it started without asking ({name}). */
  | 'browserAdded'
  /** The downloads list was damaged and was restored from the backup copy. */
  | 'listRestored';
export interface ToastMessage {
  kind: ToastKind;
  code: ToastCode;
  /** File name for the codes that have one, else null. */
  name: string | null;
}

/** 60 seconds before a "when finished" action. */
export interface Countdown {
  action: Exclude<WhenFinished, 'none'>;
  seconds: number;
}

export type IntegrationBrowserState = 'installed' | 'missing' | 'stale';

/** Whether the browser integration (native-messaging host registration) is set up. */
export interface IntegrationView {
  /** Only the packaged app can register itself as the browser host. */
  supported: boolean;
  chrome: IntegrationBrowserState;
  edge: IntegrationBrowserState;
  extensionId: string;
  /** Folder with the built extension (to "Load unpacked"), or null when running from source. */
  extensionDir: string | null;
}

/**
 * What the preload script exposes as window.sareea, in the main window (app://sareea/index.html) and in the mini window
 * (app://sareea/mini.html). The mini window may only call getState, ready, startQueue, stopQueue, showMain, showMini and
 * cancelCountdown, and only gets onStatus, onSettings and onCountdown; everything else is refused there.
 */
export interface SareeaApi {
  getState(): Promise<InitialState>;
  /** Tell main the UI has registered its listeners; queued prefills and toasts are delivered now. */
  ready(): Promise<Result>;
  /** Refusals carry an ErrorCode ('dns', 'webPage', ...). */
  probe(req: ProbeRequest): Promise<Result<{ info: ProbeInfo }>>;
  add(req: AddRequest): Promise<Result<{ id: string }>>;
  addMany(req: AddManyRequest): Promise<Result<{ results: AddManyResult[] }>>;
  pause(ids: string[]): Promise<Result>;
  resume(ids: string[]): Promise<Result>;
  /** The rows leave the list at once; partial data and files are really removed after 8 s, or when the app quits. */
  remove(req: RemoveRequest): Promise<Result<{ undo: string | null }>>;
  undoRemove(token: string): Promise<Result>;
  /** Start again from zero, keeping the row. A finished file stays on disk; partial data is dropped. */
  redownload(ids: string[]): Promise<Result>;
  /** New address for the same file. Keeps the partial data, checks size and version first, then continues. */
  renewLink(req: RenewRequest): Promise<Result>;
  reorder(req: ReorderRequest): Promise<Result>;
  setItemOptions(req: ItemOptionsRequest): Promise<Result>;
  /** Compute the SHA-256 of a finished file. Progress arrives in ViewItem.hashing, the result in ViewItem.sha256. */
  computeHash(id: string): Promise<Result>;
  /** Small picture of a finished image as a data: URL, or null when there is none. */
  thumbnail(id: string): Promise<Result<{ dataUrl: string | null }>>;
  /** Call from a dragstart handler (after preventDefault) to drag the finished file out of the window. */
  startDrag(id: string): Promise<Result>;
  openFile(id: string): Promise<Result>;
  openFolder(id: string): Promise<Result>;
  copyLink(id: string): Promise<Result>;
  /** Resume everything that is paused or held. */
  startQueue(): Promise<Result>;
  /** Pause everything that runs or waits. */
  stopQueue(): Promise<Result>;
  /** Resets to 'none' after it was used once and on every start. */
  setWhenFinished(action: WhenFinished): Promise<Result>;
  cancelCountdown(): Promise<Result>;
  setSettings(patch: Partial<Settings>): Promise<Result<{ settings: Settings }>>;
  /** Stored encrypted; '' removes it. */
  setProxyPassword(password: string): Promise<Result>;
  pickFolder(): Promise<Result<{ dir: string | null }>>;
  /** `url`: the text is exactly one link. `links`: every link found in the text (patterns expanded). */
  readClipboardUrl(): Promise<Result<{ url: string | null; links: string[] }>>;
  watch(id: string | null): Promise<Result>;
  showMini(on: boolean): Promise<Result>;
  showMain(): Promise<Result>;
  getIntegration(): Promise<Result<{ integration: IntegrationView }>>;
  installIntegration(): Promise<Result<{ integration: IntegrationView }>>;
  removeIntegration(): Promise<Result<{ integration: IntegrationView }>>;
  openExtensionFolder(): Promise<Result>;
  onItems(cb: (batch: ItemsBatch) => void): () => void;
  onStatus(cb: (s: AppStatus) => void): () => void;
  onSettings(cb: (s: Settings) => void): () => void;
  onDetail(cb: (d: DetailView) => void): () => void;
  onShowAdd(cb: (p: AddPrefill) => void): () => void;
  onToast(cb: (t: ToastMessage) => void): () => void;
  /** null = cancelled. */
  onCountdown(cb: (c: Countdown | null) => void): () => void;
  /** The tray asked for a page of the main window. */
  onNavigate(cb: (page: 'settings') => void): () => void;
}
