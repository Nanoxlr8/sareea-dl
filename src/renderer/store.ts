/** What is in the list and in which order. The order is worked out again only when something that affects it changed. */
import type { ItemsBatch, ViewItem } from '../app/api.ts';
import type { SortBy } from '../app/settings.ts';
import { startOfToday } from './i18n.ts';
import { parseQuery } from './search.ts';
import type { Predicate } from './search.ts';
import type { Row } from './vlist.ts';

export const LIBRARY = ['all', 'active', 'queue', 'done', 'failed'] as const;
export const TYPES = ['compressed', 'documents', 'music', 'programs', 'video', 'other'] as const;
export type View = (typeof LIBRARY)[number] | (typeof TYPES)[number];
export type Group = 'now' | 'waiting' | 'paused' | 'today' | 'yesterday' | 'week' | 'month' | 'older' | 'rest';

const RUNNING = new Set(['probing', 'downloading', 'waiting', 'verifying']);
export const isRunning = (it: ViewItem): boolean => RUNNING.has(it.status);
/** Will start by itself when its turn comes, or with "Resume all". */
export const isInLine = (it: ViewItem): boolean => it.status === 'queued' || it.status === 'idle' || (it.status === 'paused' && it.held);
export const isFailed = (it: ViewItem): boolean => it.status === 'error' || it.status === 'cancelled';
/** Pause does something. */
export const canPause = (it: ViewItem): boolean => isRunning(it) || it.status === 'queued' || it.status === 'idle';
export const canResume = (it: ViewItem): boolean => it.status === 'paused' || isFailed(it);

function inView(view: View, it: ViewItem): boolean {
  switch (view) {
    case 'all': return true;
    case 'active': return isRunning(it);
    case 'queue': return isInLine(it) || it.status === 'paused';
    case 'done': return it.status === 'done';
    case 'failed': return isFailed(it);
    default: return it.category === view;
  }
}

/** The part of an item that can move it to another place, group or counter. */
const shapeOf = (it: ViewItem): string => `${it.status}|${it.held}|${it.category}|${it.name}|${it.size}|${it.priority}|${it.order}|${it.url}`;

const PRIORITY = { high: 0, normal: 1, low: 2 };
const byQueue = (a: ViewItem, b: ViewItem): number => PRIORITY[a.priority] - PRIORITY[b.priority] || a.order - b.order;
const byAge = (a: ViewItem, b: ViewItem): number => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const DAY = 86_400_000;
function ageGroup(iso: string, today: number): Group {
  const at = Date.parse(iso);
  if (at >= today) return 'today';
  if (at >= today - DAY) return 'yesterday';
  if (at >= today - 6 * DAY) return 'week';
  return at >= today - 29 * DAY ? 'month' : 'older';
}

export class Store {
  readonly items = new Map<string, ViewItem>();
  readonly counts = new Map<View, number>();
  /** Ids on the list, top to bottom, without the group titles. */
  order: string[] = [];
  view: View = 'all';
  sort: SortBy = 'added';
  readonly selected = new Set<string>();
  /** The row the keyboard is on. */
  cursor: string | null = null;
  /** Where a Shift selection started. */
  anchor: string | null = null;

  private shapes = new Map<string, string>();
  private filter: Predicate | null = null;

  set query(text: string) {
    this.filter = parseQuery(text);
  }

  get searching(): boolean {
    return this.filter !== null;
  }

  /** Takes a batch in. `changed` lists the ids to draw again, `reorder` says whether the order has to be rebuilt. */
  apply(batch: ItemsBatch): { changed: string[]; reorder: boolean } {
    let reorder = batch.removed.length > 0;
    for (const it of batch.upserts) {
      const shape = shapeOf(it);
      if (this.shapes.get(it.id) !== shape) {
        this.shapes.set(it.id, shape);
        reorder = true;
      }
      this.items.set(it.id, it);
    }
    for (const id of batch.removed) {
      this.items.delete(id);
      this.shapes.delete(id);
    }
    return { changed: batch.upserts.map((it) => it.id), reorder };
  }

  rebuild(): Row[] {
    this.counts.clear();
    const count = (v: View): void => void this.counts.set(v, (this.counts.get(v) ?? 0) + 1);
    const list: ViewItem[] = [];
    for (const it of this.items.values()) {
      for (const v of LIBRARY) if (inView(v, it)) count(v);
      count(it.category);
      if (inView(this.view, it) && (!this.filter || this.filter(it))) list.push(it);
    }

    const today = startOfToday();
    const groups = new Map<string, Group>();
    const rank: Record<Group, number> = { now: 0, waiting: 1, paused: 2, today: 3, yesterday: 3, week: 3, month: 3, older: 3, rest: 3 };
    for (const it of list) {
      groups.set(
        it.id,
        isRunning(it) ? 'now' : isInLine(it) ? 'waiting' : this.view === 'queue' ? 'paused' : this.sort === 'added' ? ageGroup(it.createdAt, today) : 'rest',
      );
    }
    const chosen = this.sort === 'name' ? (a: ViewItem, b: ViewItem) => names.compare(a.name, b.name) : this.sort === 'size' ? (a: ViewItem, b: ViewItem) => (b.size ?? -1) - (a.size ?? -1) : byAge;
    list.sort((a, b) => {
      const ga = groups.get(a.id) as Group;
      const gb = groups.get(b.id) as Group;
      return rank[ga] - rank[gb] || (ga === 'waiting' ? byQueue(a, b) : 0) || chosen(a, b) || (a.id < b.id ? -1 : 1);
    });
    this.order = list.map((it) => it.id);
    this.dropHidden();

    const rows: Row[] = [];
    let last: Group | null = null;
    for (const it of list) {
      const g = groups.get(it.id) as Group;
      if (g !== last) rows.push({ key: `g:${g}`, kind: 'group' });
      last = g;
      rows.push({ key: it.id, kind: 'item' });
    }
    // one group called "Everything else" says nothing
    if (rows[0]?.key === 'g:rest') rows.shift();
    return rows;
  }

  /** A selection never outlives what is on the list: otherwise "Delete file" would also hit files the user cannot see. */
  private dropHidden(): void {
    const shown = new Set(this.order);
    for (const id of this.selected) if (!shown.has(id)) this.selected.delete(id);
    if (this.cursor && !shown.has(this.cursor)) this.cursor = null;
    if (this.anchor && !shown.has(this.anchor)) this.anchor = null;
  }

  get(id: string | null): ViewItem | undefined {
    return id === null ? undefined : this.items.get(id);
  }

  pick(ids: Iterable<string>): ViewItem[] {
    const out: ViewItem[] = [];
    for (const id of ids) {
      const it = this.items.get(id);
      if (it) out.push(it);
    }
    return out;
  }
}
