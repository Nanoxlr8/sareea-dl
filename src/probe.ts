import { DownloadError, httpGet, HttpStatusError, parseHttpUrl, parseRetryAfter } from './http.ts';
import type { HttpResponse } from './http.ts';
import { fileNameFromUrl, isHtmlMime, promisesFile, suggestFileName } from './filename.ts';

export interface ProbeResult {
  finalUrl: string;
  /** Total size in bytes, or null when the server does not say. */
  size: number | null;
  acceptRanges: boolean;
  etag: string | null;
  lastModified: string | null;
  /** Already sanitized for Windows. */
  fileName: string;
  mime: string | null;
}

/** A response whose body has not been read yet, with what its headers say. */
export interface OpenedResponse {
  url: string;
  /** First byte the body delivers. */
  from: number;
  /** Last byte the body delivers, or null when unknown. */
  to: number | null;
  res: HttpResponse;
  info: ProbeResult;
  /** 'yes' = answered 206. 'maybe' = answered 200 but says it knows ranges. */
  ranges: 'yes' | 'maybe' | 'no';
  /** The body is compressed although we asked for the plain file. */
  encoding: string | null;
}

export interface ContentRange {
  start: number;
  end: number;
  total: number | null;
}

/** Parse "bytes 0-99/1234" (total may be "*"). */
export function parseContentRange(v: string | undefined): ContentRange | null {
  if (!v) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(v.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = m[3] === '*' ? null : Number(m[3]);
  if (![start, end].every(Number.isSafeInteger) || end < start) return null;
  if (total !== null && !Number.isSafeInteger(total)) return null;
  return { start, end, total };
}

function parseLength(v: string | undefined): number | null {
  if (v === undefined || !/^\d+$/.test(v.trim())) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}

/** Statuses some servers give only because of the Range header (an empty file answers 416, for example). */
const RANGE_ALLERGY = new Set([400, 406, 416, 501]);

/** Compressed on the way although we asked for the plain file; null for a file that simply is a .gz. */
function transferEncoding(res: HttpResponse, fileName: string): string | null {
  const enc = (res.headers['content-encoding'] ?? '').trim().toLowerCase();
  if (!['gzip', 'x-gzip', 'deflate', 'br'].includes(enc) || /\.(?:gz|tgz|svgz|br|z)$/i.test(fileName)) return null;
  return enc;
}

export function describeResponse(url: string, res: HttpResponse): OpenedResponse {
  const h = res.headers;
  const mime = h['content-type']?.split(';')[0].trim().toLowerCase() || null;
  const fileName = suggestFileName({ disposition: h['content-disposition'], finalUrl: res.finalUrl, url, mime });
  const encoding = transferEncoding(res, fileName);
  const cr = res.status === 206 ? parseContentRange(h['content-range']) : null;
  if (res.status === 206 && !cr) throw new DownloadError('server', 'The server sent a partial reply without a valid Content-Range');
  const length = parseLength(h['content-length']);
  let size = cr ? cr.total : length;
  let to = cr ? cr.end : length === null ? null : length - 1;
  if (encoding) size = to = null; // the length is that of the compressed form
  let ranges: OpenedResponse['ranges'] = 'no';
  if (!encoding && cr && cr.total !== null) ranges = 'yes';
  else if (!encoding && !cr && size !== null && /\bbytes\b/i.test(h['accept-ranges'] ?? '')) ranges = 'maybe';
  return {
    url,
    from: cr ? cr.start : 0,
    to,
    res,
    ranges,
    encoding,
    info: { finalUrl: res.finalUrl, size, acceptRanges: ranges !== 'no', etag: h.etag ?? null, lastModified: h['last-modified'] ?? null, fileName, mime },
  };
}

/**
 * The first request of a download is also its probe: a GET for everything from `from` on. The headers give size,
 * name, version and range support, and the body is then read as the first connection, so nothing is asked twice
 * (HEAD is unreliable on many servers, and a one-time link would be used up). The caller owns the body.
 */
export async function openFirst(url: string, headers: Record<string, string> = {}, opts: { signal?: AbortSignal; from?: number; timeoutMs?: number } = {}): Promise<OpenedResponse> {
  parseHttpUrl(url);
  const from = opts.from ?? 0;
  const get = (h: Record<string, string>) => httpGet(url, { headers: h, signal: opts.signal, timeoutMs: opts.timeoutMs });
  let res = await get({ ...headers, range: `bytes=${from}-` });
  if (from === 0 && RANGE_ALLERGY.has(res.status)) {
    res.body.destroy();
    res = await get(headers);
  }
  if (res.status !== 200 && res.status !== 206) {
    res.body.destroy();
    throw new HttpStatusError(res.status, url, parseRetryAfter(res.headers['retry-after']));
  }
  try {
    return describeResponse(url, res);
  } catch (e) {
    res.body.destroy();
    throw e;
  }
}

/** What the caller already knows about the file, to recognise a sign-in page or another file in its place. */
export interface Expectation {
  size?: number | null;
  mime?: string | null;
  /** A name that promises a certain kind of file. */
  fileName?: string | null;
}

/** 'webPage' when a page came instead of the file, 'changed' when the size is another one, else null. */
export function mismatchOf(info: ProbeResult, url: string, expected: Expectation): 'webPage' | 'changed' | null {
  if (isHtmlMime(info.mime)) {
    if (expected.mime ? !isHtmlMime(expected.mime) : promisesFile(expected.fileName ?? null) || promisesFile(fileNameFromUrl(url))) return 'webPage';
  }
  if (typeof expected.size === 'number' && expected.size > 0 && info.size !== null && info.size !== expected.size) return 'changed';
  return null;
}

/** Ask the server about a URL without downloading it. Header values are sent but never logged or stored. */
export async function probe(url: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<ProbeResult> {
  const o = await openFirst(url, headers, { signal });
  o.res.body.destroy();
  return o.info;
}
