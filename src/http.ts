import http from 'node:http';
import https from 'node:https';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { ErrorCode } from './errors.ts';

/** Marks an error as worth retrying (stall, truncated body, ...). */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransientError';
  }
}

export class HttpStatusError extends Error {
  status: number;
  retryAfterMs: number | null;
  constructor(status: number, url: string, retryAfterMs: number | null = null) {
    super(`HTTP ${status} from ${redactUrl(url)}`);
    this.name = 'HttpStatusError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** The error a download ends with: a code for the interface plus the technical text. */
export class DownloadError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'DownloadError';
    this.code = code;
  }
}

/** origin + path only: query strings and credentials often carry secrets. */
export function redactUrl(u: string): string {
  try {
    const x = new URL(u);
    return `${x.protocol}//${x.host}${x.pathname}`;
  } catch {
    return '<invalid url>';
  }
}

/** Parse a URL and refuse anything that is not http: or https:. */
export function parseHttpUrl(u: string): URL {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported protocol ${url.protocol} (only http: and https: are allowed)`);
  }
  return url;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Take "user:password@" out of a link: the link without it, and the Authorization header that replaces it. */
export function splitCredentials(rawUrl: string): { url: string; authorization: string | null } {
  const u = parseHttpUrl(rawUrl);
  if (!u.username && !u.password) return { url: rawUrl, authorization: null };
  const authorization = 'Basic ' + Buffer.from(`${safeDecode(u.username)}:${safeDecode(u.password)}`, 'utf8').toString('base64');
  u.username = '';
  u.password = '';
  return { url: u.href, authorization };
}

export interface HttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  finalUrl: string;
  /** The headers that were sent to finalUrl (secrets are dropped when a redirect leaves the origin). */
  sentHeaders: Record<string, string>;
  body: IncomingMessage;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  maxRedirects?: number;
  /** Time to wait for response headers (ms). 0 disables. Default 30000. */
  timeoutMs?: number;
}

const SENSITIVE_ON_REDIRECT = new Set(['authorization', 'cookie', 'proxy-authorization']);

/** Some servers refuse programs they do not know, so the default looks like the browser this app is built on. */
export const DEFAULT_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${(process.versions.chrome ?? '152').split('.')[0]}.0.0.0 Safari/537.36`;

/** Merge header maps case-insensitively (later maps win). Keys are lower-cased. */
export function mergeHeaders(...maps: Array<Record<string, string> | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of maps) {
    if (!m) continue;
    for (const [k, v] of Object.entries(m)) out[k.toLowerCase()] = v;
  }
  return out;
}

export function parseRetryAfter(v: string | undefined): number | null {
  if (!v) return null;
  const secs = Number(v);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 120) * 1000;
  const when = Date.parse(v);
  if (Number.isFinite(when)) return Math.min(Math.max(0, when - Date.now()), 120_000);
  return null;
}

// ------------------------------------------------------------------- proxy

/** Which proxy to use for a URL: "http://[user:password@]host:port", or null for a direct connection. */
export type ProxyResolver = (url: string) => Promise<string | null>;

let resolveProxy: ProxyResolver | null = null;
const agents = new Map<string, http.Agent>();

/** Set (or clear) the proxy rule for every request made from now on. */
export function setProxyResolver(fn: ProxyResolver | null): void {
  resolveProxy = fn;
  agents.clear(); // running transfers keep their old connection, new requests use the new rule
}

/**
 * Node gives each address of a host only 250 ms before it tries the next one, and fails when all were too slow.
 * Three seconds is enough for a slow first answer and still skips a dead address.
 */
const ADDRESS_TIMEOUT_MS = 3000;

function agentFor(protocol: string, proxy: string | null): http.Agent {
  const key = `${protocol}|${proxy ?? ''}`;
  let a = agents.get(key);
  if (!a) {
    const opts = {
      keepAlive: true,
      autoSelectFamilyAttemptTimeout: ADDRESS_TIMEOUT_MS,
      ...(proxy ? { proxyEnv: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: '' } } : {}),
    } as http.AgentOptions;
    a = protocol === 'https:' ? new https.Agent(opts) : new http.Agent(opts);
    agents.set(key, a);
  }
  return a;
}

const PROXIED = Symbol('proxied');

/** Several addresses failed: report the first real reason instead of an empty text. */
function unwrap(e: unknown, proxied: boolean): Error {
  let err = e instanceof Error ? e : new Error(String(e));
  if (err instanceof AggregateError && err.errors.length > 0) {
    const inner = err.errors[0] as NodeJS.ErrnoException;
    err = Object.assign(new Error(inner.message || String(inner.code ?? 'connection failed')), { code: inner.code });
  }
  if (proxied) (err as Error & { [PROXIED]?: boolean })[PROXIED] = true;
  return err;
}

// ----------------------------------------------------------------- request

/**
 * One GET with manual redirect handling. No automatic decompression (we always ask for identity) so byte ranges
 * mean what they say. "user:password@" in the link becomes an Authorization header, so it survives a redirect on
 * the same host. The caller owns `body` and must consume or destroy it.
 */
export async function httpGet(rawUrl: string, opts: RequestOptions = {}): Promise<HttpResponse> {
  const first = splitCredentials(rawUrl);
  let headers = mergeHeaders(
    { 'user-agent': DEFAULT_USER_AGENT, accept: '*/*', 'accept-encoding': 'identity' },
    first.authorization ? { authorization: first.authorization } : undefined,
    opts.headers,
  );
  let url = parseHttpUrl(first.url);
  for (let left = opts.maxRedirects ?? 10; ; left--) {
    const res = await requestOnce(url, headers, opts);
    const status = res.statusCode ?? 0;
    const location = res.headers.location;
    if (![301, 302, 303, 307, 308].includes(status) || !location) {
      return { status, headers: res.headers, finalUrl: url.href, sentHeaders: headers, body: res };
    }
    res.resume();
    if (left <= 0) throw new DownloadError('server', 'Too many redirects');
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      throw new DownloadError('server', 'Invalid redirect location');
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') throw new DownloadError('server', `Redirect to an unsupported protocol (${next.protocol})`);
    if (next.origin !== url.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !SENSITIVE_ON_REDIRECT.has(k)));
    const split = splitCredentials(next.href);
    if (split.authorization) headers = { ...headers, authorization: split.authorization };
    url = new URL(split.url);
  }
}

async function requestOnce(url: URL, headers: Record<string, string>, opts: RequestOptions): Promise<IncomingMessage> {
  const proxy = resolveProxy ? await resolveProxy(url.href) : null;
  for (let attempt = 0; ; attempt++) {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('aborted');
    const agent = agentFor(url.protocol, proxy);
    let reused = false;
    try {
      return await new Promise<IncomingMessage>((resolve, reject) => {
        const mod = url.protocol === 'https:' ? https : http;
        const req = mod.request(url, { method: 'GET', headers, signal: opts.signal, agent });
        // Must stay attached for the whole life of the request: late errors (abort
        // after the response started) would otherwise be uncaught exceptions.
        req.on('error', (e) => {
          reused = req.reusedSocket;
          reject(unwrap(e, proxy !== null));
        });
        const timeoutMs = opts.timeoutMs ?? 30000;
        if (timeoutMs > 0) req.setTimeout(timeoutMs, () => req.destroy(new TransientError('Timed out waiting for the server')));
        req.on('response', (res) => {
          req.setTimeout(0); // body stalls are handled by the caller; a throttled reader is not a stall
          res.on('error', () => undefined); // a held response may be cut off while nobody reads it
          resolve(res);
        });
        req.end();
      });
    } catch (e) {
      // The server closed a kept-alive connection just as we reused it: that says nothing about the link.
      if (reused && attempt < 2 && (e as NodeJS.ErrnoException).code === 'ECONNRESET' && !opts.signal?.aborted) continue;
      throw e;
    }
  }
}

// ---------------------------------------------------------- what went wrong

/**
 *  retry    the network, the server or a proxy is away: wait and try again
 *  refused  the server said no to this one request: another connection may still be fine
 *  fatal    trying again cannot help
 */
export interface Problem {
  code: ErrorCode;
  kind: 'retry' | 'refused' | 'fatal';
  message: string;
  retryAfterMs: number | null;
}

const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'EAI_NONAME']);
const CONNECT_CODES = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);
const TLS_CODES = /^(?:CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_MISMATCH|INVALID_CA|EPROTO$)/;

export function problemOf(e: unknown): Problem {
  const err = (e instanceof Error ? e : new Error(String(e))) as NodeJS.ErrnoException & { [PROXIED]?: boolean };
  const make = (code: ErrorCode, kind: Problem['kind'], retryAfterMs: number | null = null): Problem => ({ code, kind, message: err.message || String(err.code ?? err.name), retryAfterMs });
  if (e instanceof DownloadError) return make(e.code, 'fatal');
  if (e instanceof HttpStatusError) {
    const s = e.status;
    if (s === 401) return make('auth', 'refused');
    if (s === 403) return make('forbidden', 'refused');
    if (s === 404) return make('notFound', 'refused');
    if (s === 410) return make('expired', 'refused');
    if (s === 407) return make('proxy', 'refused');
    if (s >= 500 || s === 429 || s === 408) return make('server', 'retry', e.retryAfterMs);
    return make('server', 'refused');
  }
  if (e instanceof TransientError) return make('network', 'retry');
  const code = String(err.code ?? '');
  if (code === 'ERR_PROXY_TUNNEL' || (err[PROXIED] && CONNECT_CODES.has(code))) return make('proxy', 'retry');
  if (DNS_CODES.has(code)) return make('dns', 'retry');
  if (TLS_CODES.test(code)) return make('tls', 'fatal');
  return make('network', 'retry');
}

/** Turn a file system error into a download error the interface can explain. */
export function diskError(e: unknown): DownloadError {
  if (e instanceof DownloadError) return e;
  const err = e as NodeJS.ErrnoException;
  const code = err?.code;
  const kind: ErrorCode = code === 'ENOSPC' || code === 'EDQUOT' ? 'diskFull' : code === 'EBUSY' || code === 'ETXTBSY' ? 'fileLocked' : 'folder';
  return new DownloadError(kind, err?.message ?? String(e));
}
