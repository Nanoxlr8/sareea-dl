/** Validators for everything the renderer sends to the main process. Pure: no Electron. */
import type {
  AddManyRequest, AddRequest, ItemOptionsRequest, Priority, ProbeRequest, RemoveRequest, RenewRequest, ReorderRequest, WhenFinished,
} from './api.ts';
import { MAX_LINKS } from './links.ts';
import { isAbsoluteFolder } from './paths.ts';
import { LIMITS } from './settings.ts';

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

export const MAX_URL_LENGTH = 8192;
export const MAX_FILE_NAME_LENGTH = 255;
export const MAX_IDS = 5000;

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** Accept only a single http(s) URL: no whitespace or control characters, bounded length. */
export function validateHttpUrl(v: unknown): Checked<string> {
  if (typeof v !== 'string') return { ok: false, error: 'url must be a string' };
  const s = v.trim();
  if (s.length === 0) return { ok: false, error: 'url is empty' };
  if (s.length > MAX_URL_LENGTH) return { ok: false, error: 'url is too long' };
  if (/\s/.test(s) || CONTROL_RE.test(s)) return { ok: false, error: 'url contains whitespace or control characters' };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: 'url is not valid' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'only http and https links are supported' };
  if (!u.hostname) return { ok: false, error: 'url has no host' };
  return { ok: true, value: u.href };
}

export function validateId(v: unknown): Checked<string> {
  return typeof v === 'string' && ID_RE.test(v) ? { ok: true, value: v } : { ok: false, error: 'invalid id' };
}

export function validateIds(v: unknown): Checked<string[]> {
  if (!Array.isArray(v)) return { ok: false, error: 'ids must be an array' };
  if (v.length === 0 || v.length > MAX_IDS) return { ok: false, error: 'ids must hold 1 to 5000 entries' };
  const out: string[] = [];
  for (const x of v) {
    const c = validateId(x);
    if (!c.ok) return c;
    out.push(c.value);
  }
  return { ok: true, value: [...new Set(out)] };
}

export function validateWatchId(v: unknown): Checked<string | null> {
  return v === null ? { ok: true, value: null } : validateId(v);
}

function validateToken(v: unknown): Checked<string | null> {
  if (v === null) return { ok: true, value: null };
  return typeof v === 'string' && TOKEN_RE.test(v) ? { ok: true, value: v } : { ok: false, error: 'invalid token' };
}

function validateOptionalFileName(v: unknown): Checked<string | null> {
  if (v === null || v === '') return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false, error: 'fileName must be a string' };
  if (v.length > MAX_FILE_NAME_LENGTH || CONTROL_RE.test(v)) return { ok: false, error: 'fileName is not valid' };
  return { ok: true, value: v };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function exactKeys(rec: Record<string, unknown>, keys: string[]): boolean {
  const k = Object.keys(rec);
  return k.length === keys.length && keys.every((x) => x in rec);
}

export function validateProbeRequest(v: unknown): Checked<ProbeRequest> {
  const r = asRecord(v);
  if (!r || !exactKeys(r, ['url', 'bridgeToken'])) return { ok: false, error: 'bad probe request' };
  const url = validateHttpUrl(r.url);
  if (!url.ok) return url;
  const token = validateToken(r.bridgeToken);
  if (!token.ok) return token;
  return { ok: true, value: { url: url.value, bridgeToken: token.value } };
}

function validateDir(v: unknown): Checked<string | null> {
  if (v === null) return { ok: true, value: null };
  return isAbsoluteFolder(v) ? { ok: true, value: v } : { ok: false, error: 'dir must be an absolute folder path' };
}

function validateConnections(v: unknown): Checked<number> {
  const { min, max } = LIMITS.connections;
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? { ok: true, value: v } : { ok: false, error: `connections must be an integer ${min}-${max}` };
}

function validateSpeedLimit(v: unknown): Checked<number> {
  const { min, max } = LIMITS.speedLimitKiBps;
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? { ok: true, value: v } : { ok: false, error: 'speedLimitKiBps must be a non-negative integer' };
}

/** A date and time in ISO form, not further away than a year. */
function validateStartAt(v: unknown): Checked<string | null> {
  if (v === null) return { ok: true, value: null };
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(v)) return { ok: false, error: 'startAt must be an ISO date and time' };
  const t = Date.parse(v);
  return Number.isFinite(t) && t < Date.now() + 366 * 24 * 3600_000 ? { ok: true, value: new Date(t).toISOString() } : { ok: false, error: 'startAt is out of range' };
}

export function validateAddRequest(v: unknown): Checked<AddRequest> {
  const r = asRecord(v);
  if (!r || !exactKeys(r, ['url', 'fileName', 'dir', 'connections', 'start', 'bridgeToken'])) return { ok: false, error: 'bad add request' };
  const url = validateHttpUrl(r.url);
  if (!url.ok) return url;
  const name = validateOptionalFileName(r.fileName);
  if (!name.ok) return name;
  const dir = validateDir(r.dir);
  if (!dir.ok) return dir;
  const connections = validateConnections(r.connections);
  if (!connections.ok) return connections;
  if (typeof r.start !== 'boolean') return { ok: false, error: 'start must be true or false' };
  const token = validateToken(r.bridgeToken);
  if (!token.ok) return token;
  return { ok: true, value: { url: url.value, fileName: name.value, dir: dir.value, connections: connections.value, start: r.start, bridgeToken: token.value } };
}

export function validateAddManyRequest(v: unknown): Checked<AddManyRequest> {
  const r = asRecord(v);
  const keys = ['items', 'dir', 'connections', 'start', 'speedLimitKiBps', 'expectedSha256', 'startAt', 'bridgeToken'];
  if (!r || !exactKeys(r, keys)) return { ok: false, error: 'bad add request' };
  if (!Array.isArray(r.items) || r.items.length === 0 || r.items.length > MAX_LINKS) return { ok: false, error: `items must hold 1 to ${MAX_LINKS} links` };
  const items: AddManyRequest['items'] = [];
  for (const raw of r.items as unknown[]) {
    const i = asRecord(raw);
    if (!i || !exactKeys(i, ['url', 'fileName'])) return { ok: false, error: 'bad item' };
    const url = validateHttpUrl(i.url);
    if (!url.ok) return url;
    const name = validateOptionalFileName(i.fileName);
    if (!name.ok) return name;
    items.push({ url: url.value, fileName: name.value });
  }
  const dir = validateDir(r.dir);
  if (!dir.ok) return dir;
  const connections = validateConnections(r.connections);
  if (!connections.ok) return connections;
  if (typeof r.start !== 'boolean') return { ok: false, error: 'start must be true or false' };
  const limit = validateSpeedLimit(r.speedLimitKiBps);
  if (!limit.ok) return limit;
  let expectedSha256: string | null = null;
  if (r.expectedSha256 !== null) {
    if (typeof r.expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(r.expectedSha256)) return { ok: false, error: 'expectedSha256 must be 64 hex characters' };
    expectedSha256 = r.expectedSha256.toLowerCase();
  }
  const startAt = validateStartAt(r.startAt);
  if (!startAt.ok) return startAt;
  const token = validateToken(r.bridgeToken);
  if (!token.ok) return token;
  if (items.length > 1 && (expectedSha256 || token.value)) return { ok: false, error: 'expectedSha256 and bridgeToken go with a single link' };
  return {
    ok: true,
    value: { items, dir: dir.value, connections: connections.value, start: r.start, speedLimitKiBps: limit.value, expectedSha256, startAt: startAt.value, bridgeToken: token.value },
  };
}

export function validateRenewRequest(v: unknown): Checked<RenewRequest> {
  const r = asRecord(v);
  if (!r || !exactKeys(r, ['id', 'url', 'bridgeToken'])) return { ok: false, error: 'bad renew request' };
  const id = validateId(r.id);
  if (!id.ok) return id;
  const url = validateHttpUrl(r.url);
  if (!url.ok) return url;
  const token = validateToken(r.bridgeToken);
  if (!token.ok) return token;
  return { ok: true, value: { id: id.value, url: url.value, bridgeToken: token.value } };
}

export function validateReorderRequest(v: unknown): Checked<ReorderRequest> {
  const r = asRecord(v);
  if (!r || !exactKeys(r, ['ids', 'before'])) return { ok: false, error: 'bad reorder request' };
  const ids = validateIds(r.ids);
  if (!ids.ok) return ids;
  const before = validateWatchId(r.before);
  if (!before.ok) return before;
  return { ok: true, value: { ids: ids.value, before: before.value } };
}

const PRIORITIES: readonly unknown[] = ['high', 'normal', 'low'];

export function validateItemOptions(v: unknown): Checked<ItemOptionsRequest> {
  const r = asRecord(v);
  if (!r || Object.keys(r).some((k) => !['id', 'speedLimitKiBps', 'connections', 'priority', 'startAt'].includes(k))) return { ok: false, error: 'bad options request' };
  const id = validateId(r.id);
  if (!id.ok) return id;
  const out: ItemOptionsRequest = { id: id.value };
  if (r.speedLimitKiBps !== undefined) {
    const c = validateSpeedLimit(r.speedLimitKiBps);
    if (!c.ok) return c;
    out.speedLimitKiBps = c.value;
  }
  if (r.connections !== undefined) {
    const c = validateConnections(r.connections);
    if (!c.ok) return c;
    out.connections = c.value;
  }
  if (r.priority !== undefined) {
    if (!PRIORITIES.includes(r.priority)) return { ok: false, error: 'priority must be high, normal or low' };
    out.priority = r.priority as Priority;
  }
  if (r.startAt !== undefined) {
    const c = validateStartAt(r.startAt);
    if (!c.ok) return c;
    out.startAt = c.value;
  }
  return { ok: true, value: out };
}

/** The word undoRemove() needs, as remove() gave it out. */
export function validateUndoToken(v: unknown): Checked<string> {
  return typeof v === 'string' && TOKEN_RE.test(v) ? { ok: true, value: v } : { ok: false, error: 'invalid token' };
}

const ACTIONS: readonly unknown[] = ['none', 'quit', 'sleep', 'shutdown'];

export function validateWhenFinished(v: unknown): Checked<WhenFinished> {
  return ACTIONS.includes(v) ? { ok: true, value: v as WhenFinished } : { ok: false, error: 'action must be none, quit, sleep or shutdown' };
}

export function validateFlag(v: unknown): Checked<boolean> {
  return typeof v === 'boolean' ? { ok: true, value: v } : { ok: false, error: 'must be true or false' };
}

export function validatePassword(v: unknown): Checked<string> {
  return typeof v === 'string' && v.length <= 256 && !CONTROL_RE.test(v) ? { ok: true, value: v } : { ok: false, error: 'the password is not valid' };
}

export function validateRemoveRequest(v: unknown): Checked<RemoveRequest> {
  const r = asRecord(v);
  if (!r || !exactKeys(r, ['ids', 'deleteFile'])) return { ok: false, error: 'bad remove request' };
  const ids = validateIds(r.ids);
  if (!ids.ok) return ids;
  if (typeof r.deleteFile !== 'boolean') return { ok: false, error: 'deleteFile must be true or false' };
  return { ok: true, value: { ids: ids.value, deleteFile: r.deleteFile } };
}

/**
 * A request is trusted only if it comes from our own window's page: the sending frame's URL must be exactly
 * the page we loaded from our custom scheme, app://sareea/index.html (scheme, host and path must match; the
 * hash and query are ignored; a port or credentials in the URL, or any other scheme such as file:, never match).
 */
export function isTrustedSender(frameUrl: string | undefined | null, expectedUrl: string): boolean {
  if (!frameUrl) return false;
  try {
    const a = new URL(frameUrl);
    const b = new URL(expectedUrl);
    if (a.protocol !== 'app:' || b.protocol !== 'app:') return false;
    if (a.username || a.password || a.port) return false;
    return a.host.toLowerCase() === b.host.toLowerCase() && a.pathname === b.pathname;
  } catch {
    return false;
  }
}
