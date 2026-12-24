/**
 * The app's brain: owns the Queue, the settings and the small bits of state around them, and turns
 * validated UI requests into engine calls. It never imports Electron: everything that touches the OS
 * (open a file, clipboard, confirm dialogs) comes in through the Platform interface, so it can be
 * tested with plain Node.
 */
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isLive, Queue } from '../queue.ts';
import type { QueueItem } from '../queue.ts';
import { readPartial } from '../download.ts';
import type { ProgressInfo } from '../download.ts';
import { JsonFile } from '../files.ts';
import { fileNameFromUrl, isHtmlMime } from '../filename.ts';
import { HttpStatusError, problemOf, redactUrl } from '../http.ts';
import { mismatchOf, openFirst } from '../probe.ts';
import type { Expectation, OpenedResponse } from '../probe.ts';
import { categoryOf, extensionOf, isRiskyFile, subfolderFor } from '../app/categories.ts';
import { isDirAllowed, rulesOf } from '../app/paths.ts';
import { sanitizeLoadedSettings, defaultSettings } from '../app/settings.ts';
import type { Settings } from '../app/settings.ts';
import type { BridgeRequest } from '../app/protocol.ts';
import type {
  AddManyRequest, AddManyResult, AddPrefill, AddRequest, AppStatus, Countdown, DetailView, InitialState, ItemOptionsRequest, ItemsBatch, ProbeInfo,
  ProbeRequest, RefusalCode, RemoveRequest, RenewRequest, ReorderRequest, Result, SegmentView, ToastMessage, ViewItem, WhenFinished,
} from '../app/api.ts';
import { FinishAction } from './finish.ts';
import { HeldResponses } from './held.ts';
import type { Logger } from './logger.ts';
import { isOpen, nextChange } from './schedule.ts';

/** OS actions, supplied by main.ts (Electron) or by a test. */
export interface Platform {
  /** Open a file with its default program. Resolves to '' on success or an error text. */
  openPath(p: string): Promise<string>;
  showItemInFolder(p: string): void;
  writeClipboard(text: string): void;
  /** Ask the user before opening a program/script. */
  confirmRisky(fileName: string): Promise<boolean>;
  /** Move a file to the Recycle Bin. */
  trashItem(p: string): Promise<void>;
  /** A small picture of an image file as a data: URL, or null. */
  thumbnail(p: string): Promise<string | null>;
  /** False while the PC has no network at all. */
  isOnline(): boolean;
  /** Carry out a "when finished" action. */
  finish(action: Countdown['action']): void;
}

export interface ControllerOptions {
  dataDir: string;
  userProfile: string;
  platform: Platform;
  log: Logger;
  /** Applied on top of the loaded settings (used by --self-test). */
  settingsOverride?: Partial<Settings>;
  /** Other defaults than usual; what the user has chosen counts more. */
  settingsDefaults?: Partial<Settings>;
  /** How long a removed row can be brought back. */
  undoMs?: number;
}

interface HeaderToken {
  headers: Record<string, string>;
  hasCookie: boolean;
  expires: number;
}

/** What the details panel shows about a download beyond its row. */
interface Live {
  segments: SegmentView[];
  speeds: number[];
  sampledAt: number;
}

const TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_TOKENS = 50;
const FLUSH_MS = 200;
const HISTORY_LEN = 120;
const HISTORY_STEP_MS = 500;
const MAX_LIVE = 50;
const MAX_SEGMENTS = 64;
const UNDO_MS = 8000;
const CHECK_MS = 20_000;
/** All checks of a link from the browser together. The host gives up after 20 s, and then the browser downloads the file itself. */
const BRIDGE_MS = 15_000;
const CLOCK_MS = 15_000;
const IMAGES = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'avif', 'ico']);

/**
 * Tag the finished file as downloaded from the internet ("Mark of the Web": the Zone.Identifier
 * stream, zone 3), so Windows SmartScreen and Office Protected View treat it with caution.
 * Only the origin and path of the link are stored, not the query string. Silently skipped where the
 * file system has no streams (FAT, some network shares).
 */
export async function markFromInternet(file: string, url: string, log?: Logger): Promise<void> {
  try {
    const host = redactUrl(url);
    await fs.promises.writeFile(`${file}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${host}\r\n`);
  } catch {
    log?.info('could not add the Zone.Identifier stream (file system without streams?)');
  }
}

function fail(error: RefusalCode): { ok: false; error: RefusalCode } {
  return { ok: false, error };
}

const nameOf = (i: Readonly<QueueItem>): string => i.name ?? fileNameFromUrl(i.url) ?? 'download';

/** At most `max` pieces for drawing: finished neighbours first, then the smallest ones together. */
export function mergeSegments(segments: readonly SegmentView[], max = MAX_SEGMENTS): SegmentView[] {
  const out: SegmentView[] = [];
  const whole = (s: SegmentView) => s.pos > s.end && !s.active;
  for (const s of segments) {
    const prev = out.at(-1);
    if (prev && whole(prev) && whole(s)) {
      prev.end = s.end;
      prev.pos = s.pos;
    } else out.push({ ...s });
  }
  while (out.length > max) {
    let at = 0;
    for (let i = 1; i < out.length - 1; i++) if (out[i + 1].end - out[i].start < out[at + 1].end - out[at].start) at = i;
    const [a, b] = [out[at], out[at + 1]];
    out.splice(at, 2, { start: a.start, end: b.end, pos: a.pos + (b.pos - b.start), active: a.active || b.active });
  }
  return out;
}

/**
 * Events: 'batch' (ItemsBatch, only while the window is visible), 'status' (AppStatus), 'detail' (DetailView),
 * 'settings' (Settings), 'completed' and 'failed' (ViewItem), 'prefill' (AddPrefill), 'toast' (ToastMessage),
 * 'countdown' (Countdown or null).
 */
export class AppController extends EventEmitter {
  readonly queue: Queue;
  settings: Settings;

  private readonly platform: Platform;
  private readonly log: Logger;
  private readonly settingsFile: JsonFile;
  private readonly undoMs: number;
  private readonly pickedDirs = new Set<string>();
  private readonly tokens = new Map<string, HeaderToken>();
  private readonly held = new HeldResponses();
  private readonly undos = new Map<string, { ids: string[]; timer: NodeJS.Timeout }>();
  private readonly purging = new Set<Promise<void>>();
  private readonly dirty = new Set<string>();
  private readonly removed = new Set<string>();
  private readonly live = new Map<string, Live>();
  private readonly finish: FinishAction;
  private readonly flags = { miniOpen: false, proxyPasswordSet: false };
  private flushTimer: NodeJS.Timeout | null = null;
  private clock: NodeJS.Timeout | null = null;
  private scheduleOpen = false;
  private visible = true;
  private watched: string | null = null;

  constructor(opts: ControllerOptions) {
    super();
    this.platform = opts.platform;
    this.log = opts.log;
    this.undoMs = opts.undoMs ?? UNDO_MS;
    fs.mkdirSync(opts.dataDir, { recursive: true });
    const onError = (e: unknown) => this.log.error('could not save the settings', e);
    this.settingsFile = new JsonFile(path.join(opts.dataDir, 'settings.json'), { delayMs: 300, onError });
    this.settings = { ...sanitizeLoadedSettings(this.settingsFile.load().value, { ...defaultSettings(opts.userProfile), ...opts.settingsDefaults }), ...(opts.settingsOverride ?? {}) };
    this.finish = new FinishAction({
      countdown: (c) => this.emit('countdown', c),
      perform: (action) => {
        this.log.info(`all downloads finished: ${action}`);
        this.platform.finish(action);
      },
      changed: () => this.armFlush(),
    });
    this.queue = new Queue({
      persistPath: path.join(opts.dataDir, 'queue.json'),
      maxConcurrent: this.settings.maxConcurrent,
      isOnline: () => this.platform.isOnline(),
    });
    this.takeOldMeta(path.join(opts.dataDir, 'meta.json'));
    this.hookQueue();
    this.applyLimit();
  }

  /** Version 0.1 kept the list of held downloads in a file of its own. */
  private takeOldMeta(file: string): void {
    try {
      const meta = JSON.parse(fs.readFileSync(file, 'utf8')) as { held?: unknown };
      if (Array.isArray(meta.held)) for (const id of meta.held) this.queue.setHeld(String(id));
      fs.rmSync(file);
    } catch {
      /* there is none */
    }
  }

  /** Go on after a restart. `crashed`: the last run did not end properly, so continue what it was doing. */
  start(crashed = false): void {
    for (const l of this.queue.leftovers) this.finishRemoval(l.id, l.deleteFile ? l.path : null);
    if (this.queue.restored) {
      this.log.warn('the list of downloads was damaged and came from its backup');
      this.toast('info', 'listRestored');
    }
    const resume = crashed || this.settings.resumeOnStart;
    let n = 0;
    for (const id of this.queue.interrupted) {
      const i = this.queue.get(id);
      if (i?.status !== 'paused') continue;
      if (i.scheduled && this.settings.schedule.enabled) this.queue.setHeld(id); // the schedule decides
      else if (resume) {
        this.queue.resume(id);
        n++;
      }
    }
    if (n > 0) this.log.info(`continuing ${n} download(s) of the last run`);
    this.clock = setInterval(() => this.checkClock(), CLOCK_MS);
    this.checkClock();
  }

  // ------------------------------------------------------------------ views

  private viewOf(i: Readonly<QueueItem>): ViewItem {
    const name = nameOf(i);
    return {
      id: i.id,
      url: i.url,
      name,
      dir: i.dir,
      path: i.status === 'done' ? i.path : null,
      status: i.status,
      held: i.held,
      size: i.size,
      downloaded: i.downloaded,
      speed: i.speed,
      eta: i.eta,
      createdAt: i.createdAt,
      finishedAt: i.finishedAt,
      errorCode: i.errorCode,
      error: i.error,
      retryAt: i.retryAt,
      resumable: i.resumable,
      connections: i.connections,
      hadHeaders: i.hadHeaders,
      category: categoryOf(name),
      sha256: i.sha256,
      expectedSha256: i.expectedSha256,
      hashing: i.hashing,
      speedLimitKiBps: i.speedLimitKiBps,
      priority: i.priority,
      order: i.order,
      startAt: i.startAt,
    };
  }

  getView(id: string): ViewItem | null {
    const i = this.queue.get(id);
    return i ? this.viewOf(i) : null;
  }

  /** Everything a window needs to draw itself. The mini window has no list. */
  getInitialState(version: string, packaged: boolean, withItems = true): InitialState {
    const items: ViewItem[] = [];
    if (withItems) for (const i of this.queue.values()) items.push(this.viewOf(i));
    return { items, settings: { ...this.settings }, status: this.getStatus(), version, packaged };
  }

  getStatus(): AppStatus {
    const s = this.settings;
    const now = new Date();
    const quietHours = s.quiet.enabled && isOpen(s.quiet, now);
    const out: AppStatus = {
      active: 0, waiting: 0, queued: 0, paused: 0, speed: 0, downloaded: 0, total: 0, eta: null, single: null,
      limitKiBps: this.queue.limiter.limit / 1024,
      quietHours,
      schedule: s.schedule.enabled ? { open: isOpen(s.schedule, now), next: nextChange(s.schedule, now)?.toISOString() ?? null } : null,
      whenFinished: this.finish.action,
      ...this.flags,
    };
    let sized = 0;
    let one: Readonly<QueueItem> | null = null;
    for (const i of this.queue.values()) {
      if (i.status === 'waiting') out.waiting++;
      else if (i.status === 'queued') out.queued++;
      else if (i.status === 'paused') out.paused++;
      if (!isLive(i.status) || i.status === 'queued') continue;
      if (i.status !== 'waiting') {
        out.active++;
        one = i;
      }
      out.speed += i.speed;
      if (i.size) {
        sized++;
        out.downloaded += i.downloaded;
        out.total += i.size;
      }
    }
    if (out.speed > 1 && sized === out.active + out.waiting) out.eta = Math.ceil((out.total - out.downloaded) / out.speed);
    if (one && out.active === 1) out.single = { id: one.id, name: nameOf(one) };
    return out;
  }

  /** State that only the shell around this class knows. */
  setFlags(f: Partial<{ miniOpen: boolean; proxyPasswordSet: boolean }>): void {
    Object.assign(this.flags, f);
    this.armFlush();
  }

  // ---------------------------------------------------------- queue events

  private hookQueue(): void {
    const q = this.queue;
    q.on('added', (id: string) => {
      this.removed.delete(id);
      this.markDirty(id);
    });
    q.on('changed', (id: string) => this.markDirty(id));
    q.on('settled', (id: string) => this.markDirty(id));
    q.on('removed', (id: string) => {
      this.dirty.delete(id);
      this.live.delete(id);
      this.removed.add(id);
      if (this.watched === id) this.watched = null;
      this.armFlush();
    });
    q.on('progress', (id: string, p: ProgressInfo) => {
      this.sample(id, p);
      this.markDirty(id);
    });
    q.on('done', (id: string) => {
      const v = this.getView(id);
      if (!v) return;
      if (v.path && process.platform === 'win32') void markFromInternet(v.path, v.url, this.log);
      this.log.info(`download ${id.slice(0, 8)} finished: ${v.name}`);
      this.emit('completed', v);
    });
    q.on('failed', (id: string, e: Error) => {
      const v = this.getView(id);
      this.log.error(`download ${id.slice(0, 8)} failed (${v?.errorCode})`, e);
      if (v) this.emit('failed', v);
    });
  }

  private sample(id: string, p: ProgressInfo): void {
    let l = this.live.get(id);
    if (!l) {
      l = { segments: [], speeds: [], sampledAt: 0 };
      this.live.set(id, l);
      if (this.live.size > MAX_LIVE) this.live.delete(this.live.keys().next().value as string);
    }
    l.segments = p.segments;
    const now = Date.now();
    if (now - l.sampledAt < HISTORY_STEP_MS) return;
    l.sampledAt = now;
    l.speeds.push(Math.round(p.speed));
    if (l.speeds.length > HISTORY_LEN) l.speeds.shift();
  }

  private markDirty(id: string): void {
    this.dirty.add(id);
    this.armFlush();
  }

  private armFlush(): void {
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null;
      this.flushNow();
    }, FLUSH_MS);
  }

  private flushNow(): void {
    const status = this.getStatus();
    this.finish.update(status.active + status.waiting + status.queued > 0);
    status.whenFinished = this.finish.action;
    this.emit('status', status);
    if (!this.visible) return; // the ids are kept: one batch when the window is shown again
    if (this.dirty.size > 0 || this.removed.size > 0) {
      const batch: ItemsBatch = { upserts: [], removed: [...this.removed] };
      for (const id of this.dirty) {
        const v = this.getView(id);
        if (v) batch.upserts.push(v);
      }
      this.dirty.clear();
      this.removed.clear();
      this.emit('batch', batch);
    }
    this.pushDetail();
  }

  /** Is anybody looking at the main window? A hidden one gets no updates. */
  setVisible(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    if (on) this.flushNow();
  }

  private pushDetail(): void {
    const i = this.watched ? this.queue.get(this.watched) : null;
    if (!i) return;
    const l = this.live.get(i.id);
    let segments = i.status === 'done' ? [] : mergeSegments(l?.segments ?? []);
    if (segments.length === 0 && i.size) segments = [{ start: 0, end: i.size - 1, pos: Math.min(i.downloaded, i.size), active: false }];
    if (!isLive(i.status)) for (const s of segments) s.active = false;
    const d: DetailView = { id: i.id, segments, warnings: [...i.warnings], speedHistory: [...(l?.speeds ?? [])] };
    this.emit('detail', d);
  }

  watch(id: string | null): Result {
    if (id !== null && !this.queue.get(id)) return fail('notPossible');
    this.watched = id;
    this.pushDetail();
    return { ok: true };
  }

  toast(kind: ToastMessage['kind'], code: ToastMessage['code'], name: string | null = null): void {
    this.emit('toast', { kind, code, name } satisfies ToastMessage);
  }

  // ---------------------------------------------------------------- settings

  /** Remember a folder the user picked in the folder dialog; the renderer may use it afterwards. */
  registerPickedDir(dir: string): void {
    this.pickedDirs.add(dir);
  }

  setSettings(patch: Partial<Settings>): Result<{ settings: Settings }> {
    if (patch.defaultDir !== undefined && patch.defaultDir !== this.settings.defaultDir && !this.pickedDirs.has(patch.defaultDir)) return fail('folderNotAllowed');
    const before = this.settings;
    this.settings = { ...before, ...patch };
    if (patch.maxConcurrent !== undefined) this.queue.setMaxConcurrent(this.settings.maxConcurrent);
    if (before.schedule.enabled !== this.settings.schedule.enabled) this.scheduleOpen = false;
    this.checkClock();
    this.settingsFile.save(() => JSON.stringify(this.settings, null, 2));
    this.emit('settings', { ...this.settings });
    this.armFlush();
    return { ok: true, settings: { ...this.settings } };
  }

  // ------------------------------------------------- schedule and quiet hours

  private applyLimit(): void {
    const { quiet, speedLimitKiBps: all } = this.settings;
    const kib = quiet.enabled && isOpen(quiet, new Date()) ? Math.min(all || Infinity, quiet.limitKiBps) : all;
    if (this.queue.limiter.limit === kib * 1024) return;
    this.queue.setLimit(kib * 1024);
    this.armFlush();
  }

  /** The window opens: start what is held. It closes: stop what the schedule started, not what was started by hand. */
  checkClock(): void {
    this.applyLimit();
    const { schedule } = this.settings;
    if (!schedule.enabled) return;
    const open = isOpen(schedule, new Date());
    if (open === this.scheduleOpen) return;
    this.scheduleOpen = open;
    let n = 0;
    for (const i of this.queue.list()) {
      if (open ? i.held : i.scheduled && isLive(i.status)) {
        if (open) this.queue.resume(i.id, { scheduled: true });
        else void this.queue.pause(i.id, true);
        n++;
      }
    }
    this.log.info(`schedule: the queue is ${open ? 'open' : 'closed'}, ${n} download(s) ${open ? 'started' : 'stopped'}`);
    this.armFlush();
  }

  // ------------------------------------------------------- bridge header tokens

  private makeToken(headers: Record<string, string>): string {
    const now = Date.now();
    for (const [t, v] of this.tokens) if (v.expires < now) this.tokens.delete(t);
    while (this.tokens.size >= MAX_TOKENS) this.tokens.delete(this.tokens.keys().next().value as string);
    const token = randomBytes(18).toString('base64url');
    this.tokens.set(token, { headers, hasCookie: 'Cookie' in headers, expires: now + TOKEN_TTL_MS });
    return token;
  }

  private tokenHeaders(token: string | null, consume: boolean): Record<string, string> | undefined {
    if (!token) return undefined;
    const t = this.tokens.get(token);
    if (!t || t.expires < Date.now()) {
      this.tokens.delete(token);
      return undefined;
    }
    if (consume) this.tokens.delete(token);
    return t.headers;
  }

  // -------------------------------------------------------- checking a link

  /** Open a link and compare it with what is known about the file. The response is ready to be read as a download. */
  private async check(url: string, headers: Record<string, string> | undefined, expected: Expectation, timeoutMs: number, from = 0): Promise<Result<{ opened: OpenedResponse }>> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error('the server did not answer in time')), timeoutMs);
    try {
      const opened = await openFirst(url, headers, { from, signal: abort.signal });
      const wrong = mismatchOf(opened.info, url, expected);
      if (!wrong) return { ok: true, opened };
      opened.res.body.destroy();
      return fail(wrong);
    } catch (e) {
      if (from > 0 && e instanceof HttpStatusError && e.status === 416) return fail('changed'); // shorter than what we have
      const p = problemOf(e);
      this.log.warn(`check failed for ${redactUrl(url)}: ${p.code}, ${p.message}`);
      return fail(p.code);
    } finally {
      clearTimeout(timer);
    }
  }

  async probeUrl(req: ProbeRequest): Promise<Result<{ info: ProbeInfo }>> {
    const key = heldKey(req.url, req.bridgeToken);
    let opened = this.held.take(key);
    if (!opened) {
      const r = await this.check(req.url, this.tokenHeaders(req.bridgeToken, false), {}, CHECK_MS);
      if (!r.ok) return r;
      opened = r.opened;
    }
    this.held.put(key, opened);
    const { fileName, size, mime } = opened.info;
    return { ok: true, info: { fileName, size, mime, resumable: opened.ranges !== 'no' } };
  }

  // ------------------------------------------------------------------ adding

  resolveDir(requested: string | null, fileName: string | null, url: string): Result<{ dir: string }> {
    if (requested !== null) {
      if (!isDirAllowed(requested, this.settings.defaultDir, this.pickedDirs)) return fail('folderNotAllowed');
      return { ok: true, dir: rulesOf(requested).normalize(requested) };
    }
    const base = this.settings.defaultDir;
    if (!this.settings.categorySubfolders) return { ok: true, dir: base };
    return { ok: true, dir: rulesOf(base).join(base, subfolderFor(categoryOf(fileName ?? fileNameFromUrl(url)))) };
  }

  addDownload(req: AddRequest): Result<{ id: string }> {
    const r = this.addOne({ ...req, speedLimitKiBps: 0, expectedSha256: null, startAt: null });
    return r.ok ? { ok: true, id: r.id } : fail(r.error);
  }

  addMany(req: AddManyRequest): Result<{ results: AddManyResult[] }> {
    const { items, ...rest } = req;
    const results = items.map(({ url, fileName }): AddManyResult => {
      const r = this.addOne({ url, fileName, ...rest });
      return r.ok ? { url, ok: true, id: r.id } : { url, ok: false, error: r.error };
    });
    return { ok: true, results };
  }

  private addOne(req: AddRequest & Pick<AddManyRequest, 'speedLimitKiBps' | 'expectedSha256' | 'startAt'>): Result<{ id: string }> {
    if (this.queue.findUnfinished(req.url)) return fail('duplicate');
    const opened = this.held.take(heldKey(req.url, req.bridgeToken));
    const fileName = req.fileName ?? opened?.info.fileName ?? null;
    const dir = this.resolveDir(req.dir, fileName, req.url);
    if (!dir.ok) {
      opened?.res.body.destroy();
      return dir;
    }
    const held = !req.start && !req.startAt;
    if (held) opened?.res.body.destroy();
    const id = this.queue.add({
      url: req.url,
      dir: dir.dir,
      connections: req.connections,
      fileName: req.fileName ?? undefined,
      headers: this.tokenHeaders(req.bridgeToken, true),
      expectedSha256: req.expectedSha256 ?? undefined,
      speedLimitKiBps: req.speedLimitKiBps,
      startAt: req.startAt,
      held,
      opened: held ? undefined : opened,
      expected: opened && { size: opened.info.size, mime: opened.info.mime },
    });
    if (held && this.settings.schedule.enabled && this.scheduleOpen) this.queue.resume(id, { scheduled: true });
    this.log.info(`added ${redactUrl(req.url)} (${held ? 'queued' : 'start'}, ${req.connections} connections)`);
    return { ok: true, id };
  }

  // ------------------------------------------------------------------ actions

  async pause(ids: string[]): Promise<Result> {
    await Promise.all(ids.map((id) => (this.queue.get(id) ? this.queue.pause(id) : undefined)));
    return { ok: true };
  }

  resume(ids: string[]): Result {
    for (const id of ids) if (this.queue.get(id)) this.queue.resume(id);
    return { ok: true };
  }

  startQueue(): Result {
    let n = 0;
    for (const i of this.queue.list()) {
      if (i.status !== 'paused') continue;
      this.queue.resume(i.id);
      n++;
    }
    this.log.info(`start queue: ${n} item(s)`);
    return { ok: true };
  }

  async stopQueue(): Promise<Result> {
    // What the schedule started stays in the queue for its next window.
    await Promise.all(this.queue.list().map((i) => (isLive(i.status) ? this.queue.pause(i.id, i.scheduled) : undefined)));
    return { ok: true };
  }

  /** The rows go at once; files and partial data only when the time for an undo is over. */
  remove(req: RemoveRequest): Result<{ undo: string | null }> {
    const ids = req.ids.filter((id) => this.queue.get(id));
    if (ids.length === 0) return { ok: true, undo: null };
    for (const id of ids) this.queue.trash(id, req.deleteFile);
    const token = randomBytes(18).toString('base64url');
    const timer = setTimeout(() => {
      this.undos.delete(token);
      for (const id of ids) this.finishRemoval(id, this.queue.trashedFile(id));
    }, this.undoMs);
    this.undos.set(token, { ids, timer });
    return { ok: true, undo: token };
  }

  undoRemove(token: string): Result {
    const u = this.undos.get(token);
    if (!u) return fail('undoExpired');
    clearTimeout(u.timer);
    this.undos.delete(token);
    for (const id of u.ids) this.queue.restore(id);
    return { ok: true };
  }

  private finishRemoval(id: string, file: string | null): void {
    const job = (async () => {
      if (file && fs.existsSync(file)) {
        await this.platform.trashItem(file).catch((e: unknown) => this.log.warn(`could not move ${path.basename(file)} to the Recycle Bin: ${String(e)}`));
      }
      await this.queue.purge(id);
    })()
      .catch((e: unknown) => this.log.error('remove failed', e))
      .finally(() => this.purging.delete(job));
    this.purging.add(job);
  }

  async redownload(ids: string[]): Promise<Result> {
    for (const id of ids) if (this.queue.get(id)) await this.queue.restart(id);
    return { ok: true };
  }

  async renewLink(req: RenewRequest): Promise<Result> {
    const i = this.queue.get(req.id);
    if (!i || i.status === 'done') return fail('notPossible');
    const wasLive = isLive(i.status);
    await this.queue.pause(req.id);
    const headers = this.tokenHeaders(req.bridgeToken, true) ?? this.queue.headersFor(req.id, req.url);
    const r = await this.openAsNext(i, req.url, headers, CHECK_MS);
    if (!r.ok) {
      if (wasLive && this.queue.get(req.id)) this.queue.resume(req.id); // go on with the old one
      return fail(r.error === 'changed' ? 'mismatch' : r.error);
    }
    if (!this.queue.get(req.id)) {
      r.opened.res.body.destroy();
      return fail('notPossible'); // removed meanwhile
    }
    await this.queue.renew(req.id, req.url, { headers, opened: r.opened });
    this.log.info(`download ${req.id.slice(0, 8)} has a new link`);
    return { ok: true };
  }

  /** Open a new link for an unfinished download where its partial data ends, and see if it is the same file. */
  private async openAsNext(i: Readonly<QueueItem>, url: string, headers: Record<string, string> | undefined, timeoutMs: number): Promise<Result<{ opened: OpenedResponse }>> {
    const partial = i.partPath ? await readPartial(i.partPath).catch(() => null) : null;
    const size = partial?.size ?? i.size;
    return this.check(url, headers, { size, mime: partial?.mime, fileName: i.name }, timeoutMs, partial?.from ?? 0);
  }

  reorder(req: ReorderRequest): Result {
    this.queue.reorder(req.ids, req.before);
    return { ok: true };
  }

  setItemOptions(req: ItemOptionsRequest): Result {
    const { id, ...options } = req;
    const i = this.queue.get(id);
    if (!i || i.status === 'done') return fail('notPossible');
    this.queue.setOptions(id, options);
    return { ok: true };
  }

  /** The file of a finished download, if it is still there. */
  finishedFile(id: string): Result<{ path: string }> {
    const i = this.queue.get(id);
    if (!i || i.status !== 'done' || !i.path) return fail('notPossible');
    return fs.existsSync(i.path) ? { ok: true, path: i.path } : fail('fileMissing');
  }

  computeHash(id: string): Result {
    const f = this.finishedFile(id);
    if (!f.ok) return f;
    this.queue.computeHash(id).catch((e: unknown) => this.log.warn(`hash of ${id.slice(0, 8)} stopped: ${String(e)}`));
    return { ok: true };
  }

  async thumbnail(id: string): Promise<Result<{ dataUrl: string | null }>> {
    const f = this.finishedFile(id);
    if (!f.ok) return f;
    return { ok: true, dataUrl: IMAGES.has(extensionOf(f.path)) ? await this.platform.thumbnail(f.path) : null };
  }

  async openFile(id: string): Promise<Result> {
    const f = this.finishedFile(id);
    if (!f.ok) return f;
    const base = path.basename(f.path);
    if (isRiskyFile(base) && !(await this.platform.confirmRisky(base))) return fail('cancelled');
    const err = await this.platform.openPath(f.path);
    if (!err) return { ok: true };
    this.log.warn(`could not open a file: ${err}`);
    return fail('internal');
  }

  async openFolder(id: string): Promise<Result> {
    const f = this.finishedFile(id);
    if (f.ok) {
      this.platform.showItemInFolder(f.path);
      return { ok: true };
    }
    const i = this.queue.get(id);
    if (!i) return fail('notPossible');
    if (!fs.existsSync(i.dir)) return fail('fileMissing');
    const err = await this.platform.openPath(i.dir);
    return err ? fail('internal') : { ok: true };
  }

  copyLink(id: string): Result {
    const i = this.queue.get(id);
    if (!i) return fail('notPossible');
    this.platform.writeClipboard(i.url);
    return { ok: true };
  }

  setWhenFinished(action: WhenFinished): Result {
    this.finish.set(action);
    this.armFlush();
    return { ok: true };
  }

  cancelCountdown(): Result {
    this.finish.cancel();
    return { ok: true };
  }

  // ------------------------------------------------------------------ bridge

  /**
   * A request from the browser. The browser gives up its own download when we say yes, so the link is opened first and
   * compared with what the browser sees: a sign-in page, another size or an error means no, and the browser goes on by
   * itself. With "start browser downloads without asking" on, the download is added at once; otherwise the UI gets a
   * prefilled Add dialog. The cookie stays in memory only.
   */
  async handleBridgeAdd(req: Extract<BridgeRequest, { type: 'add' }>): Promise<Result> {
    const headers: Record<string, string> = {};
    if (req.cookie) headers['Cookie'] = req.cookie;
    if (req.userAgent) headers['User-Agent'] = req.userAgent;
    const ref = req.referrer ?? req.pageUrl;
    if (ref) headers['Referer'] = ref;

    const end = Date.now() + BRIDGE_MS;
    const left = () => Math.max(1000, end - Date.now());
    const known = this.queue.findUnfinished(req.url);
    if (known && isLive(known.status)) return { ok: true }; // already on its way
    const again = known ?? this.findSameFile(req.fileName, req.totalBytes);
    if (again) {
      const r = await this.openAsNext(again, req.url, headers, left());
      if (r.ok && this.queue.get(again.id)) {
        await this.queue.renew(again.id, req.url, { headers, opened: r.opened });
        this.log.info(`download ${again.id.slice(0, 8)} goes on with a link from the browser`);
        this.toast('success', 'linkRenewed', nameOf(again));
        return { ok: true };
      }
      if (r.ok) r.opened.res.body.destroy();
    }

    const expected: Expectation = { size: req.totalBytes, mime: req.mime, fileName: req.fileName };
    let url = req.url;
    let r = await this.check(url, headers, expected, left());
    if (!r.ok && req.finalUrl && req.finalUrl !== url && r.error !== 'network') {
      const elsewhere = new URL(req.finalUrl).origin !== new URL(url).origin;
      url = req.finalUrl; // the way to the file was good for one use, its end may still work
      if (elsewhere) delete headers['Cookie']; // it belongs to the first server only
      r = await this.check(url, headers, expected, left());
    }
    if (!r.ok) {
      this.log.info(`left to the browser: ${redactUrl(req.url)} (${r.error})`);
      return r;
    }
    const { info } = r.opened;
    if (req.mime === null && req.fileName === null && isHtmlMime(info.mime)) {
      r.opened.res.body.destroy();
      return fail('webPage'); // a menu click on a link to a page: nothing to download
    }
    const token = this.makeToken(headers);
    this.held.put(heldKey(url, token), r.opened);
    const fileName = req.fileName ?? info.fileName;
    if (!this.settings.browserAutoStart) {
      this.log.info(`browser handed over ${redactUrl(url)} (waiting for confirmation)`);
      this.emit('prefill', { url, fileName, size: info.size, mime: info.mime, bridgeToken: token, hasCookie: 'Cookie' in headers, source: 'bridge' } satisfies AddPrefill);
      return { ok: true };
    }
    const added = this.addDownload({ url, fileName, dir: null, connections: this.settings.defaultConnections, start: true, bridgeToken: token });
    if (!added.ok) return added;
    this.toast('info', 'browserAdded', fileName);
    return { ok: true };
  }

  /** A stopped download of the same name and size: most likely its link expired and the user fetched a new one. */
  private findSameFile(name: string | null, size: number | null): Readonly<QueueItem> | null {
    if (!name || !size) return null;
    for (const i of this.queue.values()) if (i.status === 'error' && i.size === size && nameOf(i) === name) return i;
    return null;
  }

  // ---------------------------------------------------------------- shutdown

  /** Pause everything cleanly (progress records are written), then write the queue and the settings. */
  async shutdown(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.clock) clearInterval(this.clock);
    this.finish.dispose();
    this.held.clear();
    for (const [token, u] of this.undos) {
      clearTimeout(u.timer);
      this.undos.delete(token);
      for (const id of u.ids) this.finishRemoval(id, this.queue.trashedFile(id));
    }
    await Promise.all(this.purging);
    await this.queue.close();
    if (this.flushTimer) clearTimeout(this.flushTimer); // closing makes events
    await this.settingsFile.flush();
  }
}

const heldKey = (url: string, token: string | null): string => token ?? url;
