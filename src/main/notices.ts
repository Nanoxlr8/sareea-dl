/** Windows notifications. What happens within a few seconds is said in one message. */
import { Notification } from 'electron';
import type { ViewItem } from '../app/api.ts';
import type { Settings } from '../app/settings.ts';
import { translate, translateCount } from '../app/strings.ts';
import type { StringKey } from '../app/strings.ts';
import { Grouper } from './grouper.ts';

const GROUP_MS = 3000;

export interface NoticesOptions {
  settings(): Settings;
  open(): void;
  openFolder(id: string): void;
  retry(ids: string[]): void;
}

export class Notices {
  private readonly o: NoticesOptions;
  /** A notification that nobody refers to loses its click. */
  private readonly alive = new Set<Notification>();
  private readonly done = new Grouper<ViewItem>(GROUP_MS, (items) => this.sayDone(items));
  private readonly bad = new Grouper<ViewItem>(GROUP_MS, (items) => this.sayFailed(items));

  constructor(o: NoticesOptions) {
    this.o = o;
  }

  completed(v: ViewItem): void {
    if (this.o.settings().notifyOnComplete) this.done.add(v);
  }
  failed(v: ViewItem): void {
    if (this.o.settings().notifyOnError) this.bad.add(v);
  }

  stillRunning(): void {
    this.show(this.t('notify.trayTitle'), this.t('notify.trayBody'), () => this.o.open());
  }

  clipboardLink(name: string, add: () => void): void {
    this.show(this.t('notify.clipTitle'), this.t('notify.clipBody', { name }), add);
  }

  clear(): void {
    this.done.clear();
    this.bad.clear();
    for (const n of this.alive) n.removeAllListeners();
    this.alive.clear();
  }

  private t(key: StringKey, vars?: Record<string, string | number>): string {
    return translate(this.o.settings().language, key, vars);
  }

  private sayDone(items: ViewItem[]): void {
    const [first] = items;
    if (items.length > 1) return this.show(translateCount(this.o.settings().language, 'notifyDone', items.length), names(items), () => this.o.open());
    const folder = () => this.o.openFolder(first.id);
    this.show(this.t('notify.done'), first.name, folder, { text: this.t('notify.openFolder'), run: folder });
  }

  private sayFailed(items: ViewItem[]): void {
    const [first] = items;
    const retry = { text: this.t('notify.retry'), run: () => this.o.retry(items.map((i) => i.id)) };
    if (items.length > 1) return this.show(translateCount(this.o.settings().language, 'notifyFailed', items.length), names(items), () => this.o.open(), retry);
    const body = this.t('notify.failedBody', { name: first.name, reason: this.t(`error.${first.errorCode ?? 'unknown'}`) });
    // The same link would fail again: its row in the window asks for a new one.
    const renew = first.errorCode === 'expired' || first.errorCode === 'forbidden' || first.errorCode === 'webPage';
    this.show(this.t('notify.failed'), body, () => this.o.open(), renew ? { text: this.t('notify.renew'), run: () => this.o.open() } : retry);
  }

  private show(title: string, body: string, click: () => void, action?: { text: string; run: () => void }): void {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, actions: action ? [{ type: 'button', text: action.text }] : [] });
    this.alive.add(n);
    if (this.alive.size > 20) this.alive.delete(this.alive.values().next().value as Notification);
    n.on('click', click);
    if (action) n.on('action', action.run);
    n.on('close', () => this.alive.delete(n));
    n.show();
  }
}

const names = (items: ViewItem[]): string => items.slice(0, 3).map((i) => i.name).join('\n') + (items.length > 3 ? '\n...' : '');
