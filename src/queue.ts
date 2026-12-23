import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Download, removePartial, sidecarPathOf } from './download.ts';
import type { DoneInfo, DownloadOptions, DownloadState, ProgressInfo, WarningInfo } from './download.ts';
import type { DownloadError } from './http.ts';
import type { ErrorCode, WarningCode } from './errors.ts';
import { ERROR_CODES } from './errors.ts';
import { JsonFile } from './files.ts';
import { sha256File } from './hash.ts';
import { HostLimits } from './hosts.ts';
import { parseHttpUrl, splitCredentials } from './http.ts';
import type { Expectation, OpenedResponse } from './probe.ts';
import { Limiter } from './throttle.ts';

export type QueueStatus = 'queued' | DownloadState;
export type Priority = 'high' | 'normal' | 'low';

/** Public, secret-free view of one download. */
export interface QueueItem {
  id: string;
  url: string;
  dir: string;
  /** The name asked for, or null to use the server's. */
  fileName: string | null;
  /** Real file name once known (from the server, or the final path), else null. */
  name: string | null;
  connections: number;
  expectedSha256: string | null;
  /** True if the caller supplied request headers (cookies, sign-in...). The values are never stored. */
  hadHeaders: boolean;
  status: QueueStatus;
  createdAt: string;
  finishedAt: string | null;
  downloaded: number;
  size: number | null;
  speed: number;
  eta: number | null;
  /** Final path, once finished. */
  path: string | null;
  /** The unfinished file, once there is one. */
  partPath: string | null;
  /** Why it failed, or what it is waiting for. */
  errorCode: ErrorCode | null;
  error: string | null;
  /** While waiting: when the next try starts (ISO). */
  retryAt: string | null;
  resumable: boolean | null;
  sha256: string | null;
  /** 0..1 while a hash is being computed. */
  hashing: number | null;
  /** Limit for this file alone in KiB/s, 0 = none. */
  speedLimitKiBps: number;
  priority: Priority;
  /** Lower starts first within the same priority. */
  order: number;
  /** Not before this time (ISO). */
  startAt: string | null;
  /** Paused on purpose until the queue is started (by hand or by the schedule). */
  held: boolean;
  /** Started by the schedule, so the schedule may stop it again. */
  scheduled: boolean;
  warnings: WarningCode[];
}

export interface AddOptions {
  url: string;
  dir: string;
  fileName?: string;
  connections?: number;
  headers?: Record<string, string>;
  expectedSha256?: string;
  speedLimitKiBps?: number;
  priority?: Priority;
  startAt?: string | null;
  /** Wait for "Start queue". */
  held?: boolean;
  /** An unread response for this link, used as its first connection. */
  opened?: OpenedResponse;
  expected?: Expectation;
}

export interface QueueConstructorOptions {
  /**
   * JSON file that remembers the unfinished downloads between runs; the finished ones go into "history.json" next to
   * it. Omit for a memory-only queue.
   */
  persistPath?: string;
  /** Downloads running at the same time. Default 3. */
  maxConcurrent?: number;
  /** Combined speed limit for all downloads in bytes/s, 0 = unlimited. */
  limitBytesPerSec?: number;
  /** False while the PC has no network at all. */
  isOnline?: () => boolean;
  /** Engine settings for every download (timeouts, retry delays). */
  engine?: Pick<DownloadOptions, 'idleTimeoutMs' | 'maxTries' | 'minSegmentSize' | 'retryBaseDelayMs' | 'stealMinSize'>;
}

interface Entry {
  item: QueueItem;
  /** In memory only. */
  headers: Record<string, string> | undefined;
  limiter: Limiter;
  opened: OpenedResponse | undefined;
  expected: Expectation | undefined;
  download: Download | null;
  run: Promise<unknown> | null;
  waitingSince: number;
  /** It was running or in line when the queue was closed. */
  live: boolean;
  hash: AbortController | null;
  trashed: { deleteFile: boolean; wasLive: boolean } | null;
}

const RUNNING = new Set<QueueStatus>(['probing', 'downloading', 'waiting', 'verifying']);
const RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };
/** A download that waits for its server this long gives its slot to the next one. */
const WAITING_HOLDS_SLOT_MS = 30_000;
const MAX_TIMER_MS = 12 * 3600_000;

/** Is it running, or in line to run? */
export function isLive(status: QueueStatus): boolean {
  return status === 'queued' || RUNNING.has(status);
}

/**
 * Runs several Downloads with a concurrency cap, one shared speed limit and one per download.
 *
 * Events: 'added' (id), 'changed' (id), 'removed' (id), 'progress' (id, ProgressInfo), 'settled' (id; a run ended and
 * its slot is free), 'done' (id), 'failed' (id, Error).
 *
 * What is stored on disk: links, targets, status. Header values are NOT written, and "user:password@" is taken out of
 * a link: after a restart they are gone.
 */
export class Queue extends EventEmitter {
  readonly limiter: Limiter;
  readonly hosts = new HostLimits();
  /** The list on disk was damaged and came from the backup copy. */
  readonly restored: boolean = false;
  /** Downloads that were running or in line when the last run ended. */
  readonly interrupted: string[] = [];
  /** Removed in the last run, but not cleaned up any more: purge() them. */
  readonly leftovers: { id: string; path: string | null; deleteFile: boolean }[] = [];

  private _max: number;
  private readonly _opts: QueueConstructorOptions;
  private readonly _entries = new Map<string, Entry>();
  private readonly _byUrl = new Map<string, Set<string>>();
  private readonly _running = new Set<Entry>();
  private readonly _file: JsonFile | null;
  private readonly _history: JsonFile | null;
  /** Finished, but not in the history file yet: the queue file keeps them until then. */
  private readonly _fresh = new Set<string>();
  private _beingSaved: string[] = [];
  private _nextOrder = 1;
  private _due = false;
  private _wake: NodeJS.Timeout | null = null;
  private _closing = false;

  constructor(opts: QueueConstructorOptions = {}) {
    super();
    this._opts = opts;
    this._max = Math.max(1, Math.floor(opts.maxConcurrent ?? 3));
    this.limiter = new Limiter(opts.limitBytesPerSec ?? 0);
    if (opts.persistPath) {
      const file = path.resolve(opts.persistPath);
      this._file = new JsonFile(file);
      this._history = new JsonFile(path.join(path.dirname(file), 'history.json'), {
        delayMs: 5000,
        onSaved: () => {
          for (const id of this._beingSaved) this._fresh.delete(id);
        },
      });
      this.restored = this._load();
    } else {
      this._file = this._history = null;
    }
  }

  // ----------------------------------------------------------------- reading

  /** Every download, without copying: read only. */
  *values(): Generator<Readonly<QueueItem>> {
    for (const e of this._entries.values()) if (!e.trashed) yield e.item;
  }

  list(): QueueItem[] {
    return [...this.values()].map((i) => ({ ...i }));
  }

  get(id: string): Readonly<QueueItem> | null {
    const e = this._entries.get(id);
    return e && !e.trashed ? e.item : null;
  }

  get size(): number {
    return this._entries.size;
  }

  /** An unfinished download of this link. */
  findUnfinished(url: string): Readonly<QueueItem> | null {
    let plain: string;
    try {
      plain = splitCredentials(url).url;
    } catch {
      return null;
    }
    for (const id of this._byUrl.get(plain) ?? []) {
      const i = this.get(id);
      if (i && i.status !== 'done' && i.status !== 'cancelled') return i;
    }
    return null;
  }

  // ---------------------------------------------------------------- settings

  get maxConcurrent(): number {
    return this._max;
  }

  setMaxConcurrent(n: number): void {
    this._max = Math.max(1, Math.floor(n));
    this._schedule();
  }

  /** Combined limit in bytes/s for all downloads. 0 = unlimited. */
  setLimit(bytesPerSec: number): void {
    this.limiter.setLimit(bytesPerSec);
  }

  // ----------------------------------------------------------------- actions

  /** Queue a download; it starts as soon as a slot is free (unless it is held). Returns its id. */
  add(o: AddOptions): string {
    const link = splitCredentials(o.url);
    if (!o.dir) throw new Error('dir is required');
    const headers = link.authorization ? { authorization: link.authorization, ...o.headers } : o.headers;
    const id = randomUUID();
    const e = this._insert({
      ...blankItem(id, link.url, path.resolve(o.dir)),
      fileName: o.fileName ?? null,
      name: o.fileName ?? null,
      connections: o.connections ?? 8,
      expectedSha256: o.expectedSha256?.trim().toLowerCase() ?? null,
      hadHeaders: Object.keys(headers ?? {}).length > 0,
      speedLimitKiBps: o.speedLimitKiBps ?? 0,
      priority: o.priority ?? 'normal',
      startAt: o.startAt ?? null,
      held: o.held ?? false,
      status: o.held ? 'paused' : 'queued',
      size: o.expected?.size ?? null,
    });
    e.headers = headers && { ...headers };
    e.opened = o.opened;
    e.expected = o.expected;
    this.emit('added', id);
    this._save();
    this._schedule();
    return id;
  }

  /** Pause; with `held` it waits for the queue to be started. */
  async pause(id: string, held = false): Promise<void> {
    const e = this._need(id);
    if (e.item.held !== held && (isLive(e.item.status) || e.item.status === 'paused')) e.item.held = held;
    if (e.download) await e.download.pause();
    if (e.item.status === 'queued') this._setStatus(e, 'paused');
    this._changed(e);
  }

  /** Put a paused, failed or cancelled download back in line, or make a waiting one try again now. */
  resume(id: string, opts: { scheduled?: boolean } = {}): void {
    const e = this._need(id);
    if (e.item.status === 'waiting') e.download?.retryNow();
    if (e.item.status === 'done' || isLive(e.item.status)) return;
    e.item.held = false;
    e.item.scheduled = opts.scheduled ?? false;
    if (!opts.scheduled) e.item.startAt = null;
    e.item.error = e.item.errorCode = null;
    this._setStatus(e, 'queued');
    this._schedule();
  }

  /** Stop for good. With deleteFiles the partial file goes too. */
  async cancel(id: string, deleteFiles = false): Promise<void> {
    const e = this._need(id);
    if (e.item.status === 'done') return;
    this._dropOpened(e);
    if (e.download) await e.download.cancel(deleteFiles);
    else if (deleteFiles && e.item.partPath) await removePartial(e.item.partPath);
    if (deleteFiles) this._forgetProgress(e);
    if (e.item.status !== 'cancelled') this._setStatus(e, 'cancelled');
    this._changed(e);
  }

  /** A new address (and sign-in) for the same file: the partial data stays, and it goes back in line. */
  async renew(id: string, url: string, opts: { headers?: Record<string, string>; opened?: OpenedResponse } = {}): Promise<void> {
    const e = this._need(id);
    if (e.item.status === 'done') return;
    await e.download?.pause();
    await e.run;
    const link = splitCredentials(url);
    this._unindex(e);
    e.item.url = link.url;
    this._index(e);
    const headers = link.authorization ? { authorization: link.authorization, ...opts.headers } : opts.headers;
    e.headers = headers && { ...headers };
    e.item.hadHeaders = Object.keys(headers ?? {}).length > 0;
    this._dropOpened(e);
    e.opened = opts.opened;
    e.item.held = false;
    e.item.error = e.item.errorCode = null;
    this._setStatus(e, 'queued');
    this._schedule();
  }

  /** From the first byte again, in the same row. Partial data goes; a finished file stays on disk. */
  async restart(id: string): Promise<void> {
    const e = this._need(id);
    if (e.item.status !== 'done') await this.cancel(id, true);
    e.hash?.abort();
    this._forgetProgress(e);
    Object.assign(e.item, { path: null, sha256: null, finishedAt: null, held: false, scheduled: false, startAt: null, error: null, errorCode: null } satisfies Partial<QueueItem>);
    this._setStatus(e, 'queued');
    this._saveHistory();
    this._schedule();
  }

  /** The headers given for a download, for another link on the same server. They never go to a different one. */
  headersFor(id: string, url: string): Record<string, string> | undefined {
    const e = this._entries.get(id);
    return e && parseHttpUrl(url).origin === parseHttpUrl(e.item.url).origin ? e.headers : undefined;
  }

  /** Try every waiting download now: the network is back, or the PC woke up. */
  retryNow(): void {
    for (const e of this._running) e.download?.retryNow();
  }

  /** Move `ids` (in their present order) in front of `before`, or to the end. */
  reorder(ids: string[], before: string | null): void {
    const moving = new Set(ids);
    const all = [...this._entries.values()].filter((e) => !e.trashed && e.item.status !== 'done').sort((a, b) => a.item.order - b.item.order);
    const moved = all.filter((e) => moving.has(e.item.id));
    const rest = all.filter((e) => !moving.has(e.item.id));
    const at = before === null ? -1 : rest.findIndex((e) => e.item.id === before);
    rest.splice(at < 0 ? rest.length : at, 0, ...moved);
    const orders = all.map((e) => e.item.order);
    rest.forEach((e, i) => {
      if (e.item.order === orders[i]) return;
      e.item.order = orders[i];
      this._changed(e);
    });
  }

  setOptions(id: string, o: Partial<Pick<QueueItem, 'speedLimitKiBps' | 'connections' | 'priority' | 'startAt'>>): void {
    const e = this._need(id);
    Object.assign(e.item, o);
    if (o.speedLimitKiBps !== undefined) e.limiter.setLimit(o.speedLimitKiBps * 1024);
    this._changed(e);
    this._schedule();
  }

  setHeld(id: string): void {
    const e = this._entries.get(id);
    if (!e || e.item.status !== 'paused' || e.item.held) return;
    e.item.held = true;
    this._changed(e);
  }

  /** SHA-256 of a finished file, in the background. The result arrives in the item. */
  async computeHash(id: string): Promise<void> {
    const e = this._need(id);
    const file = e.item.path;
    if (e.item.status !== 'done' || !file || e.hash) return;
    const abort = (e.hash = new AbortController());
    e.item.hashing = 0;
    this._changed(e);
    try {
      const hash = await sha256File(file, {
        signal: abort.signal,
        onProgress: (f) => {
          e.item.hashing = f;
          this.emit('changed', id);
        },
      });
      if (e.item.path === file) e.item.sha256 = hash;
    } finally {
      e.hash = null;
      e.item.hashing = null;
      this._changed(e);
      this._saveHistory();
    }
  }

  // ----------------------------------------------------- remove, with an undo

  /** Take it off the list and stop it. Nothing is deleted yet: restore() brings it back, purge() finishes the job. */
  trash(id: string, deleteFile = false): void {
    const e = this._need(id);
    e.trashed = { deleteFile, wasLive: isLive(e.item.status) };
    e.hash?.abort();
    if (e.item.status === 'queued') e.item.status = 'paused';
    void e.download?.pause();
    this.emit('removed', id);
    this._save();
    if (e.item.status === 'done') this._saveHistory();
  }

  restore(id: string): boolean {
    const e = this._entries.get(id);
    if (!e?.trashed) return false;
    const { wasLive } = e.trashed;
    e.trashed = null;
    this.emit('added', id);
    this._save();
    if (e.item.status === 'done') this._saveHistory();
    if (wasLive) {
      void Promise.resolve(e.run).then(() => {
        if (!e.trashed && e.item.status === 'paused') this.resume(id, { scheduled: e.item.scheduled });
      });
    }
    return true;
  }

  /** The finished file of a removed download that is to be deleted with it. */
  trashedFile(id: string): string | null {
    const e = this._entries.get(id);
    return e?.trashed?.deleteFile && e.item.status === 'done' ? e.item.path : null;
  }

  /** Forget a removed download and delete its partial file. */
  async purge(id: string): Promise<void> {
    const e = this._entries.get(id);
    if (!e?.trashed) return;
    if (e.item.status !== 'done') await this._deletePartial(e);
    this._entries.delete(id);
    this._unindex(e);
    this._save();
    if (e.item.status === 'done') this._saveHistory();
  }

  private async _deletePartial(e: Entry): Promise<void> {
    this._dropOpened(e);
    await e.download?.cancel(true);
    await e.run;
    if (e.item.partPath) await removePartial(e.item.partPath);
  }

  // -------------------------------------------------------------------- end

  /** Resolves when nothing is queued or running. */
  whenIdle(): Promise<void> {
    const busy = () => this._running.size > 0 || [...this.values()].some((i) => i.status === 'queued');
    if (!busy()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const check = () => {
        if (busy()) return;
        this.off('changed', check);
        this.off('settled', check);
        this.off('removed', check);
        resolve();
      };
      this.on('changed', check);
      this.on('settled', check);
      this.on('removed', check);
    });
  }

  /** Stop everything cleanly and write the files. What was running is in `interrupted` on the next start. */
  async close(): Promise<void> {
    if (!this._closing) {
      this._closing = true;
      if (this._wake) clearTimeout(this._wake);
      for (const e of this._entries.values()) {
        e.live = !e.trashed && isLive(e.item.status);
        this._dropOpened(e);
        e.hash?.abort();
      }
      await Promise.all([...this._running].map((e) => e.download?.pause()));
      this._save();
    }
    await this.flush();
  }

  /** Write the files now. Resolves when they are on disk. */
  async flush(): Promise<void> {
    await this._history?.flush();
    await this._file?.flush();
  }

  // --------------------------------------------------------------- internals

  private _need(id: string): Entry {
    const e = this._entries.get(id);
    if (!e || e.trashed) throw new Error(`Unknown download id: ${id}`);
    return e;
  }

  private _insert(item: QueueItem): Entry {
    if (item.order <= 0) item.order = this._nextOrder;
    this._nextOrder = Math.max(this._nextOrder, item.order + 1);
    const e: Entry = {
      item,
      headers: undefined,
      limiter: new Limiter(item.speedLimitKiBps * 1024),
      opened: undefined,
      expected: undefined,
      download: null,
      run: null,
      waitingSince: 0,
      live: false,
      hash: null,
      trashed: null,
    };
    this._entries.set(item.id, e);
    this._index(e);
    return e;
  }

  private _index(e: Entry): void {
    const ids = this._byUrl.get(e.item.url);
    if (ids) ids.add(e.item.id);
    else this._byUrl.set(e.item.url, new Set([e.item.id]));
  }

  private _unindex(e: Entry): void {
    const ids = this._byUrl.get(e.item.url);
    ids?.delete(e.item.id);
    if (ids?.size === 0) this._byUrl.delete(e.item.url);
  }

  private _dropOpened(e: Entry): void {
    e.opened?.res.body.destroy();
    e.opened = undefined;
  }

  private _forgetProgress(e: Entry): void {
    Object.assign(e.item, { partPath: null, downloaded: 0, size: null, speed: 0, eta: null, resumable: null, retryAt: null, warnings: [] } satisfies Partial<QueueItem>);
  }

  private _changed(e: Entry): void {
    if (!e.trashed) this.emit('changed', e.item.id);
    this._save();
  }

  private _setStatus(e: Entry, status: QueueStatus): void {
    e.item.status = status;
    this._changed(e);
  }

  /** Start what fits, a moment later: many changes in one go are looked at once. */
  private _schedule(): void {
    if (this._due || this._closing) return;
    this._due = true;
    queueMicrotask(() => {
      this._due = false;
      if (!this._closing) this._fill();
    });
  }

  private _fill(): void {
    const now = Date.now();
    let wakeAt = Infinity;
    let waiting = 0;
    let slots = this._max - this._running.size;
    for (const e of this._running) {
      if (e.item.status !== 'waiting') continue;
      const until = e.waitingSince + WAITING_HOLDS_SLOT_MS;
      if (until > now) wakeAt = Math.min(wakeAt, until);
      else if (++waiting <= this._max) slots++;
    }
    const ready: Entry[] = [];
    for (const e of this._entries.values()) {
      if (e.item.status !== 'queued' || e.trashed || e.run) continue;
      const at = e.item.startAt ? Date.parse(e.item.startAt) : 0;
      if (at > now) wakeAt = Math.min(wakeAt, at);
      else ready.push(e);
    }
    if (slots > 0) {
      ready.sort((a, b) => RANK[a.item.priority] - RANK[b.item.priority] || a.item.order - b.item.order);
      for (const e of ready.slice(0, slots)) this._launch(e);
    }
    if (this._wake) clearTimeout(this._wake);
    this._wake = wakeAt === Infinity ? null : setTimeout(() => this._schedule(), Math.min(MAX_TIMER_MS, wakeAt - now + 5));
  }

  private _launch(e: Entry): void {
    const { item } = e;
    const id = item.id;
    const d = new Download({
      ...this._opts.engine,
      url: item.url,
      dir: item.dir,
      fileName: item.fileName ?? undefined,
      partPath: item.partPath ?? undefined,
      connections: item.connections,
      headers: e.headers,
      limiters: [this.limiter, e.limiter],
      expectedSha256: item.expectedSha256 ?? undefined,
      expected: e.expected,
      opened: e.opened,
      hosts: this.hosts,
      isOnline: this._opts.isOnline,
    });
    e.opened = undefined;
    e.download = d;
    this._running.add(e);
    item.warnings = [];
    item.startAt = null;
    d.on('state', (s: DownloadState) => {
      if (d.fileName) item.name = d.fileName;
      if (d.resumable !== null) item.resumable = d.resumable;
      if (s === 'waiting') {
        if (item.status !== 'waiting') {
          e.waitingSince = Date.now();
          this._schedule(); // sets the alarm for giving the slot away
        }
        item.errorCode = d.waiting?.code ?? null;
        item.error = d.waiting?.message ?? null;
        item.retryAt = d.waiting ? new Date(d.waiting.retryAt).toISOString() : null;
      } else {
        item.retryAt = null;
        if (s !== 'error') item.errorCode = item.error = null;
      }
      if (s !== 'downloading') {
        item.speed = 0;
        item.eta = null;
      }
      this._setStatus(e, s);
    });
    d.on('progress', (p: ProgressInfo) => {
      item.downloaded = p.downloaded;
      item.size = p.size;
      item.speed = item.status === 'downloading' ? p.speed : 0;
      item.eta = item.status === 'downloading' ? p.eta : null;
      if (!e.trashed) this.emit('progress', id, p);
    });
    d.on('part', (p: string) => {
      item.partPath = p;
      this._save();
    });
    d.on('hashing', (f: number) => {
      item.hashing = f;
      if (!e.trashed) this.emit('changed', id);
    });
    d.on('warning', (w: WarningInfo) => {
      if (!item.warnings.includes(w.code)) item.warnings.push(w.code);
      this._changed(e);
    });
    d.on('done', (info: DoneInfo) => {
      Object.assign(item, {
        path: info.path, name: path.basename(info.path), downloaded: info.size, size: info.size, sha256: info.sha256, partPath: null,
        finishedAt: new Date().toISOString(), hashing: null, scheduled: false,
      } satisfies Partial<QueueItem>);
      this._fresh.add(id);
      this._saveHistory();
      this._changed(e);
      if (!e.trashed) this.emit('done', id);
    });
    d.on('error', (err: DownloadError) => {
      item.errorCode = err.code;
      item.error = err.message;
      if (err.code === 'hash') item.partPath = null; // the damaged file was deleted
      this._changed(e);
      if (!e.trashed) this.emit('failed', id, err);
    });
    e.run = d.start().then(() => {
      e.download = null;
      e.run = null;
      item.speed = 0;
      item.hashing = null;
      this._running.delete(e);
      this._changed(e);
      this.emit('settled', id);
      this._schedule();
    });
  }

  // ------------------------------------------------------------------- disk

  private _save(): void {
    this._file?.save(() => {
      const items = [];
      for (const e of this._entries.values()) if (e.item.status !== 'done' || this._fresh.has(e.item.id)) items.push(this._record(e));
      return JSON.stringify({ version: 2, hosts: this.hosts.save(), items });
    });
  }

  private _saveHistory(): void {
    this._history?.save(() => {
      const items = [];
      for (const e of this._entries.values()) if (e.item.status === 'done') items.push(this._record(e));
      this._beingSaved = [...this._fresh];
      return JSON.stringify({ version: 2, items });
    });
  }

  private _record(e: Entry): Record<string, unknown> {
    const { speed, eta, retryAt, hashing, warnings, ...rest } = e.item;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) if (v !== null && v !== false && v !== 0) out[k] = v;
    if (e.live) out.live = true;
    if (e.trashed) out.trashed = e.trashed.deleteFile ? 'file' : 'row';
    return out;
  }

  /** Returns true when the backup copy had to be used. */
  private _load(): boolean {
    const queue = (this._file as JsonFile).load();
    const history = (this._history as JsonFile).load();
    const byId = new Map<string, Record<string, unknown>>();
    const old = (queue.value as { version?: unknown } | null)?.version === 1;
    for (const source of [history.value, queue.value] as ({ items?: unknown } | null)[]) {
      if (!Array.isArray(source?.items)) continue;
      for (const raw of source.items as Record<string, unknown>[]) if (raw && typeof raw.id === 'string') byId.set(raw.id, raw);
    }
    this.hosts.load((queue.value as { hosts?: unknown } | null)?.hosts);
    let moved = false;
    for (const raw of byId.values()) {
      const loaded = readItem(raw, old);
      if (!loaded) continue;
      const { item, live, trashed } = loaded;
      const e = this._insert(item);
      if (trashed) {
        e.trashed = { deleteFile: trashed === 'file', wasLive: false };
        this.leftovers.push({ id: item.id, path: item.path, deleteFile: trashed === 'file' });
      } else if (live) this.interrupted.push(item.id);
      if (item.status === 'done') moved = true;
    }
    if (moved) this._saveHistory();
    return queue.restored || history.restored;
  }
}

function blankItem(id: string, url: string, dir: string): QueueItem {
  return {
    id, url, dir, fileName: null, name: null, connections: 8, expectedSha256: null, hadHeaders: false, status: 'queued', createdAt: new Date().toISOString(),
    finishedAt: null, downloaded: 0, size: null, speed: 0, eta: null, path: null, partPath: null, errorCode: null, error: null, retryAt: null, resumable: null,
    sha256: null, hashing: null, speedLimitKiBps: 0, priority: 'normal', order: 0, startAt: null, held: false, scheduled: false, warnings: [],
  };
}

/** Only the engine's own kind of file, in the download's own folder, may ever be deleted as "partial data". */
function safePart(part: string, dir: string): boolean {
  return part.endsWith('.part') && path.dirname(path.resolve(part)) === path.resolve(dir);
}

/** Version 1 did not say which partial file belongs to a download: look for the one with its link. */
function findOldPart(dir: string, name: string, url: string): string | null {
  const part = path.join(dir, name + '.part');
  try {
    return (JSON.parse(fs.readFileSync(sidecarPathOf(part), 'utf8')) as { url?: unknown }).url === url ? part : null;
  } catch {
    return null;
  }
}

function readItem(raw: Record<string, unknown>, old: boolean): { item: QueueItem; live: boolean; trashed: unknown } | null {
  const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
  if (typeof raw.id !== 'string' || typeof raw.url !== 'string' || typeof raw.dir !== 'string') return null;
  let url: string;
  try {
    url = parseHttpUrl(splitCredentials(raw.url).url).href;
  } catch {
    return null;
  }
  const status = raw.status as QueueStatus;
  const live = raw.live === true || isLive(status);
  const kept: QueueStatus = ['done', 'error', 'cancelled'].includes(status) ? status : 'paused';
  const name = text(raw.name) ?? text(raw.fileName);
  let partPath = text(raw.partPath);
  if (partPath && !safePart(partPath, raw.dir)) partPath = null;
  if (!partPath && old && name && kept !== 'done') partPath = findOldPart(raw.dir, name, raw.url);
  const code = text(raw.errorCode) as ErrorCode | null;
  const error = kept === 'error' ? text(raw.error) : null;
  const item: QueueItem = {
    ...blankItem(raw.id, url, raw.dir),
    fileName: text(raw.fileName),
    name,
    connections: Math.min(32, Math.max(1, count(raw.connections) ?? 8)),
    expectedSha256: text(raw.expectedSha256),
    hadHeaders: raw.hadHeaders === true,
    status: kept,
    createdAt: text(raw.createdAt) ?? new Date().toISOString(),
    finishedAt: text(raw.finishedAt) ?? (kept === 'done' ? text(raw.createdAt) : null),
    downloaded: count(raw.downloaded) ?? 0,
    size: count(raw.size),
    path: text(raw.path),
    partPath,
    errorCode: kept === 'error' ? (code && ERROR_CODES.includes(code) ? code : 'unknown') : null,
    error,
    resumable: typeof raw.resumable === 'boolean' ? raw.resumable : null,
    sha256: text(raw.sha256),
    speedLimitKiBps: count(raw.speedLimitKiBps) ?? 0,
    priority: raw.priority === 'high' || raw.priority === 'low' ? raw.priority : 'normal',
    order: count(raw.order) ?? 0,
    startAt: text(raw.startAt),
    held: raw.held === true && kept === 'paused',
    scheduled: raw.scheduled === true,
  };
  return { item, live, trashed: raw.trashed };
}
