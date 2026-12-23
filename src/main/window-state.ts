/** Where the windows were, checked against the screens that are there now. Pure. */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface WindowState {
  main: Box | null;
  maximized: boolean;
  /** Only the position counts: the mini window has a fixed size. */
  mini: Box | null;
  /** The user has been told once that closing the window leaves the app next to the clock. */
  trayTold: boolean;
}

const isBox = (v: unknown): v is Box =>
  typeof v === 'object' && v !== null && (['x', 'y', 'width', 'height'] as const).every((k) => Number.isInteger((v as Box)[k]) && Math.abs((v as Box)[k]) < 100_000);

export function readWindowState(raw: unknown): WindowState {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof WindowState, unknown>>;
  return { main: isBox(r.main) ? r.main : null, maximized: r.maximized === true, mini: isBox(r.mini) ? r.mini : null, trayTold: r.trayTold === true };
}

/** The saved place, moved and shrunk to fit a screen. Null when it is on none of them: a second screen that was unplugged. */
export function fitBox(saved: Box | null, screens: readonly Box[], min: { width: number; height: number }): Box | null {
  if (!saved) return null;
  let best: Box | null = null;
  let most = 0;
  for (const s of screens) {
    const w = Math.min(saved.x + saved.width, s.x + s.width) - Math.max(saved.x, s.x);
    const h = Math.min(saved.y + saved.height, s.y + s.height) - Math.max(saved.y, s.y);
    if (w > 0 && h > 0 && w * h > most) {
      most = w * h;
      best = s;
    }
  }
  if (!best) return null;
  const width = Math.min(best.width, Math.max(min.width, saved.width));
  const height = Math.min(best.height, Math.max(min.height, saved.height));
  return {
    width,
    height,
    x: Math.min(Math.max(saved.x, best.x), best.x + best.width - width),
    y: Math.min(Math.max(saved.y, best.y), best.y + best.height - height),
  };
}

/** Allows `max` events within `perMs`: a page that keeps crashing is not reloaded for ever. */
export function rateLimit(max: number, perMs: number, now: () => number = Date.now): () => boolean {
  let times: number[] = [];
  return () => {
    const t = now();
    times = times.filter((x) => t - x < perMs);
    if (times.length >= max) return false;
    times.push(t);
    return true;
  };
}
