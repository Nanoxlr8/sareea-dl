/** Daily time windows (the queue's schedule and the quiet hours). Local time, pure. */
import type { TimeWindow } from '../app/settings.ts';

function at(day: Date, offset: number, time: string): Date {
  const [h, m] = time.split(':').map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, h, m);
}

/** The window that starts `offset` days from `now`, or null when that day is not chosen. The end is not part of it. */
function windowOf(w: TimeWindow, now: Date, offset: number): { from: Date; to: Date } | null {
  const from = at(now, offset, w.start);
  if (!w.days.includes(at(now, offset, '12:00').getDay())) return null;
  return { from, to: at(now, offset + (w.stop > w.start ? 0 : 1), w.stop) };
}

export function isOpen(w: TimeWindow, now: Date): boolean {
  for (const offset of [-1, 0]) {
    const x = windowOf(w, now, offset);
    if (x && x.from <= now && now < x.to) return true;
  }
  return false;
}

/** When isOpen() changes next, or null if it never does. */
export function nextChange(w: TimeWindow, now: Date): Date | null {
  const open = isOpen(w, now);
  const times: Date[] = [];
  for (let offset = -1; offset <= 8; offset++) {
    const x = windowOf(w, now, offset);
    if (x) times.push(x.from, x.to);
  }
  times.sort((a, b) => a.getTime() - b.getTime());
  return times.find((t) => t > now && isOpen(w, t) !== open) ?? null;
}
