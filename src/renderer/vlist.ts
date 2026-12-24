/**
 * A list of any length that costs the same as the rows on screen.
 * - Every kind of row has a fixed height, so the position of each row is known without asking the browser.
 * - Only the rows in view, plus a few, are in the page. They are pooled and keyed.
 * - A row is placed with `transform` inside a `contain: strict` scroller: moving or updating one never lays out another.
 * - setRows() is for a changed order; patch() touches only rows that are on screen.
 */
export type RowKind = 'group' | 'item';
export interface Row {
  key: string;
  kind: RowKind;
}
export interface RowView {
  el: HTMLElement;
  bind(key: string, index: number): void;
}

const OVERSCAN = 6;
/** Room under the last row for the selection bar. */
const TAIL = 88;

export class VirtualList {
  private rows: Row[] = [];
  private tops = new Float64Array(1);
  private index = new Map<string, number>();
  private live = new Map<string, { kind: RowKind; view: RowView }>();
  private pool: Record<RowKind, RowView[]> = { group: [], item: [] };
  private viewHeight = 0;
  private frame = 0;
  private settleTimer = 0;

  private readonly scroller: HTMLElement;
  private readonly spacer: HTMLElement;
  private readonly create: (kind: RowKind) => RowView;
  private readonly heightOf: (kind: RowKind) => number;
  private readonly painted: () => void;

  constructor(o: { scroller: HTMLElement; spacer: HTMLElement; create: (kind: RowKind) => RowView; heightOf: (kind: RowKind) => number; painted: () => void }) {
    this.scroller = o.scroller;
    this.spacer = o.spacer;
    this.create = o.create;
    this.heightOf = o.heightOf;
    this.painted = o.painted;
    this.scroller.addEventListener('scroll', () => this.schedule(), { passive: true });
    new ResizeObserver((entries) => {
      this.viewHeight = entries[0].contentRect.height;
      this.schedule();
    }).observe(this.scroller);
  }

  /** `glide`: the rows move to their new places instead of jumping (used when a file changed its group). */
  setRows(rows: Row[], glide = false): void {
    // what the reader is looking at stays where it is when something is added above it
    const y = this.scroller.scrollTop;
    const anchor = y > 0 ? this.rows[this.at(y)] : undefined;
    const offset = anchor ? y - this.tops[this.at(y)] : 0;

    this.rows = rows;
    this.tops = new Float64Array(rows.length + 1);
    this.index.clear();
    for (let i = 0; i < rows.length; i++) {
      this.tops[i + 1] = this.tops[i] + this.heightOf(rows[i].kind);
      this.index.set(rows[i].key, i);
    }
    this.spacer.style.height = `${this.tops[rows.length] + TAIL}px`;

    const at = anchor ? this.index.get(anchor.key) : undefined;
    if (at !== undefined && this.tops[at] + offset !== y) this.scroller.scrollTop = this.tops[at] + offset;
    else if (glide) this.settle();
    this.paint(true);
  }

  patch(keys: Iterable<string>): void {
    for (const k of keys) this.live.get(k)?.view.bind(k, this.index.get(k) as number);
  }

  patchAll(): void {
    this.patch(this.live.keys());
  }

  isLive(key: string): boolean {
    return this.live.has(key);
  }

  scrollTo(key: string): void {
    const i = this.index.get(key);
    if (i === undefined) return;
    const s = this.scroller;
    const lead = this.heightOf('group');
    if (this.tops[i] < s.scrollTop + lead) s.scrollTop = Math.max(0, this.tops[i] - lead);
    else if (this.tops[i + 1] > s.scrollTop + this.viewHeight) s.scrollTop = this.tops[i + 1] - this.viewHeight + 8;
    this.paint(false);
  }

  private settle(): void {
    clearTimeout(this.settleTimer);
    this.scroller.classList.add('settle');
    this.settleTimer = window.setTimeout(() => this.scroller.classList.remove('settle'), 280);
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint(false);
    });
  }

  /** Index of the row at height y. */
  private at(y: number): number {
    let lo = 0;
    let hi = this.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.tops[mid + 1] <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private paint(rebind: boolean): void {
    const y = this.scroller.scrollTop;
    const height = this.viewHeight || this.scroller.clientHeight;
    const from = Math.max(0, this.at(y) - OVERSCAN);
    const to = Math.min(this.rows.length, this.at(y + height) + OVERSCAN + 1);

    const wanted = new Set<string>();
    for (let i = from; i < to; i++) wanted.add(this.rows[i].key);
    for (const [key, row] of this.live) {
      if (wanted.has(key)) continue;
      this.live.delete(key);
      row.view.el.hidden = true;
      this.pool[row.kind].push(row.view);
    }

    for (let i = from; i < to; i++) {
      const { key, kind } = this.rows[i];
      let row = this.live.get(key);
      const fresh = !row;
      if (!row) {
        let view = this.pool[kind].pop();
        if (!view) {
          view = this.create(kind);
          this.spacer.appendChild(view.el);
        }
        row = { kind, view };
        this.live.set(key, row);
      }
      if (fresh || rebind) row.view.bind(key, i);
      const place = `translateY(${this.tops[i]}px)`;
      const { el } = row.view;
      if (el.style.transform !== place) el.style.transform = place;
      if (fresh) el.hidden = false;
    }
    this.painted();
  }
}
