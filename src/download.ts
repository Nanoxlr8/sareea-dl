import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable } from 'node:stream';
import type { FileHandle } from 'node:fs/promises';
import type { ErrorCode, WarningCode } from './errors.ts';
import { diskError, DownloadError, httpGet, HttpStatusError, mergeHeaders, parseHttpUrl, parseRetryAfter, problemOf, splitCredentials, TransientError } from './http.ts';
import type { Problem } from './http.ts';
import { isHtmlMime, numberedName, promisesFile, sanitizeFileName, uniqueName } from './filename.ts';
import { LOCK_CODES, patiently } from './files.ts';
import { sha256File } from './hash.ts';
import { HostLimits } from './hosts.ts';
import { describeResponse, mismatchOf, openFirst } from './probe.ts';
import type { Expectation, OpenedResponse } from './probe.ts';
import { downloadedBytes, growInto, joinFinished, KiB, MiB, remaining, stealWork, takeNext, validateSegments } from './segments.ts';
import type { Runner, Segment } from './segments.ts';
import type { Limiter } from './throttle.ts';

export type DownloadState = 'idle' | 'probing' | 'downloading' | 'waiting' | 'verifying' | 'paused' | 'done' | 'error' | 'cancelled';

export interface DownloadOptions {
  url: string;
  dir: string;
  /** Overrides the name suggested by the server. */
  fileName?: string;
  /** Partial file of an earlier run. Its progress record is used even if the link is a new one. */
  partPath?: string;
  /** Parallel connections, 1..32. Default 8. */
  connections?: number;
  /** Extra request headers (Cookie, Referer, User-Agent, ...). Values are never logged or persisted. */
  headers?: Record<string, string>;
  /** Speed limiters; every one of them applies. */
  limiters?: Limiter[];
  /** Hex SHA-256 the finished file must match. Without it the file is not hashed. */
  expectedSha256?: string;
  /** What is already known about the file (from the browser, for example). */
  expected?: Expectation;
  /** An unread response for this link (from checking it first), used as the first connection. */
  opened?: OpenedResponse;
  /** Connection limits learned per server; share one between downloads. */
  hosts?: HostLimits;
  /** False while the PC has no network at all. */
  isOnline?: () => boolean;
  /** Before a speed is known, do not split work smaller than this. Default 1 MiB. */
  stealMinSize?: number;
  /** Smallest piece handed to a connection. Default 256 KiB. */
  minSegmentSize?: number;
  /** Failed attempts before giving up on a server that never delivered anything. Default 6. */
  maxTries?: number;
  /** First retry delay (doubles each time, up to 60 s). Default 500 ms. */
  retryBaseDelayMs?: number;
  /** Abort an attempt after this long without data. Default 30000 ms. */
  idleTimeoutMs?: number;
  /** How often written data is forced to the disk and the progress recorded. Default 5000 ms. */
  checkpointMs?: number;
}

export interface SegmentInfo extends Segment {
  active: boolean;
}

export interface ProgressInfo {
  downloaded: number;
  size: number | null;
  /** Smoothed bytes per second. */
  speed: number;
  /** Seconds, or null if unknown. */
  eta: number | null;
  segments: SegmentInfo[];
}

export interface DoneInfo {
  path: string;
  /** Only when a hash was asked for. */
  sha256: string | null;
  size: number;
}

export interface WarningInfo {
  code: WarningCode;
}

/** Progress record next to the partial file, "<name>.sareea.json". */
interface Sidecar {
  version: 1;
  url: string;
  fileName: string;
  size: number | null;
  etag: string | null;
  lastModified: string | null;
  mime?: string | null;
  resumable: boolean;
  segments: Segment[];
  downloaded: number;
  updatedAt: string;
}

type SidecarRead = { kind: 'none' } | { kind: 'corrupt' } | { kind: 'ok'; data: Sidecar };

/** One connection. */
interface Conn {
  segment: Segment | null;
  attempt: AbortController | null;
  /** This attempt has delivered data. */
  delivering: boolean;
  /** It has delivered data at some time. */
  served: boolean;
  refusals: number;
  bytes: number;
  lastBytes: number;
  speed: number | null;
  since: number;
  lastDataAt: number;
}

const UNKNOWN_END = Number.MAX_SAFE_INTEGER;
const PIECE_MIN = 4 * MiB;
const PIECE_MAX = 64 * MiB;
/** A piece should keep a connection busy for about this long. */
const PIECE_SECONDS = 4;
const STALLED_MS = 5000;
const SERVER_PATIENCE_MS = 30 * 60_000;
const COMPARE_BYTES = 64 * KiB;
const SPARE_DISK = 16 * MiB;
const MAX_NUMBERED = 1000;

const activeParts = new Set<string>();
let renameChain: Promise<unknown> = Promise.resolve();

function withRenameLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = renameChain.then(fn, fn);
  renameChain = run.catch(() => undefined);
  return run;
}

export const sidecarPathOf = (partPath: string): string => partPath.replace(/\.part$/, '') + '.sareea.json';

async function readSidecar(file: string): Promise<SidecarRead> {
  let text: string;
  try {
    text = await patiently(() => fs.promises.readFile(file, 'utf8'));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (code === 'ENOENT') return { kind: 'none' };
    // Unreadable is not the same as damaged: stop here and leave the partial data alone.
    throw new DownloadError(LOCK_CODES.has(code) ? 'fileLocked' : 'folder', `Cannot read the progress file: ${(e as Error).message}`);
  }
  try {
    const d = JSON.parse(text) as Sidecar;
    if (d && d.version === 1 && typeof d.url === 'string' && Array.isArray(d.segments)) return { kind: 'ok', data: d };
  } catch {
    /* damaged */
  }
  return { kind: 'corrupt' };
}

async function sizeOnDisk(file: string): Promise<number | null> {
  try {
    return (await fs.promises.stat(file)).size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw diskError(e);
  }
}

/** Where an earlier run of this partial file stopped, so a new link can be opened at the right place. */
export async function readPartial(partPath: string): Promise<{ size: number | null; mime: string | null; from: number } | null> {
  const sc = await readSidecar(sidecarPathOf(partPath));
  if (sc.kind !== 'ok') return null;
  const d = sc.data;
  if (d.size === null || !validateSegments(d.segments, d.size) || (await sizeOnDisk(partPath)) !== d.size) return { size: d.size, mime: d.mime ?? null, from: 0 };
  return { size: d.size, mime: d.mime ?? null, from: d.segments.find((s) => remaining(s) > 0)?.pos ?? 0 };
}

/** Delete a partial file and its progress record. */
export async function removePartial(partPath: string): Promise<void> {
  const side = sidecarPathOf(partPath);
  for (const f of [partPath, side, side + '.tmp']) await patiently(() => fs.promises.rm(f, { force: true })).catch(() => undefined);
}

const strongTag = (tag: string | null): string | null => (tag ? tag.replace(/^W\//, '') : null);

/**
 * One file download. The first request is a plain GET that is both the probe and the first connection. Further
 * connections fetch pieces in file order into "<name>.part"; what is safely on disk is recorded in
 * "<name>.sareea.json"; at the end the file is renamed.
 *
 * It does not give up on a network or server outage: the state becomes 'waiting' and it tries again. Partial data is
 * never thrown away by itself: if the file on the server is another one, the download stops with 'changed', 'webPage'
 * or 'expired' and the caller decides (new link, or start over).
 *
 * Events: 'state' (DownloadState), 'progress' (ProgressInfo), 'warning' ({code}), 'part' (path), 'hashing' (0..1),
 * 'done' ({path, sha256, size}), 'error' (DownloadError; only emitted if a listener exists).
 */
export class Download extends EventEmitter {
  readonly url: string;
  readonly dir: string;
  state: DownloadState = 'idle';
  error: DownloadError | null = null;
  /** What it is waiting for while the state is 'waiting'. */
  waiting: { code: ErrorCode; message: string; retryAt: number } | null = null;
  /** Final path once done. */
  path: string | null = null;
  sha256: string | null = null;
  /** 'multi' = ranged parallel download, 'single' = one plain connection (no resume). */
  mode: 'multi' | 'single' | null = null;
  speed = 0;
  /** Network counters for this object's lifetime. bytesFetched = bytes read from sockets. */
  stats = { bytesFetched: 0, requests: 0 };

  private readonly opts: DownloadOptions;
  private readonly headers: Record<string, string>;
  private readonly expectedSha256: string | null;
  private readonly host: string;
  private readonly hosts: HostLimits;
  private readonly maxTries: number;
  private readonly retryBaseDelayMs: number;
  private readonly idleTimeoutMs: number;
  private readonly stealMinSize: number;
  private readonly minSegmentSize: number;
  private readonly checkpointMs: number;

  private _run: Promise<DownloadState> | null = null;
  private _stopReason: 'pause' | 'cancel' | null = null;
  private _deleteOnCancel = false;
  private _abort = new AbortController();
  private _failure: DownloadError | null = null;
  private readonly _wakers = new Set<() => void>();

  private _opened: OpenedResponse | null;
  private _size: number | null = null;
  private _mime: string | null = null;
  private _etag: string | null = null;
  private _lastModified: string | null = null;
  /** ETags known to stand for this very file (a load balancer may use several). */
  private readonly _versions = new Set<string>();
  private readonly _comparing = new Map<string, Promise<void>>();
  /** The disk already holds data from another run or link that this server has not vouched for yet. */
  private _unproven = false;
  private _randomTags = false;
  private _ranges: 'yes' | 'maybe' | 'no' = 'no';
  private _encoded = false;
  /** Where redirects ended last time, to save the detour for every piece. */
  private _direct: { url: string; headers: Record<string, string> } | null = null;

  private _baseName = '';
  private _partPath: string | null = null;
  private _fh: FileHandle | null = null;
  private _segments: Segment[] = [];
  private _busy = new Set<Segment>();
  private _inflight = new Map<Segment, number>();
  private _downloaded = 0;
  private _conns = new Set<Conn>();
  private _idle: (() => void) | null = null;

  private _failures = 0;
  private _troubleSince = 0;
  private _everServed = false;

  private _dirty = false;
  private _saving: Promise<void> | null = null;
  private _checkpointAt = 0;
  private _timer: NodeJS.Timeout | null = null;
  private _lastTickAt = 0;
  private _lastTickBytes = 0;

  constructor(options: DownloadOptions) {
    super();
    if (!options.dir) throw new Error('dir is required');
    const link = splitCredentials(options.url);
    this.opts = options;
    this.url = link.url;
    this.host = parseHttpUrl(link.url).origin;
    this.dir = path.resolve(options.dir);
    this.headers = mergeHeaders(link.authorization ? { authorization: link.authorization } : undefined, options.headers);
    this.hosts = options.hosts ?? new HostLimits();
    this._opened = options.opened ?? null;
    if (options.expectedSha256 !== undefined) {
      const hex = options.expectedSha256.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('expectedSha256 must be 64 hex characters');
      this.expectedSha256 = hex;
    } else {
      this.expectedSha256 = null;
    }
    this.maxTries = Math.max(1, options.maxTries ?? 6);
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 30000;
    this.stealMinSize = options.stealMinSize ?? MiB;
    this.minSegmentSize = options.minSegmentSize ?? 256 * KiB;
    this.checkpointMs = options.checkpointMs ?? 5000;
  }

  // ---------------------------------------------------------------- public API

  /** Sanitised target file name once the server has answered (before any "(1)" numbering), else null. */
  get fileName(): string | null {
    return this._baseName || null;
  }

  /** Path of the .part file once known. */
  get partPath(): string | null {
    return this._partPath;
  }

  /** Can a pause be continued later? null until the server has answered. */
  get resumable(): boolean | null {
    return this.mode === null ? null : this.mode === 'multi';
  }

  /**
   * Start, or continue from the progress record. The promise resolves with the final state when this
   * run ends (done, paused, error or cancelled); it never rejects. Errors go to the 'error' event.
   */
  start(): Promise<DownloadState> {
    if (this._run) return this._run;
    if (this.state === 'done') return Promise.resolve('done');
    this._stopReason = null;
    this._deleteOnCancel = false;
    const p = Promise.resolve()
      .then(() => this._runInner())
      .finally(() => {
        this._run = null;
      });
    this._run = p;
    return p;
  }

  /** Stop all connections, record the progress. Resolves once paused. Call start() to continue. */
  async pause(): Promise<void> {
    const run = this._run;
    if (!run) return;
    if (!this._stopReason) this._stop('pause');
    await run;
  }

  /** Stop and mark cancelled. With deleteFiles the partial file and its record are removed. */
  async cancel(deleteFiles = false): Promise<void> {
    const run = this._run;
    if (!run) {
      if (deleteFiles && this._partPath) await removePartial(this._partPath);
      if (this.state !== 'done' && this.state !== 'cancelled') this._setState('cancelled');
      return;
    }
    this._deleteOnCancel = this._deleteOnCancel || deleteFiles;
    this._stop('cancel');
    await run;
  }

  /** The network is back (or the PC woke up): try again now instead of waiting for the timer. */
  retryNow(): void {
    for (const wake of [...this._wakers]) wake();
  }

  getProgress(): ProgressInfo {
    const size = this._size;
    const eta = size !== null && this.speed > 1 ? Math.max(0, (size - this._downloaded) / this.speed) : null;
    return {
      downloaded: this._downloaded,
      size,
      speed: this.speed,
      eta,
      segments: size === null ? [] : this._segments.map((s) => ({ start: s.start, end: s.end, pos: s.pos, active: this._busy.has(s) })),
    };
  }

  // ------------------------------------------------------------------ run

  private _setState(s: DownloadState): void {
    if (this.state === s && s !== 'waiting') return;
    this.state = s;
    if (s !== 'waiting') this.waiting = null;
    this.emit('state', s);
  }

  private _stop(reason: 'pause' | 'cancel' | 'fail'): void {
    if (reason !== 'fail') this._stopReason = reason;
    this._abort.abort();
    for (const c of this._conns) c.attempt?.abort();
    this.retryNow();
  }

  private _fail(e: unknown): void {
    if (this._failure || this._stopReason) return;
    const p = problemOf(e);
    this._failure = e instanceof DownloadError ? e : new DownloadError(p.code, p.message);
    this._stop('fail');
  }

  private _sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (this._abort.signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        this._wakers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this._wakers.add(done);
    });
  }

  private async _runInner(): Promise<DownloadState> {
    this._abort = new AbortController();
    this._failure = null;
    this._failures = 0;
    this._everServed = false;
    this._segments = [];
    this._busy.clear();
    this._inflight.clear();
    this._conns.clear();
    this._comparing.clear();
    this._versions.clear();
    this._direct = null;
    this._downloaded = 0;
    this._dirty = false;
    this.speed = 0;
    this.error = null;
    if (this._stopReason) this._abort.abort();
    this._setState('probing');
    try {
      const first = await this._begin();
      if (first && !this._stopReason) {
        this._setState('downloading');
        this._startTimers();
        await this._transfer(first);
      }
      if (this._stopReason) return await this._finishStopped();
      if (this._failure) throw this._failure;
      return (await this._finalize()) ? 'done' : await this._finishStopped();
    } catch (e) {
      if (this._stopReason) return await this._finishStopped();
      const p = problemOf(e);
      this.error = e instanceof DownloadError ? e : new DownloadError(p.code, p.message);
      this._stopTimers();
      this.speed = 0;
      await this._checkpoint();
      this._setState('error');
      if (this.listenerCount('error') > 0) this.emit('error', this.error);
      return 'error';
    } finally {
      this._stopTimers();
      this._opened?.res.body.destroy();
      this._opened = null;
      const fh = this._fh;
      this._fh = null;
      await fh?.close().catch(() => undefined);
      if (this._partPath) activeParts.delete(this._partPath);
    }
  }

  private async _finishStopped(): Promise<DownloadState> {
    this._stopTimers();
    this.speed = 0;
    if (this._stopReason === 'cancel' && this._deleteOnCancel) {
      await this._saving;
      const fh = this._fh;
      this._fh = null;
      await fh?.close().catch(() => undefined);
      if (this._partPath) await removePartial(this._partPath);
    } else {
      await this._checkpoint();
    }
    const state = this._stopReason === 'cancel' ? 'cancelled' : 'paused';
    this._setState(state);
    return state;
  }

  // ------------------------------------------------------------- waiting

  private _backoff(attempt: number, retryAfterMs: number | null = null): number {
    if (retryAfterMs !== null) return Math.max(retryAfterMs, this.retryBaseDelayMs);
    return Math.min(60_000, this.retryBaseDelayMs * 2 ** Math.min(20, attempt - 1)) * (0.8 + Math.random() * 0.4);
  }

  /**
   * Nothing works at the moment. Either this is final (throws), or wait a little in the state 'waiting' and return to
   * try again. Without a network it waits for as long as it takes; a server that never gave us anything gets a few
   * tries; one that already delivered data is waited for, half an hour at most if it keeps answering with errors.
   */
  private async _trouble(p: Problem): Promise<void> {
    if (p.kind === 'fatal') throw new DownloadError(p.code, p.message);
    if (this._failures++ === 0) this._troubleSince = Date.now();
    if (p.kind === 'refused') {
      // A link that worked a moment ago may only be busy with our own closing connections.
      if (!this._everServed || this._failures >= 3) throw new DownloadError(p.code === 'forbidden' && this._downloaded > 0 ? 'expired' : p.code, p.message);
    } else if (this._downloaded === 0 && !this._everServed) {
      const offline = p.code !== 'server' && this.opts.isOnline?.() === false;
      if (!offline && this._failures >= this.maxTries) throw new DownloadError(p.code, p.message);
    } else if (p.code === 'server' && Date.now() - this._troubleSince > SERVER_PATIENCE_MS) {
      throw new DownloadError(p.code, p.message);
    }
    const ms = this._backoff(this._failures, p.retryAfterMs);
    if (this._failures === 1 && p.retryAfterMs === null) return this._sleep(ms); // a hiccup is not worth telling
    this.waiting = { code: p.code, message: p.message, retryAt: Date.now() + ms };
    this.speed = 0;
    this._setState('waiting');
    await this._sleep(ms);
  }

  // ------------------------------------------------------------------ begin

  /** Finds earlier progress, opens the first response and the partial file. Null if stopped meanwhile. */
  private async _begin(): Promise<OpenedResponse | null> {
    try {
      await fs.promises.mkdir(this.dir, { recursive: true });
    } catch (e) {
      throw diskError(e);
    }
    let saved: Sidecar | null = null;
    const known = this._partPath ?? this.opts.partPath;
    if (known) {
      this._claimPart(known);
      const sc = await readSidecar(sidecarPathOf(known));
      if (sc.kind === 'ok') saved = sc.data;
    } else if (this.opts.fileName) {
      saved = await this._findPart(sanitizeFileName(this.opts.fileName));
    }

    for (;;) {
      let from = await this._restore(saved);
      if (this._segments.length > 0 && this._segments.every((s) => remaining(s) === 0)) from = 0; // complete already: only ask for the headers
      const first = await this._openFirst(from);
      if (!first) return null;
      const info = first.info;
      const problem = mismatchOf(info, this.url, {
        size: this.opts.expected?.size,
        mime: (saved?.mime ?? this.opts.expected?.mime) || null,
        fileName: saved && promisesFile(saved.fileName) ? saved.fileName : this.opts.fileName,
      });
      if (problem) {
        first.res.body.destroy();
        throw new DownloadError(problem, problem === 'webPage' ? 'The server sent a web page instead of the file' : 'The file on the server has another size');
      }
      if (!this._partPath) {
        const name = this.opts.fileName ? sanitizeFileName(this.opts.fileName) : info.fileName;
        saved = await this._findPart(name);
        if (saved && (await this._restore(saved)) > 0) {
          first.res.body.destroy(); // progress of an earlier run turned up: open again at the right place
          continue;
        }
      }
      if (!this._baseName) this._baseName = this.opts.fileName ? sanitizeFileName(this.opts.fileName) : info.fileName;
      if (this._stopReason) {
        first.res.body.destroy();
        return null;
      }
      await this._adopt(first, saved);
      return first;
    }
  }

  private _claimPart(part: string): void {
    if (activeParts.has(part)) throw new DownloadError('fileLocked', 'Another download is writing this file');
    activeParts.add(part);
    if (this._partPath === part) return; // continued after a pause
    this._partPath = part;
    this.emit('part', part);
  }

  /** Pick the partial file for a name: our own from an earlier run of the same link, or a free one. Never somebody else's. */
  private async _findPart(baseName: string): Promise<Sidecar | null> {
    this._baseName = baseName;
    for (let i = 0; i < MAX_NUMBERED; i++) {
      const part = path.join(this.dir, (i === 0 ? baseName : numberedName(baseName, i)) + '.part');
      if (activeParts.has(part)) continue;
      const sc = await readSidecar(sidecarPathOf(part));
      if (sc.kind === 'ok' ? sc.data.url !== this.url : sc.kind === 'corrupt' || (await sizeOnDisk(part)) !== null) continue;
      if (activeParts.has(part)) continue; // taken while we looked
      this._claimPart(part);
      return sc.kind === 'ok' ? sc.data : null;
    }
    throw new DownloadError('folder', `No free name for ${baseName} in the folder`);
  }

  /** Take over recorded progress if it fits the partial file. Returns the first missing byte (0 = start at the beginning). */
  private async _restore(saved: Sidecar | null): Promise<number> {
    this._segments = [];
    this._downloaded = 0;
    if (!saved) return 0;
    this._baseName = sanitizeFileName(saved.fileName);
    // Without ranges only the first byte can be asked for; the old bytes stay until new ones are written over them.
    if (saved.size === null || !saved.resumable) return 0;
    if (!validateSegments(saved.segments, saved.size) || (await sizeOnDisk(this._partPath as string)) !== saved.size) {
      this._warn('part-invalid');
      return 0;
    }
    this._size = saved.size;
    this._etag = saved.etag;
    this._lastModified = saved.lastModified;
    this._segments = saved.segments.map((s) => ({ start: s.start, end: s.end, pos: s.pos }));
    this._downloaded = downloadedBytes(this._segments);
    return this._segments.find((s) => remaining(s) > 0)?.pos ?? 0;
  }

  private async _openFirst(from: number): Promise<OpenedResponse | null> {
    for (let plain200 = 0; ; ) {
      if (this._stopReason) return null;
      const ready = this._opened;
      this._opened = null;
      if (ready && (ready.from !== from || ready.res.body.destroyed)) ready.res.body.destroy();
      else if (ready) return ready;
      try {
        this.stats.requests++;
        const o = await openFirst(this.url, this.headers, { from, signal: this._abort.signal });
        if (from > 0 && o.from !== from) {
          // A whole reply where a range was asked for. A web page gives itself away; otherwise ask once or twice more,
          // some server farms have a member that does not know ranges.
          const page = isHtmlMime(o.info.mime);
          o.res.body.destroy();
          if (page) return { ...o, from };
          if (++plain200 >= 3) throw new DownloadError('changed', 'The server no longer continues this file');
          await this._sleep(this._backoff(1));
          continue;
        }
        return o;
      } catch (e) {
        if (this._stopReason) return null;
        if (from > 0 && e instanceof HttpStatusError && e.status === 416) throw new DownloadError('changed', 'The file on the server is shorter than before');
        await this._trouble(problemOf(e));
      }
    }
  }

  /** The first response is accepted: remember what it says and open the partial file. */
  private async _adopt(first: OpenedResponse, saved: Sidecar | null): Promise<void> {
    const info = first.info;
    const resuming = this._downloaded > 0;
    if (resuming && info.size !== null && info.size !== this._size) {
      first.res.body.destroy();
      throw new DownloadError('changed', `The file on the server changed its size (${this._size} to ${info.size} bytes)`);
    }
    if (resuming) {
      if (this._etag) this._versions.add(strongTag(this._etag) as string);
      const known = this._etag && info.etag ? strongTag(this._etag) === strongTag(info.etag) : this._lastModified && info.lastModified ? this._lastModified === info.lastModified : false;
      this._unproven = !known;
    } else {
      this._unproven = false;
      this._size = info.size;
      this._etag = info.etag;
      this._lastModified = info.lastModified;
      if (info.etag) this._versions.add(strongTag(info.etag) as string);
      const end = info.size === null ? UNKNOWN_END : info.size - 1;
      this._segments = info.size === 0 ? [] : [{ start: 0, end, pos: 0 }];
    }
    this._mime = info.mime;
    this._encoded = first.encoding !== null;
    this._ranges = first.ranges;
    this._setDirect(first);
    this.mode = first.ranges === 'no' ? 'single' : 'multi';
    if (this.mode === 'single') this._warn('single-connection');

    const part = this._partPath as string;
    try {
      const onDisk = await sizeOnDisk(part);
      if (onDisk === null) await this._checkSpace(this._size);
      this._fh = await patiently(() => fs.promises.open(part, onDisk === null ? 'w+' : 'r+'));
      if (this._size !== null && onDisk !== this._size) await this._fh.truncate(this._size); // reserve the space
    } catch (e) {
      first.res.body.destroy();
      if (!resuming && this._downloaded === 0) await removePartial(part);
      throw diskError(e);
    }
    this._dirty = true;
    await this._checkpoint();
  }

  private async _checkSpace(size: number | null): Promise<void> {
    if (size === null) return;
    let free: number;
    try {
      const st = await fs.promises.statfs(this.dir);
      if (st.blocks === 0) return; // some network drives do not say
      free = st.bavail * st.bsize;
    } catch {
      return;
    }
    if (free < size + SPARE_DISK) throw new DownloadError('diskFull', `Not enough free space: ${size} bytes needed, ${free} free`);
  }

  private _warn(code: WarningCode): void {
    this.emit('warning', { code } satisfies WarningInfo);
  }

  private _setDirect(o: OpenedResponse): void {
    this._direct = o.res.finalUrl === this.url ? null : { url: o.res.finalUrl, headers: { ...o.res.sentHeaders } };
  }

  // -------------------------------------------------------- progress record

  /**
   * Force written data to the disk, then record it. The record only ever names bytes that were written before the
   * flush, so a power cut cannot leave a record that is ahead of the data.
   */
  private async _checkpoint(): Promise<void> {
    while (this._saving) await this._saving;
    const fh = this._fh;
    if (!fh || !this._partPath || !this._dirty) return;
    this._dirty = false;
    this._checkpointAt = Date.now();
    const segments = this._size === null || this._encoded ? [] : this._segments.map((s) => ({ start: s.start, end: s.end, pos: s.pos - (this._inflight.get(s) ?? 0) }));
    const record: Sidecar = {
      version: 1,
      url: this.url,
      fileName: this._baseName,
      size: this._size,
      etag: this._etag,
      lastModified: this._lastModified,
      mime: this._mime,
      resumable: this.mode === 'multi',
      segments,
      downloaded: downloadedBytes(segments),
      updatedAt: new Date().toISOString(),
    };
    const json = JSON.stringify(record);
    const target = sidecarPathOf(this._partPath);
    this._saving = (async () => {
      try {
        if (record.downloaded > 0) await fh.datasync();
        await fs.promises.writeFile(target + '.tmp', json);
        await patiently(() => fs.promises.rename(target + '.tmp', target));
      } catch (e) {
        this._dirty = true;
        // On a full disk there is no room for a second file, but the old record can still be overwritten.
        if ((e as NodeJS.ErrnoException).code === 'ENOSPC') await fs.promises.writeFile(target, json).catch(() => undefined);
      }
    })();
    await this._saving;
    this._saving = null;
  }

  // -------------------------------------------------------------------- timers

  private _startTimers(): void {
    this._stopTimers();
    this._checkpointAt = Date.now();
    this._lastTickAt = performance.now();
    this._lastTickBytes = this._downloaded;
    this._timer = setInterval(() => this._tick(), 250);
  }

  private _stopTimers(): void {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  private _tick(): void {
    const now = performance.now();
    const dt = (now - this._lastTickAt) / 1000;
    if (dt > 0) {
      const inst = Math.max(0, (this._downloaded - this._lastTickBytes) / dt);
      this.speed = this.speed === 0 ? inst : this.speed * 0.7 + inst * 0.3;
      if (this.speed < 1) this.speed = 0;
      for (const c of this._conns) {
        const v = (c.bytes - c.lastBytes) / dt;
        c.lastBytes = c.bytes;
        if (c.speed !== null) c.speed = c.speed * 0.7 + v * 0.3;
        else if (c.bytes > 0 && now - c.since > 1000) c.speed = (c.bytes * 1000) / (now - c.since);
      }
    }
    this._lastTickAt = now;
    this._lastTickBytes = this._downloaded;
    this.emit('progress', this.getProgress());
    this._grow();
    if (this._dirty && !this._saving && Date.now() - this._checkpointAt >= this.checkpointMs) void this._checkpoint();
  }

  // ------------------------------------------------------------------ transfer

  /** Resolves when every connection is closed: all bytes are there, or the run was stopped or failed. */
  private async _transfer(first: OpenedResponse): Promise<void> {
    if (this._segments.every((s) => remaining(s) === 0)) {
      first.res.body.destroy();
      return;
    }
    const idle = new Promise<void>((r) => (this._idle = r));
    const segment = this._segments.find((s) => remaining(s) > 0 && s.pos === first.from) ?? null;
    if (segment && this._ranges !== 'no') {
      // Until the server has proven that it can send a part, the first connection may have to read everything: keep the
      // test piece well ahead of it.
      const piece = this._ranges === 'maybe' ? Math.min(PIECE_MAX, Math.ceil(remaining(segment) / 2)) : this._pieceSize(null);
      takeNext(this._segments, { has: (s) => s !== segment }, piece);
    }
    this._spawn(segment, first);
    this._grow();
    await idle;
  }

  private _spawn(segment: Segment | null, opened: OpenedResponse | null): void {
    const c: Conn = { segment, attempt: null, delivering: false, served: false, refusals: 0, bytes: 0, lastBytes: 0, speed: null, since: performance.now(), lastDataAt: performance.now() };
    if (segment) this._busy.add(segment);
    this._conns.add(c);
    void this._work(c, opened).then(
      () => this._leave(c),
      (e: unknown) => {
        this._fail(e);
        this._leave(c);
      },
    );
  }

  private _leave(c: Conn): void {
    if (c.segment) this._busy.delete(c.segment);
    this._conns.delete(c);
    if (this._conns.size > 0) return;
    if (!this._abort.signal.aborted && this._segments.some((s) => remaining(s) > 0)) return this._spawn(null, null); // work came back after everyone had left
    this._idle?.();
  }

  /** Open more connections if the server allows it and there is work for them. */
  private _grow(): void {
    if (this._ranges === 'no' || this._abort.signal.aborted || this.state !== 'downloading') return;
    if (this._ranges === 'maybe' && this._conns.size > 1) return; // one test connection until ranges are proven
    while (this._conns.size < this._allowed()) {
      const segment = this._claim(null);
      if (!segment) return;
      this._spawn(segment, null);
      if (this._ranges === 'maybe') return;
    }
  }

  private _allowed(): number {
    return this.hosts.allowed(this.host, this._conns.size, Math.min(32, Math.max(1, Math.floor(this.opts.connections ?? 8))));
  }

  /** Big enough to be worth a request, small enough to stay near the front of the file and to share the rest fairly. */
  private _pieceSize(c: Conn | null): number {
    const bySpeed = Math.min(PIECE_MAX, Math.max(PIECE_MIN, (c?.speed ?? this._averageSpeed() ?? 0) * PIECE_SECONDS));
    let open = 0;
    for (const s of this._segments) if (!this._busy.has(s)) open += remaining(s);
    const share = open / this._allowed();
    return Math.max(this.minSegmentSize, Math.min(bySpeed, Math.ceil(share)));
  }

  private _averageSpeed(): number | null {
    let sum = 0;
    let n = 0;
    for (const c of this._conns) {
      if (c.speed !== null && c.speed > 0) {
        sum += c.speed;
        n++;
      }
    }
    return n > 0 ? sum / n : null;
  }

  private _claim(c: Conn | null): Segment | null {
    joinFinished(this._segments, this._busy);
    let segment = takeNext(this._segments, this._busy, this._pieceSize(c));
    if (!segment && this._ranges === 'yes') {
      const now = performance.now();
      const others: (Runner & { conn: Conn })[] = [];
      for (const o of this._conns) if (o !== c && o.segment) others.push({ segment: o.segment, speed: o.speed, stalled: o.attempt !== null && now - o.lastDataAt > STALLED_MS && !this._limited(), conn: o });
      const taken = stealWork(this._segments, others, c?.speed ?? this._averageSpeed(), this.stealMinSize);
      if (taken) {
        segment = taken.segment;
        if (taken.all) (taken.from as Runner & { conn: Conn }).conn.attempt?.abort();
      }
    }
    if (segment) this._busy.add(segment);
    return segment;
  }

  private _limited(): boolean {
    return (this.opts.limiters ?? []).some((l) => l.limit > 0);
  }

  private _othersDeliver(c: Conn): boolean {
    for (const o of this._conns) if (o !== c && o.delivering) return true;
    return false;
  }

  /** One connection: fetch piece after piece until nothing is left. */
  private async _work(c: Conn, opened: OpenedResponse | null): Promise<void> {
    let ready = opened;
    while (!this._abort.signal.aborted) {
      if (c.segment && remaining(c.segment) === 0) {
        this._busy.delete(c.segment);
        c.segment = null;
      }
      c.segment ??= this._claim(c);
      if (!c.segment) break;
      const direct = this._direct;
      const before = c.bytes;
      try {
        await this._fetch(c, c.segment, ready);
        ready = null;
        if (this._abort.signal.aborted) return;
        c.refusals = 0;
      } catch (e) {
        ready = null;
        if (this._abort.signal.aborted) return;
        if (remaining(c.segment) === 0) continue; // another connection took the rest over
        if (e instanceof WholeReply && this._ranges !== 'yes') {
          this._busy.delete(c.segment); // the first connection reads on into it
          c.segment = null;
          this._loseRanges();
          return;
        }
        const p = problemOf(e);
        if (p.kind === 'fatal') throw e;
        if (direct && this._direct === direct && c.bytes === before) {
          this._direct = null; // the address behind the redirect may have expired: take the official way again
          continue;
        }
        if (!(await this._recover(c, p, c.bytes > before))) return;
      }
    }
    ready?.res.body.destroy();
  }

  /** After a failed request: false = this connection retires, true = try again (after waiting as needed). */
  private async _recover(c: Conn, p: Problem, gotData: boolean): Promise<boolean> {
    if (gotData) {
      c.refusals = 0;
      await this._sleep(Math.min(100, this.retryBaseDelayMs));
      return true;
    }
    if (this._othersDeliver(c)) {
      // The download is fine, only this connection is not wanted.
      if (c.served && ++c.refusals < 3) {
        await this._sleep(this._backoff(c.refusals + 1));
        return true;
      }
      if (this.hosts.limitOf(this.host) === null) this._warn('fewer-connections');
      this.hosts.refuses(this.host);
      return false;
    }
    if (this._conns.size > 1) return false; // leave one connection to find out what is wrong
    if (this._ranges === 'no' && this._downloaded > 0) this._rewind();
    await this._trouble(p);
    return true;
  }

  /** The server turned out not to know ranges: the first connection, which reads from the start, does it alone. */
  private _loseRanges(): void {
    this._ranges = 'no';
    if (this.mode !== 'single') {
      this.mode = 'single';
      this._warn('single-connection');
    }
  }

  /** Without ranges a broken connection means reading from the first byte again. The old bytes stay until they are written over. */
  private _rewind(): void {
    this._segments = [{ start: 0, end: this._size === null ? UNKNOWN_END : this._size - 1, pos: 0 }];
    this._downloaded = 0;
    this._dirty = true;
    for (const o of this._conns) o.segment = null;
    this._busy.clear();
  }

  /** One request for a segment, from its position to its end (or on into the free space behind it). */
  private async _fetch(c: Conn, segment: Segment, ready: OpenedResponse | null): Promise<void> {
    const attempt = new AbortController();
    c.attempt = attempt;
    c.delivering = false;
    c.lastDataAt = performance.now();
    this.hosts.enter(this.host);
    let stalled = false;
    let timer: NodeJS.Timeout | null = null;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        attempt.abort();
      }, this.idleTimeoutMs);
    };
    const disarm = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    let o: OpenedResponse | null = ready;
    const cutReady = () => o?.res.body.destroy();
    attempt.signal.addEventListener('abort', cutReady, { once: true });
    arm();
    try {
      if (!o) o = await this._request(segment, attempt.signal);
      if (o.encoding && !this._encoded) throw new DownloadError('changed', 'The server started to compress the file');
      await this._sameFile(o, attempt.signal);
      await this._pump(c, segment, o, attempt.signal, { arm, disarm });
      if (!attempt.signal.aborted && remaining(segment) > 0 && this._size !== null && o.to !== null && segment.pos <= o.to) {
        throw new TransientError('Connection closed before the piece was complete');
      }
    } catch (e) {
      if (stalled) throw new TransientError(`No data received for ${Math.round(this.idleTimeoutMs / 1000)} s`);
      throw e;
    } finally {
      disarm();
      attempt.signal.removeEventListener('abort', cutReady);
      o?.res.body.destroy();
      this.hosts.leave(this.host, c.delivering);
      c.delivering = false;
      c.attempt = null;
    }
  }

  private async _request(segment: Segment, signal: AbortSignal): Promise<OpenedResponse> {
    this.stats.requests++;
    const target = this._direct ?? { url: this.url, headers: this.headers };
    const from = segment.pos;
    const headers = this._ranges === 'no' ? target.headers : { ...target.headers, range: `bytes=${from}-${segment.end}` };
    const res = await httpGet(target.url, { headers, signal });
    try {
      if (res.status === 416) throw new DownloadError('changed', 'The server says the file is shorter than before');
      if (res.status !== 200 && res.status !== 206) throw new HttpStatusError(res.status, this.url, parseRetryAfter(res.headers['retry-after']));
      const o = describeResponse(this.url, res);
      const page = mismatchOf(o.info, this.url, { mime: this._mime, fileName: this._baseName });
      if (page) throw new DownloadError(page, 'The server sent a web page instead of the file');
      if (this._ranges !== 'no' && res.status === 200 && from > 0) throw new WholeReply();
      if (o.from !== from) throw new TransientError('The server sent another part of the file than the one asked for');
      if (o.info.size !== null && this._size !== null && o.info.size !== this._size) throw new DownloadError('changed', 'The file size on the server changed');
      this._setDirect(o);
      if (res.status === 206 && this._ranges === 'maybe') {
        this._ranges = 'yes';
        this._grow();
      }
      return o;
    } catch (e) {
      res.body.destroy();
      throw e;
    }
  }

  // ---------------------------------------------------------- is it the same file?

  /**
   * Different ETags alone prove nothing (servers behind a load balancer often have their own), and equal sizes do not
   * either. In doubt a stretch of the file that is already on disk is fetched again and compared.
   */
  private async _sameFile(o: OpenedResponse, signal: AbortSignal): Promise<void> {
    const tag = strongTag(o.info.etag);
    const newTag = !this._randomTags && tag !== null && this._versions.size > 0 && !this._versions.has(tag);
    if (!newTag && !this._unproven) {
      if (tag !== null) this._versions.add(tag);
      return;
    }
    const key = tag ?? '';
    let check = this._comparing.get(key);
    if (!check) {
      check = this._compare(tag, signal);
      this._comparing.set(key, check);
    }
    try {
      await check;
    } finally {
      this._comparing.delete(key);
    }
    this._unproven = false;
    if (tag !== null) this._versions.add(tag);
  }

  /** The end of the longest stretch that is surely on disk. */
  private _written(): { from: number; to: number } | null {
    let best: { from: number; to: number } | null = null;
    let longest = 4 * KiB - 1;
    for (const s of this._segments) {
      const done = s.pos - (this._inflight.get(s) ?? 0);
      if (done - s.start <= longest) continue;
      longest = done - s.start;
      best = { from: Math.max(s.start, done - COMPARE_BYTES), to: done - 1 };
    }
    return best;
  }

  private async _compare(tag: string | null, signal: AbortSignal): Promise<void> {
    let known = this._written();
    for (let i = 0; i < 50 && !known && !signal.aborted; i++) {
      await this._sleep(100);
      known = this._written();
    }
    if (!known) return; // next to nothing on disk that could be wrong
    const length = known.to - known.from + 1;
    const seen = new Set<string | null>([tag]);
    for (let i = 1; ; i++) {
      this.stats.requests++;
      const res = await httpGet(this.url, { headers: { ...this.headers, range: `bytes=${known.from}-${known.to}` }, signal });
      if (res.status !== 206) {
        res.body.destroy();
        if (res.status !== 200) throw new HttpStatusError(res.status, this.url, parseRetryAfter(res.headers['retry-after']));
        throw new TransientError('The server does not repeat a part of the file to check it');
      }
      const theirs = strongTag(res.headers.etag ?? null);
      if (theirs !== tag) {
        seen.add(theirs);
        this._randomTags = seen.size > 4 && seen.size === i + 1; // a new one every time: they mean nothing here
        if (!this._randomTags) {
          res.body.destroy(); // another member of the server farm answered: ask again
          if (i >= 8) throw new TransientError('The server keeps answering with different versions of the file');
          continue;
        }
      }
      const got: Buffer[] = [];
      for await (const chunk of res.body) got.push(chunk as Buffer);
      const remote = Buffer.concat(got);
      if (remote.length !== length) throw new TransientError('Connection closed before the piece was complete');
      const local = Buffer.alloc(length);
      try {
        await (this._fh as FileHandle).read(local, 0, length, known.from);
      } catch (e) {
        throw diskError(e);
      }
      if (!remote.equals(local)) throw new DownloadError('changed', 'The file on the server is not the one this download started with');
      return;
    }
  }

  // -------------------------------------------------------------------- write

  /** Copy a response body into the file. The end of the segment may move while we read: others take work over, or it grows. */
  private async _pump(c: Conn, segment: Segment, o: OpenedResponse, signal: AbortSignal, idle: { arm(): void; disarm(): void }): Promise<void> {
    const fh = this._fh as FileHandle;
    let body: Readable = o.res.body;
    if (o.encoding) {
      const unzip = o.encoding === 'br' ? createBrotliDecompress() : o.encoding === 'deflate' ? createInflate() : createGunzip();
      body.once('error', (e) => unzip.destroy(e));
      body = body.pipe(unzip);
    }
    for await (const data of body) {
      const chunk = data as Buffer;
      idle.disarm();
      this.stats.bytesFetched += chunk.length;
      for (const l of this.opts.limiters ?? []) await l.consume(chunk.length, signal);
      if (signal.aborted) return;
      this._delivers(c);
      let off = 0;
      while (off < chunk.length) {
        const room = segment.end - segment.pos + 1;
        if (room <= 0) {
          if (o.to !== null && o.to <= segment.end) return;
          if (!growInto(this._segments, segment, this._busy, this._ranges === 'yes' ? this._pieceSize(c) : UNKNOWN_END / 2)) return;
          continue;
        }
        const buf = off === 0 && chunk.length <= room ? chunk : chunk.subarray(off, off + room);
        off += buf.length;
        const offset = segment.pos;
        segment.pos += buf.length; // claim synchronously so others see an exact position
        this._downloaded += buf.length;
        this._inflight.set(segment, buf.length);
        try {
          let written = 0;
          while (written < buf.length) written += (await fh.write(buf, written, buf.length - written, offset + written)).bytesWritten;
        } catch (e) {
          segment.pos = offset;
          this._downloaded -= buf.length;
          throw diskError(e);
        } finally {
          this._inflight.delete(segment);
        }
        this._dirty = true;
        c.bytes += buf.length;
        c.lastDataAt = performance.now();
      }
      idle.arm();
    }
    if (this._size === null) {
      this._size = segment.pos;
      segment.end = segment.pos - 1;
      if (segment.pos === 0) this._segments = [];
    }
  }

  private _delivers(c: Conn): void {
    if (c.delivering) return;
    c.delivering = true;
    c.served = true;
    this._everServed = true;
    this._failures = 0;
    this.hosts.delivers(this.host);
    if (this.state === 'waiting') {
      this._setState('downloading');
      this._grow();
    }
  }

  // ------------------------------------------------------------------ finalize

  /** Check the size (and the hash, if one was given) and give the file its name. False if stopped while hashing. */
  private async _finalize(): Promise<boolean> {
    this._stopTimers();
    this.speed = 0;
    this._setState('verifying');
    this.emit('progress', this.getProgress());
    const part = this._partPath as string;
    const size = this._size as number;
    await this._saving;
    const fh = this._fh as FileHandle;
    try {
      await fh.truncate(size);
      await fh.sync();
    } catch (e) {
      throw diskError(e);
    }
    this._dirty = true;
    await this._checkpoint();
    this._fh = null;
    await fh.close();
    if (this.expectedSha256) {
      let hash: string;
      try {
        hash = await sha256File(part, { signal: this._abort.signal, onProgress: (f) => this.emit('hashing', f) });
      } catch (e) {
        if (this._stopReason) return false;
        throw diskError(e);
      }
      if (hash !== this.expectedSha256) {
        await removePartial(part);
        throw new DownloadError('hash', `SHA-256 mismatch: expected ${this.expectedSha256}, got ${hash}. The damaged file was deleted.`);
      }
      this.sha256 = hash;
    }
    if (this._stopReason) return false;
    this.path = await withRenameLock(async () => {
      const target = path.join(this.dir, uniqueName(this.dir, this._baseName));
      await patiently(() => fs.promises.rename(part, target), 20);
      return target;
    }).catch((e: unknown) => {
      throw diskError(e);
    });
    await patiently(() => fs.promises.rm(sidecarPathOf(part), { force: true })).catch(() => undefined);
    this._setState('done');
    this.emit('done', { path: this.path, sha256: this.sha256, size } satisfies DoneInfo);
    return true;
  }
}

/** A complete 200 reply where a range was asked for. */
class WholeReply extends TransientError {
  constructor() {
    super('The server sent the whole file instead of the part asked for');
    this.name = 'WholeReply';
  }
}
