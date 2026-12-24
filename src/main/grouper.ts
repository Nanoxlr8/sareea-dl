/** Collects what happens within a few seconds, so ten finished files make one notification and not ten. Pure. */
export class Grouper<T> {
  private readonly delayMs: number;
  private readonly flush: (items: T[]) => void;
  private items: T[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(delayMs: number, flush: (items: T[]) => void) {
    this.delayMs = delayMs;
    this.flush = flush;
  }

  add(item: T): void {
    this.items.push(item);
    this.timer ??= setTimeout(() => {
      this.timer = null;
      const items = this.items;
      this.items = [];
      this.flush(items);
    }, this.delayMs);
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.items = [];
  }
}
