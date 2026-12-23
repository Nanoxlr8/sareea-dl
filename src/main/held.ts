/**
 * Responses that were opened to check a link and wait for their download. A link that works only once can be checked
 * and downloaded this way, and the download starts without asking again. Only a few, one per server, and not for long:
 * each one is an open connection.
 */
import type { OpenedResponse } from '../probe.ts';

const MAX_HELD = 8;
const HOLD_MS = 45_000;

export class HeldResponses {
  private readonly map = new Map<string, { opened: OpenedResponse; timer: NodeJS.Timeout }>();

  put(key: string, opened: OpenedResponse): void {
    this.drop(key);
    const host = new URL(opened.url).host;
    for (const [k, h] of this.map) if (new URL(h.opened.url).host === host || this.map.size >= MAX_HELD) this.drop(k);
    const timer = setTimeout(() => this.drop(key), HOLD_MS);
    timer.unref();
    this.map.set(key, { opened, timer });
  }

  /** The response, if it is still usable. The caller owns it from now on. */
  take(key: string): OpenedResponse | undefined {
    const h = this.map.get(key);
    if (!h) return undefined;
    clearTimeout(h.timer);
    this.map.delete(key);
    return h.opened.res.body.destroyed ? undefined : h.opened;
  }

  private drop(key: string): void {
    this.take(key)?.res.body.destroy();
  }

  clear(): void {
    for (const k of [...this.map.keys()]) this.drop(k);
  }
}
