/** State shared by the parts of the main window, and the one place that schedules drawing. */
import type { AppStatus } from '../app/api.ts';
import type { Settings } from '../app/settings.ts';
import { Store } from './store.ts';

export const store = new Store();

/** Filled from getState() before anything is drawn, then kept up to date by the events from main. */
export const live = {} as { settings: Settings; status: AppStatus; version: string };

type Painter = (what: { reorder: boolean; changed: ReadonlySet<string> }) => void;
const painters: Painter[] = [];
let frame = 0;
let reorder = false;
let changed = new Set<string>();

/** Runs on every drawn frame that has something new. */
export function onPaint(p: Painter): void {
  painters.push(p);
}

/** Ask for a redraw. Any number of calls become one frame, and nothing is drawn while the window is hidden. */
export function invalidate(o: { reorder?: boolean; ids?: Iterable<string> } = {}): void {
  if (o.reorder) reorder = true;
  if (o.ids) for (const id of o.ids) changed.add(id);
  if (!frame && !document.hidden) frame = requestAnimationFrame(paintNow);
}

/** Draw what is pending now. Actions on the selection call it first, so they act on exactly what is on screen. */
export function paintNow(): void {
  cancelAnimationFrame(frame);
  frame = 0;
  const what = { reorder, changed };
  reorder = false;
  changed = new Set();
  for (const p of painters) p(what);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) invalidate({ reorder: true });
});
