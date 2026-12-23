/**
 * The two windows. The main one is created at once (Windows tells a window, not the app, that the session ends) but loads its
 * page only when it is shown for the first time, so a hidden start with Windows costs no page process. A page that crashes or
 * hangs is loaded again; the downloads run in the main process and never notice.
 */
import { app, BrowserWindow, nativeTheme, screen } from 'electron';
import type { NativeImage, WebContents } from 'electron';
import path from 'node:path';
import { APP_INDEX_URL, APP_MINI_URL } from '../app/app-scheme.ts';
import type { AddPrefill, AppStatus, Countdown, DetailView, ItemsBatch, ToastMessage } from '../app/api.ts';
import type { Settings } from '../app/settings.ts';
import { JsonFile } from '../files.ts';
import type { Logger } from './logger.ts';
import type { RunLog } from './run-log.ts';
import { fitBox, rateLimit, readWindowState } from './window-state.ts';
import type { WindowState } from './window-state.ts';

const SIZE = { width: 1180, height: 760 };
const MIN = { width: 760, height: 480 };
const MINI = { width: 320, height: 84 };
const MINI_MARGIN = 16;

export interface WindowsOptions {
  dataDir: string;
  icon: NativeImage;
  log: Logger;
  runs: RunLog;
  /** Closing the window hides it instead. */
  closeToTray(): boolean;
  /** The window was closed to the tray for the first time ever. */
  firstTimeInTray(): void;
  /** Somebody can (or can no longer) see the main window. */
  visible(on: boolean): void;
  miniChanged(open: boolean): void;
  /** Windows shuts down, the user signs out, or an installer wants the app closed. */
  sessionEnd(update: boolean): void;
  /** Test flavour: collects what the page prints as an error. */
  consoleErrors?: string[];
}

export class Windows {
  main: BrowserWindow | null = null;
  mini: BrowserWindow | null = null;
  quitting = false;

  private readonly o: WindowsOptions;
  private readonly file: JsonFile;
  private readonly state: WindowState;
  private readonly mayReload = rateLimit(3, 60_000);
  private page: 'none' | 'loading' | 'ready' = 'none';
  private painted = false;
  /** What happened before the page could listen. */
  private waiting: ((page: WebContents) => void)[] = [];

  constructor(o: WindowsOptions) {
    this.o = o;
    this.file = new JsonFile(path.join(o.dataDir, 'window.json'), { onError: (e) => o.log.warn(`could not save the window position: ${String(e)}`) });
    this.state = readWindowState(this.file.load().value);
    nativeTheme.on('updated', () => this.recolour());
  }

  // ------------------------------------------------------------ main window

  create(): BrowserWindow {
    const box = fitBox(this.state.main, this.screens(), MIN);
    const w = new BrowserWindow({
      ...(box ?? SIZE),
      minWidth: MIN.width,
      minHeight: MIN.height,
      show: false,
      title: 'Sareea DL',
      icon: this.o.icon,
      backgroundColor: background(),
      titleBarStyle: 'hidden',
      titleBarOverlay: captionButtons(),
      webPreferences: this.webPreferences(),
    });
    this.main = w;
    w.removeMenu();
    this.watchPage(w, 'the window');
    w.webContents.on('render-process-gone', () => {
      this.page = 'none';
      if (this.quitting || w.isDestroyed()) return;
      if (w.isVisible() && this.mayReload()) this.load();
      else if (w.isVisible()) this.o.log.error('the page keeps failing; it is loaded again when the window is opened next time');
    });
    w.on('ready-to-show', () => {
      this.painted = true;
    });
    const remember = () => {
      if (w.isDestroyed() || w.isMinimized()) return;
      this.state.main = w.getNormalBounds();
      this.state.maximized = w.isMaximized();
      this.save();
    };
    w.on('resized', remember);
    w.on('moved', remember);
    w.on('maximize', remember);
    w.on('unmaximize', remember);
    w.on('show', () => this.o.visible(true));
    w.on('restore', () => this.o.visible(true));
    w.on('hide', () => this.o.visible(false));
    w.on('minimize', () => this.o.visible(false));
    w.on('close', (e) => {
      if (this.quitting || !this.o.closeToTray()) return;
      e.preventDefault();
      w.hide();
      if (this.state.trayTold) return;
      this.state.trayTold = true;
      this.save();
      this.o.firstTimeInTray();
    });
    w.on('closed', () => {
      this.main = null;
      this.page = 'none';
      if (!this.quitting) app.quit(); // not kept next to the clock, and the mini window alone is no app
    });
    let update = false;
    w.on('query-session-end', (e) => {
      update = e.reasons?.includes('close-app') ?? false;
    });
    w.on('session-end', () => this.o.sessionEnd(update));
    return w;
  }

  /** Bring the main window to the front, loading its page if that has not happened yet. */
  show(): void {
    if (this.quitting) return;
    const w = this.main ?? this.create();
    if (this.page === 'none') this.load();
    const show = () => {
      if (w.isDestroyed() || this.quitting) return;
      if (w.isMinimized()) w.restore();
      if (!w.isVisible() && this.state.maximized) w.maximize();
      w.show();
      w.focus();
    };
    if (this.painted) return show();
    // The first picture is there before the window is, so nothing white flashes. A page that fails is shown as it is.
    w.once('ready-to-show', show);
    w.webContents.once('did-fail-load', show);
  }

  load(): void {
    const w = this.main;
    if (!w) return;
    this.page = 'loading';
    void w.loadURL(APP_INDEX_URL).catch(() => undefined); // a failure is logged by did-fail-load
  }

  // ------------------------------------------------------------ mini window

  showMini(on: boolean): void {
    if (!on) return void this.mini?.close();
    if (this.mini) return this.mini.showInactive();
    const area = screen.getPrimaryDisplay().workArea;
    const place = fitBox(this.state.mini && { ...this.state.mini, ...MINI }, this.screens(), MINI);
    const w = new BrowserWindow({
      ...MINI,
      x: place?.x ?? area.x + area.width - MINI.width - MINI_MARGIN,
      y: place?.y ?? area.y + area.height - MINI.height - MINI_MARGIN,
      show: false,
      title: 'Sareea DL',
      icon: this.o.icon,
      backgroundColor: background(),
      frame: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      webPreferences: this.webPreferences(),
    });
    this.mini = w;
    this.watchPage(w, 'the mini window');
    w.webContents.on('render-process-gone', () => {
      if (!this.quitting && !w.isDestroyed()) w.close(); // it is reopened from the tray
    });
    w.once('ready-to-show', () => w.showInactive());
    w.on('moved', () => {
      this.state.mini = w.getBounds();
      this.save();
    });
    w.on('closed', () => {
      this.mini = null;
      this.o.miniChanged(false);
    });
    void w.loadURL(APP_MINI_URL).catch(() => undefined);
    this.o.miniChanged(true);
  }

  // ------------------------------------------------------ events to the pages

  /** The page of the main window has registered its listeners. */
  pageReady(): void {
    this.page = 'ready';
    const page = this.main?.webContents;
    if (page) for (const send of this.waiting) send(page);
    this.waiting = [];
  }

  private live(): WebContents[] {
    return this.main && this.page === 'ready' ? [this.main.webContents] : [];
  }
  private everyone(): WebContents[] {
    return this.mini ? [...this.live(), this.mini.webContents] : this.live();
  }
  /** For what must not get lost while the page is not there yet. */
  private soon(send: (page: WebContents) => void): void {
    const [page] = this.live();
    if (page) send(page);
    else if (this.waiting.length < 50) this.waiting.push(send);
  }

  items(batch: ItemsBatch): void {
    for (const c of this.live()) c.send('sareea:ev:items', batch);
  }
  detail(d: DetailView): void {
    for (const c of this.live()) c.send('sareea:ev:detail', d);
  }
  status(s: AppStatus): void {
    for (const c of this.everyone()) c.send('sareea:ev:status', s);
  }
  settings(s: Settings): void {
    for (const c of this.everyone()) c.send('sareea:ev:settings', s);
  }
  countdown(v: Countdown | null): void {
    for (const c of this.everyone()) c.send('sareea:ev:countdown', v);
  }
  showAdd(p: AddPrefill): void {
    this.soon((c) => c.send('sareea:ev:showAdd', p));
  }
  toast(m: ToastMessage): void {
    this.soon((c) => c.send('sareea:ev:toast', m));
  }
  navigate(to: 'settings'): void {
    this.soon((c) => c.send('sareea:ev:navigate', to));
  }

  // ------------------------------------------------------------------ rest

  flush(): Promise<void> {
    return this.file.flush();
  }

  private save(): void {
    this.file.save(() => JSON.stringify(this.state, null, 2));
  }

  private screens() {
    return screen.getAllDisplays().map((d) => d.workArea);
  }

  private recolour(): void {
    this.main?.setBackgroundColor(background());
    this.main?.setTitleBarOverlay(captionButtons());
    this.mini?.setBackgroundColor(background());
  }

  private webPreferences(): Electron.WebPreferences {
    return {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    };
  }

  private watchPage(w: BrowserWindow, name: string): void {
    const { log, runs, consoleErrors } = this.o;
    const page = w.webContents;
    if (__SAREEA_TEST_HOOKS__ && consoleErrors) {
      page.on('console-message', (d) => {
        if (d.level === 'error') consoleErrors.push(String(d.message ?? '').slice(0, 200));
      });
      page.on('preload-error', (_e, p, err) => consoleErrors.push(`preload error ${p}: ${err.message}`));
    }
    // Visible in the log of every flavour, so a packaged build can be checked without a debugger.
    page.on('did-finish-load', () => log.info(`page loaded from ${page.getURL()}`));
    page.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (isMainFrame) log.error(`page failed to load (${code} ${description}): ${url}`);
    });
    page.on('render-process-gone', (_e, details) => {
      if (this.quitting) return;
      log.error(`the page process of ${name} is gone: ${details.reason}`);
      runs.note(`page process of ${name} gone: ${details.reason} (${details.exitCode})`);
    });
    // It has not answered for half a minute: end its process, which leads to the reload above.
    page.on('unresponsive', () => {
      runs.note(`page of ${name} does not answer`);
      page.forcefullyCrashRenderer();
    });
  }
}

const background = (): string => (nativeTheme.shouldUseDarkColors ? '#101217' : '#eef0f4');
const captionButtons = (): { color: string; symbolColor: string; height: number } => ({
  color: '#00000000',
  symbolColor: nativeTheme.shouldUseDarkColors ? '#eceef4' : '#141823',
  height: 48,
});
