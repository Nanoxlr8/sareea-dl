/** What the app shows outside its windows: tray icon and menu, taskbar progress and buttons. Also keeps the PC awake while downloading. */
import { Menu, nativeImage, nativeTheme, powerSaveBlocker, Tray } from 'electron';
import type { BrowserWindow, MenuItemConstructorOptions, NativeImage } from 'electron';
import type { AppStatus, WhenFinished } from '../app/api.ts';
import { formatRate } from '../app/fmt.ts';
import type { Settings } from '../app/settings.ts';
import { translate, translateCount } from '../app/strings.ts';
import type { StringKey } from '../app/strings.ts';

const LIMITS_KIB = [0, 512, 1024, 2048, 5120, 10_240];
const ACTIONS: WhenFinished[] = ['none', 'quit', 'sleep', 'shutdown'];

export interface PresenceOptions {
  icon: NativeImage;
  settings(): Settings;
  status(): AppStatus;
  window(): BrowserWindow | null;
  open(): void;
  addFromClipboard(): void;
  pauseAll(): void;
  resumeAll(): void;
  setLimit(kib: number): void;
  setWhenFinished(action: WhenFinished): void;
  showMini(on: boolean): void;
  openSettings(): void;
  quit(): void;
}

/** Is there something to stop? Else "Resume all" is the useful button. */
const busy = (s: AppStatus): boolean => s.active + s.waiting + s.queued > 0;

/** Taskbar progress for a status: value (2 = moving without an end) and colour, or null for none. Pure. */
export function taskbarOf(s: AppStatus, failed: boolean): { value: number; mode: 'normal' | 'paused' | 'error' | 'indeterminate' } | null {
  if (s.active + s.waiting === 0) return failed ? { value: 1, mode: 'error' } : null;
  const value = s.total > 0 ? Math.min(1, Math.round((s.downloaded / s.total) * 1000) / 1000) : null;
  if (s.active === 0) return { value: value || 1, mode: 'paused' }; // all of them wait for the network
  return value === null ? { value: 2, mode: 'indeterminate' } : { value, mode: 'normal' };
}

/** A pause or play sign for the taskbar button, drawn here because it has to fit the colour of the taskbar. */
function sign(kind: 'pause' | 'resume', dark: boolean): NativeImage {
  const n = 32;
  const px = Buffer.alloc(n * n * 4);
  for (let y = 6; y < 26; y++) {
    for (let x = 6; x < 26; x++) {
      const on = kind === 'pause' ? (x >= 8 && x < 13) || (x >= 19 && x < 24) : x >= 9 && x - 9 <= 16 - Math.abs(y - 15.5) * 1.7;
      if (on) px.fill(255, (y * n + x) * 4, (y * n + x) * 4 + 4);
    }
  }
  if (!dark) for (let i = 0; i < px.length; i += 4) px.fill(0, i, i + 3);
  return nativeImage.createFromBitmap(px, { width: n, height: n, scaleFactor: 2 });
}

export class Presence {
  private readonly o: PresenceOptions;
  private readonly tray: Tray;
  private readonly signs = new Map<string, NativeImage>();
  private menu: Menu | null = null;
  private blocker: number | null = null;
  private failed = false;
  private shown = { tip: '', bar: '', buttons: '' };

  constructor(o: PresenceOptions) {
    this.o = o;
    this.tray = new Tray(o.icon.resize({ width: 16, height: 16 }));
    this.tray.on('click', () => o.open());
    // Built when it is opened, so it is always right and never changes under the pointer.
    this.tray.on('right-click', () => {
      this.menu = Menu.buildFromTemplate(this.template());
      this.tray.popUpContextMenu(this.menu);
    });
    nativeTheme.on('updated', () => this.redrawButtons());
    this.update();
  }

  private t(key: StringKey, vars?: Record<string, string | number>): string {
    return translate(this.o.settings().language, key, vars);
  }

  private statusLine(s: AppStatus): string {
    const { language } = this.o.settings();
    if (s.active > 0) return [translateCount(language, 'active', s.active), formatRate(s.speed, language)].filter(Boolean).join(', ');
    return s.waiting > 0 ? translateCount(language, 'waiting', s.waiting) : this.t('tray.idle');
  }

  template(): MenuItemConstructorOptions[] {
    const { o } = this;
    const s = o.status();
    const { speedLimitKiBps: limit, language } = o.settings();
    const limits = LIMITS_KIB.includes(limit) ? LIMITS_KIB : [...LIMITS_KIB, limit].sort((a, b) => a - b);
    return [
      { label: this.statusLine(s), enabled: false },
      { label: this.t('tray.show'), click: () => o.open() },
      { type: 'separator' },
      { label: this.t('tray.addClipboard'), click: () => o.addFromClipboard() },
      busy(s) || s.paused === 0
        ? { label: this.t('tray.pauseAll'), enabled: busy(s), click: () => o.pauseAll() }
        : { label: this.t('tray.resumeAll'), click: () => o.resumeAll() },
      {
        label: this.t('tray.limit'),
        submenu: limits.map((kib) => ({
          label: kib === 0 ? this.t('tray.limitNone') : formatRate(kib * 1024, language).replace(/\.0+(?= )/, ''),
          type: 'radio' as const,
          checked: kib === limit,
          click: () => o.setLimit(kib),
        })),
      },
      { label: this.t('tray.mini'), type: 'checkbox', checked: s.miniOpen, click: () => o.showMini(!s.miniOpen) },
      {
        label: this.t('tray.whenFinished'),
        submenu: ACTIONS.map((a) => ({ label: this.t(`finish.${a}`), type: 'radio' as const, checked: a === s.whenFinished, click: () => o.setWhenFinished(a) })),
      },
      { type: 'separator' },
      { label: this.t('tray.settings'), click: () => o.openSettings() },
      { label: this.t('tray.quit'), click: () => o.quit() },
    ];
  }

  /** A download failed: the taskbar stays red until the window is looked at. */
  markFailed(): void {
    const w = this.o.window();
    if (w?.isFocused()) return;
    this.failed = true;
    this.update();
  }
  seen(): void {
    this.failed = false;
    this.update();
  }

  update(): void {
    const s = this.o.status();
    const line = s.active + s.waiting > 0 ? `${this.t('tray.tooltip')} - ${this.statusLine(s)}` : this.t('tray.tooltip');
    if (line !== this.shown.tip) this.tray.setToolTip((this.shown.tip = line));

    const w = this.o.window();
    const bar = taskbarOf(s, this.failed);
    const key = JSON.stringify(bar);
    if (w && key !== this.shown.bar) {
      this.shown.bar = key;
      if (bar) w.setProgressBar(bar.value, { mode: bar.mode });
      else w.setProgressBar(-1);
    }
    this.buttons(s);

    const awake = this.o.settings().keepAwake && s.active + s.waiting > 0;
    if (awake && this.blocker === null) this.blocker = powerSaveBlocker.start('prevent-app-suspension');
    else if (!awake && this.blocker !== null) {
      powerSaveBlocker.stop(this.blocker);
      this.blocker = null;
    }
  }

  /** Windows forgets the buttons and the progress of a window that was hidden. */
  redrawButtons(): void {
    this.shown.bar = '';
    this.shown.buttons = '';
    this.update();
  }

  private buttons(s: AppStatus): void {
    const w = this.o.window();
    if (process.platform !== 'win32' || !w?.isVisible()) return;
    const kind = busy(s) ? 'pause' : s.paused > 0 ? 'resume' : null;
    const key = `${kind} ${this.o.settings().language}`;
    if (key === this.shown.buttons) return;
    this.shown.buttons = key;
    if (!kind) return void w.setThumbarButtons([]);
    const dark = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI;
    const name = `${kind} ${dark}`;
    const icon = this.signs.get(name) ?? sign(kind, dark);
    this.signs.set(name, icon);
    w.setThumbarButtons([{ icon, tooltip: this.t(`thumb.${kind}`), click: () => (kind === 'pause' ? this.o.pauseAll() : this.o.resumeAll()) }]);
  }

  destroy(): void {
    if (this.blocker !== null) powerSaveBlocker.stop(this.blocker);
    this.tray.destroy();
  }
}
