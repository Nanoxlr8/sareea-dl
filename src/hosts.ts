/**
 * How many connections each server puts up with. A server that refuses extra connections teaches us its limit; every
 * download from that server then stays within it, and the limit is remembered between runs. From time to time one more
 * connection is tried, less often the longer the server keeps refusing.
 */

interface HostState {
  /** Requests on their way or being answered, over all downloads. */
  active: number;
  /** Of those, the ones that deliver data. */
  streaming: number;
  limit: number | null;
  /** When one more connection may be tried. */
  probeAt: number;
  step: number;
}

export interface SavedHost {
  host: string;
  limit: number;
  until: number;
}

const FIRST_STEP_MS = 60_000;
const MAX_STEP_MS = 60 * 60_000;
const KEEP_MS = 7 * 24 * 3600_000;

export class HostLimits {
  private readonly map = new Map<string, HostState>();

  private get(host: string): HostState {
    let s = this.map.get(host);
    if (!s) {
      s = { active: 0, streaming: 0, limit: null, probeAt: 0, step: FIRST_STEP_MS };
      this.map.set(host, s);
    }
    return s;
  }

  enter(host: string): void {
    this.get(host).active++;
  }

  leave(host: string, wasStreaming: boolean): void {
    const s = this.get(host);
    s.active = Math.max(0, s.active - 1);
    if (wasStreaming) s.streaming = Math.max(0, s.streaming - 1);
    if (s.active === 0 && s.limit === null) this.map.delete(host);
  }

  /** A connection delivers data. More of them than the known limit means the limit was too low. */
  delivers(host: string): void {
    const s = this.get(host);
    s.streaming++;
    if (s.limit !== null && s.streaming > s.limit) {
      s.limit = s.streaming;
      s.step = FIRST_STEP_MS;
    }
  }

  /** The server turned an extra connection away while others were fine. */
  refuses(host: string, now = Date.now()): void {
    const s = this.get(host);
    s.limit = Math.max(1, s.streaming);
    if (now < s.probeAt) return; // several refusals of the same burst count once
    s.probeAt = now + s.step;
    s.step = Math.min(MAX_STEP_MS, s.step * 4);
  }

  /** Connections one download may have, when it has `mine` now and would like `wanted`. Always at least one. */
  allowed(host: string, mine: number, wanted: number, now = Date.now()): number {
    const s = this.map.get(host);
    if (!s || s.limit === null) return wanted;
    const limit = now >= s.probeAt && s.active >= s.limit ? s.limit + 1 : s.limit;
    return Math.max(1, Math.min(wanted, limit - (s.active - mine)));
  }

  limitOf(host: string): number | null {
    return this.map.get(host)?.limit ?? null;
  }

  save(now = Date.now()): SavedHost[] {
    const out: SavedHost[] = [];
    for (const [host, s] of this.map) if (s.limit !== null) out.push({ host, limit: s.limit, until: now + KEEP_MS });
    return out.slice(-200);
  }

  load(raw: unknown, now = Date.now()): void {
    if (!Array.isArray(raw)) return;
    for (const r of raw as Partial<SavedHost>[]) {
      if (!r || typeof r.host !== 'string' || !Number.isInteger(r.limit) || (r.limit as number) < 1 || typeof r.until !== 'number' || r.until < now) continue;
      const s = this.get(r.host);
      s.limit = r.limit as number;
      s.probeAt = now + FIRST_STEP_MS;
    }
  }
}
