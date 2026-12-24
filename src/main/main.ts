/**
 * Electron main process: start and end of the app, and the wiring between the controller (all download logic), the windows,
 * the tray, the pages' requests (ipc-handlers.ts), the browser bridge and the OS. It also enforces the security rules (see
 * docs/security.md).
 *
 * Build flavours: __SAREEA_TEST_HOOKS__ is an esbuild define. It is false in the release build, so everything
 * guarded by it (the self-test, the test data folder, the test pipe names) is removed from the bundle before
 * it ships. scripts/check-release.mjs fails the release package if any hook string is left.
 */
import { app, dialog, Menu, nativeImage, nativeTheme, net, powerMonitor, protocol, safeStorage, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
// The esbuild "binary" loader turns the PNG into a Uint8Array at build time.
import iconPng from '../../assets/icon.png';
import { AppController } from './controller.ts';
import type { Platform } from './controller.ts';
import { BridgeServer, pipeNameFor } from './bridge.ts';
import { installIntegration, integrationState, removeIntegration, systemRegRunner } from './browser-integration.ts';
import { ClipboardWatch } from './clipboard-watch.ts';
import { COUNTDOWN_SECONDS } from './finish.ts';
import { registerIpc } from './ipc-handlers.ts';
import { KEEP_ALIVE_SWITCH, setKeepAlive, systemTaskRunner } from './keep-alive.ts';
import { LifeSign, pause } from './life-sign.ts';
import { Logger } from './logger.ts';
import { Notices } from './notices.ts';
import { Presence } from './presence.ts';
import { ProxyPassword, proxyRule } from './proxy.ts';
import { errorPlace, RunLog } from './run-log.ts';
import type { ExitReason, StartReason } from './run-log.ts';
import { runSelfTest } from './selftest.ts';
import { runShowcase } from './showcase.ts';
import { rateLimit } from './window-state.ts';
import { Windows } from './windows.ts';
import { setProxyResolver } from '../http.ts';
import { APP_SCHEME, resolveAppRequest } from '../app/app-scheme.ts';
import type { AddPrefill, AppStatus, Countdown, DetailView, IntegrationView, ItemsBatch, Result, ToastMessage, ViewItem } from '../app/api.ts';
import { EXTENSION_ID, HOST_EXE_NAME } from '../app/browser-integration.ts';
import { extractLinks, normalizeLink } from '../app/links.ts';
import type { Settings } from '../app/settings.ts';
import { translate } from '../app/strings.ts';
import type { StringKey } from '../app/strings.ts';
import { fileNameFromUrl } from '../filename.ts';
import { isPortable, resolveUserDataDir } from '../app/portable.ts';
import { readTestMode } from '../app/test-hooks.ts';
import type { TestMode } from '../app/test-hooks.ts';

const APP_ID = 'com.sareea.dl';
/** The installer starts the installed app with this and waits: the running copy saves everything and ends. */
const QUIT_SWITCH = '--quit';

const argv = process.argv.slice(1);
const startReason: StartReason = argv.includes(KEEP_ALIVE_SWITCH) ? 'keep-alive' : argv.includes('--hidden') ? 'sign-in' : 'manual';

// Test flavour only (src/app/test-hooks.ts). In the release build this is the constant null and the helper is gone.
const TEST_MODE: TestMode | null = __SAREEA_TEST_HOOKS__ ? readTestMode(argv, process.env, process.pid) : null;
const SELF_TEST = __SAREEA_TEST_HOOKS__ && TEST_MODE !== null && TEST_MODE.selfTest;
const SHOWCASE = __SAREEA_TEST_HOOKS__ && TEST_MODE !== null && TEST_MODE.showcaseDir !== null;
// the README pictures are taken at 1.5x, whatever the screen's own scale is
if (__SAREEA_TEST_HOOKS__ && SHOWCASE) {
  app.commandLine.appendSwitch('force-device-scale-factor', '1.5');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
}

// A packaged app must not be started with debugging switches (the exe fuses already switch off the Node ones).
if (app.isPackaged && argv.some((a) => /^--(remote-debugging|inspect|debug)/i.test(a))) process.exit(1);

// The window's page is served from app://sareea/ (handler below). The scheme has to be registered before the app
// is ready. standard + secure gives the page a real origin and nothing more: no fetch API, no CORS, no service
// workers, no CSP bypass.
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true } }]);

app.setName('Sareea DL');
app.setAppUserModelId(APP_ID);
// The userData folder: the real one, or (test flavour only) a test folder / the self-test's throw-away profile, so a
// test never touches the real settings, queue or downloads.
app.setPath(
  'userData',
  TEST_MODE?.userData ?? resolveUserDataDir({ exeDir: path.dirname(process.execPath), appDataDir: app.getPath('appData'), fileExists: (p) => fs.existsSync(p) }),
);

const dataDir = app.getPath('userData');
const lifeSign = new LifeSign(path.join(dataDir, 'logs'));
let replacedHung = false;

/** Is there no other copy (any more)? */
function alone(ms: number): boolean {
  const until = Date.now() + ms;
  while (!app.requestSingleInstanceLock()) {
    if (Date.now() >= until) return false;
    pause(200);
  }
  return true;
}
if (!SELF_TEST && !SHOWCASE) {
  const before = lifeSign.stamp();
  let first = app.requestSingleInstanceLock(); // tells a running copy how this one was started (second-instance below)
  if (argv.includes(QUIT_SWITCH)) {
    alone(15_000);
    process.exit(0);
  }
  if (!first && lifeSign.endHung(before)) first = replacedHung = alone(15_000);
  if (!first) process.exit(0);
}

const runs = new RunLog(path.join(dataDir, 'logs'));
// The scheduled task looks every few minutes, but somebody who quit on purpose is left alone until the next sign-in.
if (startReason === 'keep-alive' && runs.quitByUser) process.exit(0);
runs.start(startReason, app.getVersion());
if (replacedHung) runs.note('the last run hung and was ended');
lifeSign.claim();
// A graphics driver that keeps failing takes the whole app with it in the end: draw without it this time.
if (runs.gpuFailures >= 3) {
  runs.note('hardware acceleration off, because the GPU process kept failing');
  app.disableHardwareAcceleration();
}

let controller: AppController;
let log: Logger;
let windows: Windows;
let presence: Presence | null = null;
let bridge: BridgeServer | null = null;
let quitting = false;
let exitReason: ExitReason = 'quit';
let pickDialogOpen = false;
const consoleErrors: string[] = [];

/** The only folder that app:// requests are mapped to (inside app.asar when packaged). */
const RENDERER_DIR = path.join(__dirname, 'renderer');
const ICON = nativeImage.createFromBuffer(Buffer.from(iconPng));

const tt = (key: StringKey, vars?: Record<string, string | number>): string => translate(controller.settings.language, key, vars);

const notices = new Notices({
  settings: () => controller.settings,
  open: () => windows.show(),
  openFolder: (id) => void controller.openFolder(id),
  retry: (ids) => void controller.resume(ids),
});

const clip = new ClipboardWatch((url) => {
  if (controller.queue.findUnfinished(url)) return;
  notices.clipboardLink(fileNameFromUrl(url) ?? url, () => {
    windows.show();
    windows.showAdd({ url, fileName: null, size: null, mime: null, bridgeToken: null, hasCookie: false, source: 'clipboard' });
  });
});

// ------------------------------------------------------------ OS integration

const THUMBNAIL = { width: 320, height: 320 };
const system32 = (...p: string[]): string => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...p);
// SetSuspendState with 'Suspend' sleeps even where hibernation is on; the well-known rundll32 call would hibernate.
const SLEEP_SCRIPT = "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)";

function runSystem(exe: string, args: string[]): void {
  execFile(exe, args, { windowsHide: true }, (e) => {
    if (e) log.error(`${path.basename(exe)} failed`, e);
  });
}

const platform: Platform = {
  openPath: (p) => shell.openPath(p),
  showItemInFolder: (p) => shell.showItemInFolder(p),
  writeClipboard: (text) => void clip.write(text).catch((e: unknown) => log.error('clipboard write failed', e)),
  confirmRisky: async (fileName) => {
    const opts = {
      type: 'warning' as const,
      buttons: [tt('dialog.riskyOpen'), tt('dialog.riskyCancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: tt('app.name'),
      message: tt('dialog.riskyTitle'),
      detail: tt('dialog.riskyText', { name: fileName }),
    };
    const r = windows.main ? await dialog.showMessageBox(windows.main, opts) : await dialog.showMessageBox(opts);
    return r.response === 0;
  },
  trashItem: (p) => shell.trashItem(p),
  thumbnail: async (p) => {
    const picture = await nativeImage.createThumbnailFromPath(p, THUMBNAIL).catch(() => null);
    return picture && !picture.isEmpty() ? picture.toDataURL() : null;
  },
  isOnline: () => net.isOnline(),
  finish: (action) => {
    if (action === 'quit') app.quit();
    else if (action === 'sleep') runSystem(system32('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', SLEEP_SCRIPT]);
    else runSystem(system32('shutdown.exe'), ['/s', '/t', '0']);
  },
};

async function addFromClipboard(): Promise<void> {
  const links = extractLinks(await clip.read());
  windows.show();
  windows.showAdd({ url: links.join('\n'), fileName: null, size: null, mime: null, bridgeToken: null, hasCookie: false, source: 'tray' });
}

// ------------------------------------------------------------------ security

/** Answers app://sareea/... from the renderer folder, and from nowhere else. */
function registerAppScheme(): void {
  const plain = (status: number): Response => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== 'GET') return plain(405);
    const r = resolveAppRequest(request.url, RENDERER_DIR);
    if (!r) {
      log.warn('refused an app:// request outside the renderer folder');
      return plain(404);
    }
    try {
      const data = await fs.promises.readFile(r.file);
      return new Response(data, { headers: { 'content-type': r.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
    } catch {
      return plain(404);
    }
  });
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setSpellCheckerLanguages([]); // else Chromium downloads a dictionary at every first start
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  // The UI itself never needs the network or the local disk: it is served from app://, and any request to http(s),
  // ws(s), ftp or file is cancelled and logged.
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*', 'file://*/*'] }, (details, cb) => {
    const origin = URL.canParse(details.url) ? new URL(details.url).origin : 'unknown';
    log.warn(`blocked a page request to ${origin === 'null' ? 'a local file' : origin}`);
    cb({ cancel: true });
  });
}

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (e) => e.preventDefault());
  contents.on('will-redirect', (e) => e.preventDefault());
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (normalizeLink(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
});

// ------------------------------------------------------ browser integration

function extensionDir(): string | null {
  return app.isPackaged ? path.join(process.resourcesPath, 'extension') : null;
}

async function integrationView(): Promise<Result<{ integration: IntegrationView }>> {
  const st = await integrationState({ dataDir, run: systemRegRunner() });
  return { ok: true, integration: { supported: app.isPackaged, chrome: st.chrome, edge: st.edge, extensionId: EXTENSION_ID, extensionDir: extensionDir() } };
}

function registerPages(password: ProxyPassword): void {
  registerIpc(
    controller,
    {
      mainPage: () => windows.main?.webContents ?? null,
      miniPage: () => windows.mini?.webContents ?? null,
      initialState: (sender) => controller.getInitialState(app.getVersion(), app.isPackaged, sender === windows.main?.webContents),
      pageReady: (sender) => {
        if (sender === windows.main?.webContents) {
          windows.pageReady();
          log.info('UI ready');
        }
        return { ok: true };
      },
      startDrag: async (id) => {
        const f = controller.finishedFile(id);
        if (!f.ok) return f;
        const icon = await app.getFileIcon(f.path).catch(() => ICON.resize({ width: 32, height: 32 }));
        windows.main?.webContents.startDrag({ file: f.path, icon });
        return { ok: true };
      },
      setProxyPassword: (value) => {
        if (!password.set(value)) return { ok: false, error: 'internal' };
        applyProxy(password);
        controller.setFlags({ proxyPasswordSet: value !== '' });
        return { ok: true };
      },
      pickFolder: async () => {
        if (pickDialogOpen || !windows.main) return { ok: true, dir: null };
        pickDialogOpen = true;
        try {
          const r = await dialog.showOpenDialog(windows.main, {
            title: tt('dialog.pickFolder'),
            defaultPath: controller.settings.defaultDir,
            properties: ['openDirectory', 'createDirectory'],
          });
          const dir = r.canceled ? null : (r.filePaths[0] ?? null);
          if (dir) controller.registerPickedDir(dir);
          return { ok: true, dir };
        } finally {
          pickDialogOpen = false;
        }
      },
      readClipboardUrl: async () => {
        const text = await clip.read();
        return { ok: true, url: /\s/.test(text) ? null : normalizeLink(text), links: extractLinks(text) };
      },
      showMini: (on) => {
        windows.showMini(on);
        return { ok: true };
      },
      showMain: () => {
        windows.show();
        return { ok: true };
      },
      getIntegration: integrationView,
      installIntegration: async () => {
        if (!app.isPackaged) return { ok: false, error: 'notPackaged' };
        const exePath = path.join(path.dirname(process.execPath), HOST_EXE_NAME);
        const r = fs.existsSync(exePath) ? await installIntegration({ exePath, dataDir, run: systemRegRunner() }) : { ok: false as const, error: 'the host program is missing next to the app' };
        if (!r.ok) {
          log.error(`browser integration not installed: ${r.error}`);
          return { ok: false, error: 'integration' };
        }
        log.info('browser integration installed');
        return integrationView();
      },
      removeIntegration: async () => {
        const r = await removeIntegration({ dataDir, run: systemRegRunner() });
        if (!r.ok) {
          log.error(`browser integration not removed: ${r.error}`);
          return { ok: false, error: 'integration' };
        }
        log.info('browser integration removed');
        return integrationView();
      },
      openExtensionFolder: async () => {
        const dir = extensionDir();
        if (!dir) return { ok: false, error: 'notPackaged' };
        return (await shell.openPath(dir)) ? { ok: false, error: 'fileMissing' } : { ok: true };
      },
    },
    log,
  );
}

// ------------------------------------------------------- settings side effects

let applied: Settings | null = null;

function applyProxy(password: ProxyPassword): void {
  setProxyResolver(proxyRule(controller.settings, password.value, (url) => session.defaultSession.resolveProxy(url)));
}

function applySettingsEffects(s: Settings, password: ProxyPassword): void {
  if (nativeTheme.themeSource !== s.theme) nativeTheme.themeSource = s.theme;
  if (applied?.startWithWindows !== s.startWithWindows) {
    if (app.isPackaged && process.platform === 'win32' && !TEST_MODE) {
      app.setLoginItemSettings({ openAtLogin: s.startWithWindows, args: ['--hidden'], name: APP_ID });
      void setKeepAlive(s.startWithWindows, { exe: process.execPath, dataDir, run: systemTaskRunner() })
        .catch(() => false)
        .then((ok) => {
          if (!ok) log.warn('Windows did not accept the change of the keep-alive task');
        });
    } else if (s.startWithWindows) log.info('start with Windows is only applied by the packaged app');
  }
  if (applied?.clipboardWatch !== s.clipboardWatch) clip.set(s.clipboardWatch);
  if (applied?.proxyMode !== s.proxyMode || applied.proxyUrl !== s.proxyUrl || applied.proxyUser !== s.proxyUser) applyProxy(password);
  applied = { ...s };
  presence?.update();
}

/** Company networks and some virus scanners sign with their own certificate, which only Windows knows. */
function trustSystemCertificates(): void {
  try {
    tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]);
  } catch (e) {
    log.warn(`the certificates of Windows could not be read: ${String(e)}`);
  }
}

/** Do not wait for the next try when the network is back. */
function watchNetwork(): void {
  let online = true;
  setInterval(() => {
    if (controller.queue.size === 0) return;
    const now = net.isOnline();
    if (now && !online) controller.queue.retryNow();
    online = now;
  }, 3000).unref();
  powerMonitor.on('resume', () => {
    log.info('the PC woke up');
    controller.queue.retryNow();
    controller.checkClock();
  });
}

// --------------------------------------------------------------- start and end

const mayNote = rateLimit(10, 60_000);
function unexpected(kind: string, e: unknown): void {
  if (mayNote()) runs.note(`${kind}: ${errorPlace(e)}`);
  log?.error(kind, e);
}
process.on('uncaughtException', (e) => unexpected('uncaught exception', e));
process.on('unhandledRejection', (e) => unexpected('unhandled rejection', e));
process.on('exit', (code) => runs.exit('unexpected', `code ${code}`)); // every known way out has said so before
app.on('child-process-gone', (_e, d) => {
  if (!quitting && d.reason !== 'clean-exit') runs.note(`${d.type} process gone: ${d.reason} (${d.exitCode})`);
});

app.on('second-instance', (_e, args) => {
  lifeSign.answer();
  if (args.includes(QUIT_SWITCH)) {
    exitReason = 'update';
    app.quit();
  } else if (!args.includes('--hidden') && !args.includes(KEEP_ALIVE_SWITCH)) windows?.show();
});
app.on('window-all-closed', () => app.quit());

/** Save everything; at most 8 seconds. */
async function saveAll(): Promise<void> {
  const timeout = new Promise<void>((r) => setTimeout(r, 8000));
  await Promise.race([Promise.all([controller.shutdown(), windows.flush()]), timeout]).catch((e: unknown) => log.error('could not save everything', e));
  await bridge?.stop();
  await log.flush();
}

app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  runs.exit(exitReason);
  if (!controller || !windows) return app.exit(0);
  windows.quitting = true;
  notices.clear();
  presence?.destroy();
  presence = null;
  void saveAll().finally(() => app.exit(0));
});

/** Windows gives a few seconds, and then ends the process. */
function sessionEnd(update: boolean): void {
  if (quitting) return;
  quitting = true;
  windows.quitting = true;
  runs.exit(update ? 'update' : 'session end');
  void saveAll();
}

function start(): void {
  Menu.setApplicationMenu(null);
  log = new Logger(path.join(dataDir, 'logs'), SELF_TEST || !app.isPackaged);
  log.info(`Sareea DL ${app.getVersion()} starting (${startReason}, ${app.isPackaged ? 'packaged' : 'development'}, Electron ${process.versions.electron})`);
  if (runs.crashed) log.warn('the last run ended without a word, see runs.log');

  registerAppScheme();
  hardenSession();
  trustSystemCertificates();
  const password = new ProxyPassword(path.join(dataDir, 'proxy-password'), safeStorage);

  const testDownloads = SELF_TEST ? path.join(dataDir, 'downloads') : null;
  controller = new AppController({
    dataDir,
    userProfile: process.env.USERPROFILE ?? os.homedir(),
    platform,
    log,
    // a portable copy leaves no trace in Windows unless it is told to
    settingsDefaults: isPortable(path.dirname(process.execPath), fs.existsSync) ? { startWithWindows: false } : undefined,
    settingsOverride: testDownloads ? { defaultDir: testDownloads, categorySubfolders: true, language: 'en', theme: 'light', proxyMode: 'none' } : undefined,
  });
  windows = new Windows({
    dataDir,
    icon: ICON,
    log,
    runs,
    closeToTray: () => controller.settings.closeToTray && presence !== null,
    firstTimeInTray: () => notices.stillRunning(),
    visible: (on) => {
      controller.setVisible(on);
      if (on) presence?.redrawButtons();
    },
    miniChanged: (miniOpen) => controller.setFlags({ miniOpen }),
    sessionEnd,
    consoleErrors: SELF_TEST ? consoleErrors : undefined,
  });

  controller.on('batch', (b: ItemsBatch) => windows.items(b));
  controller.on('detail', (d: DetailView) => windows.detail(d));
  controller.on('status', (s: AppStatus) => {
    windows.status(s);
    presence?.update();
  });
  controller.on('settings', (s: Settings) => {
    applySettingsEffects(s, password);
    windows.settings(s);
  });
  controller.on('completed', (v: ViewItem) => {
    if (!TEST_MODE?.selfTest) notices.completed(v);
  });
  controller.on('failed', (v: ViewItem) => {
    notices.failed(v);
    presence?.markFailed();
  });
  controller.on('prefill', (p: AddPrefill) => {
    windows.show();
    windows.showAdd(p);
  });
  controller.on('toast', (m: ToastMessage) => windows.toast(m));
  controller.on('countdown', (c: Countdown | null) => {
    if (c?.seconds === COUNTDOWN_SECONDS) windows.show(); // nobody should be surprised by a PC that shuts down
    windows.countdown(c);
  });

  registerPages(password);
  controller.setVisible(false);
  controller.setFlags({ proxyPasswordSet: password.value !== '' });
  const win = windows.create();
  win.on('focus', () => presence?.seen());

  if (!SELF_TEST && !SHOWCASE) {
    presence = new Presence({
      icon: ICON,
      settings: () => controller.settings,
      status: () => controller.getStatus(),
      window: () => windows.main,
      open: () => windows.show(),
      addFromClipboard: () => void addFromClipboard(),
      pauseAll: () => void controller.stopQueue(),
      resumeAll: () => void controller.startQueue(),
      setLimit: (speedLimitKiBps) => void controller.setSettings({ speedLimitKiBps }),
      setWhenFinished: (action) => void controller.setWhenFinished(action),
      showMini: (on) => windows.showMini(on),
      openSettings: () => {
        windows.show();
        windows.navigate('settings');
      },
      quit: () => app.quit(),
    });
  }
  applySettingsEffects(controller.settings, password);
  if (SELF_TEST) {
    if (TEST_MODE?.screenshotDir) win.once('ready-to-show', () => win.showInactive());
    controller.setVisible(true);
    windows.load();
  } else if (!SHOWCASE && startReason === 'manual') windows.show();
  controller.start(runs.crashed);
  watchNetwork();
}

async function startBridge(): Promise<BridgeServer> {
  const b = new BridgeServer({
    pipe: pipeNameFor(undefined, TEST_MODE?.pipeSuffix ?? ''),
    log,
    onAdd: (req) => controller.handleBridgeAdd(req),
  });
  if (!(await b.start())) controller.toast('error', 'bridgeFailed');
  return b;
}

void app.whenReady().then(async () => {
  start();
  bridge = await startBridge();

  if (__SAREEA_TEST_HOOKS__ && TEST_MODE !== null && (TEST_MODE.selfTest || TEST_MODE.showcaseDir !== null)) {
    const win = windows.main as Electron.BrowserWindow;
    let code: number;
    if (TEST_MODE.selfTest) {
      code = await runSelfTest({
        controller,
        win,
        mini: () => windows.mini,
        pipe: bridge.pipePath,
        log,
        outFile: TEST_MODE.selfTestOut,
        screenshotDir: TEST_MODE.screenshotDir,
        downloadDir: path.join(dataDir, 'downloads'),
        consoleErrors,
        packaged: app.isPackaged,
      });
    } else {
      win.show();
      code = await runShowcase({ win, log, outDir: TEST_MODE.showcaseDir as string });
    }
    quitting = true;
    runs.exit('quit');
    await saveAll();
    app.exit(code);
  }
});
