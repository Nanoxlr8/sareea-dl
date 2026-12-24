import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;
const MAX_LEN = 200;
/** File systems other than NTFS count bytes (255). Leaves room for " (12)", ".part" and ".sareea.json.tmp". */
const MAX_BYTES = 230;

function splitExt(name: string): { stem: string; ext: string } {
  let ext = path.extname(name);
  if (ext.length > 20) ext = '';
  let stem = name.slice(0, name.length - ext.length);
  // keep double extensions such as .tar.gz together
  if (ext && /\.tar$/i.test(stem)) {
    ext = stem.slice(-4) + ext;
    stem = stem.slice(0, -4);
  }
  return { stem, ext };
}

/** "name.ext" -> "name (n).ext" */
export function numberedName(name: string, n: number): string {
  const { stem, ext } = splitExt(name);
  return `${stem} (${n})${ext}`;
}

/**
 * Turn any string into a safe single Windows file name component.
 * Strips directories and "..", control chars, <>:"/\|?*, trailing dots/spaces,
 * reserved device names, and caps the length (extension is kept).
 */
export function sanitizeFileName(input: string, fallback = 'download'): string {
  let name = String(input ?? '').normalize('NFC');
  const parts = name.split(/[\\/]+/).filter((p) => p.length > 0);
  name = parts.length ? parts[parts.length - 1] : '';
  name = name.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, '');
  name = name.replace(/[<>:"|?*]/g, '_');
  name = name.replace(/\.{2,}/g, '.');
  name = name.replace(/^\s+/, '').replace(/[. ]+$/, '');
  if (name === '') return fallback === 'download' || fallback === '' ? 'download' : sanitizeFileName(fallback, 'download');
  const base = name.split('.')[0].trim();
  if (RESERVED.test(base)) name = '_' + name;
  if (name.length > MAX_LEN || Buffer.byteLength(name) > MAX_BYTES) {
    const { stem, ext } = splitExt(name);
    // a short mark of the full name, so two long names that differ only at the end stay different
    const tail = '~' + createHash('sha256').update(stem).digest('hex').slice(0, 5) + ext;
    let cut = '';
    let bytes = Buffer.byteLength(tail);
    for (const ch of stem) {
      bytes += Buffer.byteLength(ch);
      if (cut.length + ch.length + tail.length > MAX_LEN || bytes > MAX_BYTES) break;
      cut += ch;
    }
    name = (cut.replace(/[. ]+$/, '') || 'download') + tail;
  }
  return name;
}

/** First name in the series name, "name (1).ext", "name (2).ext", ... that does not exist in dir. */
export function uniqueName(dir: string, name: string): string {
  if (!fs.existsSync(path.join(dir, name))) return name;
  for (let i = 1; ; i++) {
    const candidate = numberedName(name, i);
    if (!fs.existsSync(path.join(dir, candidate))) return candidate;
  }
}

function decodeAs(charset: string, bytes: Uint8Array): string | null {
  try {
    const s = new TextDecoder(charset || 'utf-8', { fatal: true }).decode(bytes);
    return s.length > 0 ? s : null;
  } catch {
    return null; // unknown charset or bytes that do not fit it
  }
}

/**
 * Node hands header bytes over as latin1. Servers send raw UTF-8, or on older Arabic sites windows-1256: Arabic words
 * are runs of high bytes, while in Western European names an accented letter stands alone between plain ones.
 */
function fixMojibake(s: string): string {
  if (!/[\u0080-\u00ff]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s;
  const bytes = Buffer.from(s, 'latin1');
  const utf8 = decodeAs('utf-8', bytes);
  if (utf8) return utf8;
  const high = s.match(/[\u0080-\u00ff]/g)?.length ?? 0;
  const inRuns = (s.match(/[\u0080-\u00ff]{2,}/g) ?? []).join('').length;
  if (inRuns * 10 >= high * 7) {
    const arabic = decodeAs('windows-1256', bytes);
    const letters = arabic?.match(/[\u0620-\u064a\u067e\u0686\u0698\u06af]/g)?.length ?? 0;
    if (arabic && letters * 10 >= high * 8) return arabic;
  }
  return s;
}

/** RFC 2047 words, "=?UTF-8?B?...?=", which mail-like servers put into headers. */
function decodeWords(s: string): string {
  if (!s.includes('=?')) return s;
  return s
    .replace(/(\?=)\s+(=\?)/g, '$1$2') // blanks between two encoded words do not count
    .replace(/=\?([\w-]+)(?:\*[\w-]*)?\?([bq])\?([^?]*)\?=/gi, (whole, charset: string, kind: string, text: string) => {
      const bytes = kind.toLowerCase() === 'b' ? Buffer.from(text, 'base64') : pctDecodeBytes(text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, '%$1'));
      return decodeAs(charset, bytes) ?? whole;
    });
}

function pctDecodeBytes(s: string): Buffer {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(s[i], 'utf8'));
    }
  }
  return Buffer.from(bytes);
}

/** Extract the file name from a Content-Disposition header (RFC 6266 / 5987). Returns null if absent. */
export function parseContentDisposition(value: string | undefined | null): string | null {
  if (!value) return null;
  const params = new Map<string, string>();
  const re = /;\s*([^=;\s]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) {
    const key = m[1].toLowerCase();
    let v = m[2].trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
    if (!params.has(key)) params.set(key, v);
  }
  const star = params.get('filename*');
  if (star) {
    const parsed = /^([^']*)'[^']*'(.*)$/.exec(star);
    if (parsed) {
      const name = decodeAs(parsed[1].trim(), pctDecodeBytes(parsed[2]));
      if (name) return name;
    }
  }
  let plain = params.get('filename');
  if (plain) {
    if (/%[0-9a-fA-F]{2}/.test(plain)) {
      try {
        plain = decodeURIComponent(plain);
      } catch {
        /* keep as is */
      }
    }
    return decodeWords(fixMojibake(plain));
  }
  return null;
}

/** Last path segment of a URL, percent-decoded. Null when the path has no usable name. */
export function fileNameFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    if (!segs.length) return null;
    const last = segs[segs.length - 1];
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  } catch {
    return null;
  }
}

/** Endings of pages that hand out files: they say nothing about the file itself. */
const SCRIPT_EXT = new Set(['php', 'asp', 'aspx', 'ashx', 'jsp', 'jspx', 'cgi', 'do', 'action', 'pl', 'cfm', 'dll', 'axd']);

const MIME_EXT: Record<string, string> = {
  'application/pdf': 'pdf', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip', 'application/vnd.rar': 'rar', 'application/x-rar-compressed': 'rar',
  'application/x-7z-compressed': '7z', 'application/gzip': 'gz', 'application/x-gzip': 'gz', 'application/x-tar': 'tar', 'application/x-bzip2': 'bz2', 'application/x-xz': 'xz',
  'application/zstd': 'zst', 'application/msword': 'doc', 'application/vnd.ms-excel': 'xls', 'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/epub+zip': 'epub', 'application/rtf': 'rtf', 'application/json': 'json', 'application/xml': 'xml', 'text/xml': 'xml', 'text/plain': 'txt', 'text/csv': 'csv',
  'text/html': 'html', 'application/xhtml+xml': 'html', 'text/calendar': 'ics',
  'application/vnd.android.package-archive': 'apk', 'application/x-msi': 'msi', 'application/x-iso9660-image': 'iso', 'application/x-bittorrent': 'torrent',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/tiff': 'tif', 'image/avif': 'avif',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'weba',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/quicktime': 'mov', 'video/x-msvideo': 'avi', 'video/mpeg': 'mpg', 'video/x-ms-wmv': 'wmv', 'video/mp2t': 'ts',
};
const KNOWN_EXT = new Set([...Object.values(MIME_EXT), 'exe', 'msix', 'dmg', 'deb', 'rpm', 'jar', 'm4v', 'flv', 'opus', 'odt', 'ods']);

const HTML_EXT = new Set(['html', 'htm', 'xhtml', 'mht', 'mhtml']);

/** Ending without the dot, lower case. Only things that look like one: "12345" and "v1.5 final" have none. */
function endingOf(name: string): string {
  return /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? '';
}

export function isHtmlMime(mime: string | null): boolean {
  return mime === 'text/html' || mime === 'application/xhtml+xml';
}

/** Does this name promise something other than a web page ("report.pdf": yes; "download.php", "12345": no idea)? */
export function promisesFile(name: string | null): boolean {
  const ext = endingOf(name ?? '');
  return ext !== '' && !/^\d+$/.test(ext) && !HTML_EXT.has(ext) && !SCRIPT_EXT.has(ext);
}

/** A file name hidden in the query: "download.php?file=lecture.pdf", or the disposition of a signed storage link. */
function nameFromQuery(url: string): string | null {
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return null;
  }
  const signed = parseContentDisposition(params.get('response-content-disposition') ?? params.get('rscd'));
  if (signed) return signed;
  const entries = [...params]
    .map(([k, v]) => ({ key: k.toLowerCase(), base: v.split(/[\\/]/).pop() ?? '' }))
    .filter((e) => promisesFile(e.base) && e.base.length <= 255 && !/[?&=]/.test(e.base));
  const named = entries.find((e) => /^(?:file|filename|file_name|name|fname|fn|f|path|download|attname|title)$/.test(e.key));
  return (named ?? entries.find((e) => KNOWN_EXT.has(endingOf(e.base))))?.base ?? null;
}

/** The best name for what a server sent: header, then link, then query; the ending comes from the type when it is missing. */
export function suggestFileName(from: { disposition?: string; finalUrl: string; url: string; mime: string | null }): string {
  const header = parseContentDisposition(from.disposition);
  let name = header ?? fileNameFromUrl(from.finalUrl) ?? fileNameFromUrl(from.url) ?? 'download';
  if (!header && !promisesFile(name) && !HTML_EXT.has(endingOf(name))) name = nameFromQuery(from.finalUrl) ?? nameFromQuery(from.url) ?? name;
  const ext = endingOf(name);
  const byType = from.mime ? MIME_EXT[from.mime] : undefined;
  if (byType && (ext === '' || /^\d+$/.test(ext))) name = `${name}.${byType}`;
  else if (byType && SCRIPT_EXT.has(ext) && !header) name = `${name.slice(0, -ext.length - 1)}.${byType}`;
  return sanitizeFileName(name);
}
