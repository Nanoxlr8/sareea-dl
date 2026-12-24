/**
 * Every request the two pages can make. Each handler has a literal channel name, checks the sender first and then its
 * own arguments; test/ipc-channels.test.ts checks this shape and that each channel belongs to exactly one preload method.
 */
import { ipcMain } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { APP_INDEX_URL, APP_MINI_URL } from '../app/app-scheme.ts';
import type { InitialState, IntegrationView, Result } from '../app/api.ts';
import {
  isTrustedSender, validateAddManyRequest, validateAddRequest, validateFlag, validateId, validateIds,
  validateItemOptions, validatePassword, validateProbeRequest, validateRemoveRequest, validateRenewRequest, validateReorderRequest,
  validateUndoToken, validateWatchId, validateWhenFinished,
} from '../app/ipc.ts';
import type { Checked } from '../app/ipc.ts';
import { validateSettingsPatch } from '../app/settings.ts';
import type { AppController } from './controller.ts';
import type { Logger } from './logger.ts';

/** What the pages ask of the app around the controller (windows, dialogs, clipboard, registry). */
export interface ShellActions {
  /** The windows' pages right now; null while a window does not exist. */
  mainPage(): WebContents | null;
  miniPage(): WebContents | null;
  initialState(sender: WebContents): InitialState;
  pageReady(sender: WebContents): Result;
  startDrag(id: string): Promise<Result>;
  setProxyPassword(password: string): Result;
  pickFolder(): Promise<Result<{ dir: string | null }>>;
  readClipboardUrl(): Promise<Result<{ url: string | null; links: string[] }>>;
  showMini(on: boolean): Result;
  showMain(): Result;
  getIntegration(): Promise<Result<{ integration: IntegrationView }>>;
  installIntegration(): Promise<Result<{ integration: IntegrationView }>>;
  removeIntegration(): Promise<Result<{ integration: IntegrationView }>>;
  openExtensionFolder(): Promise<Result>;
}

/** All that the mini window may ask for. */
const MINI_CHANNELS = new Set(['sareea:getState', 'sareea:ready', 'sareea:startQueue', 'sareea:stopQueue', 'sareea:showMain', 'sareea:showMini', 'sareea:cancelCountdown']);

const noArgs = (raw: unknown): Checked<undefined> => (raw === undefined ? { ok: true, value: undefined } : { ok: false, error: 'unexpected argument' });

export function registerIpc(controller: AppController, shell: ShellActions, log: Logger): void {
  function trusted(event: IpcMainInvokeEvent, channel: string): boolean {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame) return false;
    if (event.sender === shell.mainPage()) return isTrustedSender(frame.url, APP_INDEX_URL);
    if (event.sender === shell.miniPage()) return MINI_CHANNELS.has(channel) && isTrustedSender(frame.url, APP_MINI_URL);
    return false;
  }

  /** The first statement of every handler: the refusal to send back, or null when the call comes from one of our own pages. */
  function rejectUntrusted(event: IpcMainInvokeEvent, channel: string): Result | null {
    if (trusted(event, channel)) return null;
    log.warn(`rejected IPC ${channel} from an untrusted sender`);
    return { ok: false, error: 'invalid' };
  }

  function rejectInvalid(channel: string, error: string): Result {
    log.warn(`rejected IPC ${channel}: ${error}`);
    return { ok: false, error: 'invalid' };
  }

  /** Runs the action of a handler whose sender and arguments were already checked; a thrown error becomes a plain refusal. */
  async function perform(channel: string, action: () => Promise<unknown> | unknown): Promise<unknown> {
    try {
      return await action();
    } catch (e) {
      log.error(`IPC ${channel} failed`, e);
      return { ok: false, error: 'internal' };
    }
  }

  ipcMain.handle('sareea:getState', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:getState');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:getState', v.error);
    return perform('sareea:getState', () => shell.initialState(event.sender));
  });
  ipcMain.handle('sareea:ready', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:ready');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:ready', v.error);
    return perform('sareea:ready', () => shell.pageReady(event.sender));
  });
  ipcMain.handle('sareea:probe', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:probe');
    if (denied) return denied;
    const v = validateProbeRequest(raw);
    if (!v.ok) return rejectInvalid('sareea:probe', v.error);
    return perform('sareea:probe', () => controller.probeUrl(v.value));
  });
  ipcMain.handle('sareea:add', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:add');
    if (denied) return denied;
    const v = validateAddRequest(raw);
    if (!v.ok) return rejectInvalid('sareea:add', v.error);
    return perform('sareea:add', () => controller.addDownload(v.value));
  });
  ipcMain.handle('sareea:addMany', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:addMany');
    if (denied) return denied;
    const v = validateAddManyRequest(raw);
    if (!v.ok) return rejectInvalid('sareea:addMany', v.error);
    return perform('sareea:addMany', () => controller.addMany(v.value));
  });
  ipcMain.handle('sareea:pause', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:pause');
    if (denied) return denied;
    const v = validateIds(raw);
    if (!v.ok) return rejectInvalid('sareea:pause', v.error);
    return perform('sareea:pause', () => controller.pause(v.value));
  });
  ipcMain.handle('sareea:resume', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:resume');
    if (denied) return denied;
    const v = validateIds(raw);
    if (!v.ok) return rejectInvalid('sareea:resume', v.error);
    return perform('sareea:resume', () => controller.resume(v.value));
  });
  ipcMain.handle('sareea:remove', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:remove');
    if (denied) return denied;
    const v = validateRemoveRequest(raw);
    if (!v.ok) return rejectInvalid('sareea:remove', v.error);
    return perform('sareea:remove', () => controller.remove(v.value));
  });
  ipcMain.handle('sareea:undoRemove', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:undoRemove');
    if (denied) return denied;
    const v = validateUndoToken(raw);
    if (!v.ok) return rejectInvalid('sareea:undoRemove', v.error);
    return perform('sareea:undoRemove', () => controller.undoRemove(v.value));
  });
  ipcMain.handle('sareea:redownload', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:redownload');
    if (denied) return denied;
    const v = validateIds(raw);
    if (!v.ok) return rejectInvalid('sareea:redownload', v.error);
    return perform('sareea:redownload', () => controller.redownload(v.value));
  });
  ipcMain.handle('sareea:renewLink', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:renewLink');
    if (denied) return denied;
    const v = validateRenewRequest(raw);
    if (!v.ok) return rejectInvalid('sareea:renewLink', v.error);
    return perform('sareea:renewLink', () => controller.renewLink(v.value));
  });
  ipcMain.handle('sareea:reorder', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:reorder');
    if (denied) return denied;
    const v = validateReorderRequest(raw);
    if (!v.ok) return rejectInvalid('sareea:reorder', v.error);
    return perform('sareea:reorder', () => controller.reorder(v.value));
  });
  ipcMain.handle('sareea:setItemOptions', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:setItemOptions');
    if (denied) return denied;
    const v = validateItemOptions(raw);
    if (!v.ok) return rejectInvalid('sareea:setItemOptions', v.error);
    return perform('sareea:setItemOptions', () => controller.setItemOptions(v.value));
  });
  ipcMain.handle('sareea:computeHash', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:computeHash');
    if (denied) return denied;
    const v = validateId(raw);
    if (!v.ok) return rejectInvalid('sareea:computeHash', v.error);
    return perform('sareea:computeHash', () => controller.computeHash(v.value));
  });
  ipcMain.handle('sareea:thumbnail', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:thumbnail');
    if (denied) return denied;
    const v = validateId(raw);
    if (!v.ok) return rejectInvalid('sareea:thumbnail', v.error);
    return perform('sareea:thumbnail', () => controller.thumbnail(v.value));
  });
  ipcMain.handle('sareea:startDrag', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:startDrag');
    if (denied) return denied;
    const v = validateId(raw);
    if (!v.ok) return rejectInvalid('sareea:startDrag', v.error);
    return perform('sareea:startDrag', () => shell.startDrag(v.value));
  });
  ipcMain.handle('sareea:openFile', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:openFile');
    if (denied) return denied;
    const v = validateId(raw);
    if (!v.ok) return rejectInvalid('sareea:openFile', v.error);
    return perform('sareea:openFile', () => controller.openFile(v.value));
  });
  ipcMain.handle('sareea:openFolder', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:openFolder');
    if (denied) return denied;
    const v = validateId(raw);
    if (!v.ok) return rejectInvalid('sareea:openFolder', v.error);
    return perform('sareea:openFolder', () => controller.openFolder(v.value));
  });
  ipcMain.handle('sareea:copyLink', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:copyLink');
    if (denied) return denied;
    const v = validateId(raw);
    if (!v.ok) return rejectInvalid('sareea:copyLink', v.error);
    return perform('sareea:copyLink', () => controller.copyLink(v.value));
  });
  ipcMain.handle('sareea:startQueue', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:startQueue');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:startQueue', v.error);
    return perform('sareea:startQueue', () => controller.startQueue());
  });
  ipcMain.handle('sareea:stopQueue', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:stopQueue');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:stopQueue', v.error);
    return perform('sareea:stopQueue', () => controller.stopQueue());
  });
  ipcMain.handle('sareea:setWhenFinished', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:setWhenFinished');
    if (denied) return denied;
    const v = validateWhenFinished(raw);
    if (!v.ok) return rejectInvalid('sareea:setWhenFinished', v.error);
    return perform('sareea:setWhenFinished', () => controller.setWhenFinished(v.value));
  });
  ipcMain.handle('sareea:cancelCountdown', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:cancelCountdown');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:cancelCountdown', v.error);
    return perform('sareea:cancelCountdown', () => controller.cancelCountdown());
  });
  ipcMain.handle('sareea:setSettings', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:setSettings');
    if (denied) return denied;
    const v = validateSettingsPatch(raw);
    if (!v.ok) return rejectInvalid('sareea:setSettings', v.error);
    return perform('sareea:setSettings', () => controller.setSettings(v.value));
  });
  ipcMain.handle('sareea:setProxyPassword', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:setProxyPassword');
    if (denied) return denied;
    const v = validatePassword(raw);
    if (!v.ok) return rejectInvalid('sareea:setProxyPassword', v.error);
    return perform('sareea:setProxyPassword', () => shell.setProxyPassword(v.value));
  });
  ipcMain.handle('sareea:pickFolder', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:pickFolder');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:pickFolder', v.error);
    return perform('sareea:pickFolder', () => shell.pickFolder());
  });
  ipcMain.handle('sareea:readClipboardUrl', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:readClipboardUrl');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:readClipboardUrl', v.error);
    return perform('sareea:readClipboardUrl', () => shell.readClipboardUrl());
  });
  ipcMain.handle('sareea:watch', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:watch');
    if (denied) return denied;
    const v = validateWatchId(raw);
    if (!v.ok) return rejectInvalid('sareea:watch', v.error);
    return perform('sareea:watch', () => controller.watch(v.value));
  });
  ipcMain.handle('sareea:showMini', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:showMini');
    if (denied) return denied;
    const v = validateFlag(raw);
    if (!v.ok) return rejectInvalid('sareea:showMini', v.error);
    return perform('sareea:showMini', () => shell.showMini(v.value));
  });
  ipcMain.handle('sareea:showMain', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:showMain');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:showMain', v.error);
    return perform('sareea:showMain', () => shell.showMain());
  });
  ipcMain.handle('sareea:getIntegration', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:getIntegration');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:getIntegration', v.error);
    return perform('sareea:getIntegration', () => shell.getIntegration());
  });
  ipcMain.handle('sareea:installIntegration', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:installIntegration');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:installIntegration', v.error);
    return perform('sareea:installIntegration', () => shell.installIntegration());
  });
  ipcMain.handle('sareea:removeIntegration', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:removeIntegration');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:removeIntegration', v.error);
    return perform('sareea:removeIntegration', () => shell.removeIntegration());
  });
  ipcMain.handle('sareea:openExtensionFolder', async (event, raw: unknown) => {
    const denied = rejectUntrusted(event, 'sareea:openExtensionFolder');
    if (denied) return denied;
    const v = noArgs(raw);
    if (!v.ok) return rejectInvalid('sareea:openExtensionFolder', v.error);
    return perform('sareea:openExtensionFolder', () => shell.openExtensionFolder());
  });
}
