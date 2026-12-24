/**
 * Preload script (sandboxed), the same for the main window and the mini window. Exposes one small, fixed API to the page as
 * window.sareea. No generic "invoke any channel" function is exposed: each method maps to exactly one channel, and every
 * channel name is a string literal at its call site (so the pairing with the handlers in src/main/ipc-handlers.ts can
 * be read, and checked by test/ipc-channels.test.ts). The main process checks the sender and every argument again.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { AddPrefill, AppStatus, Countdown, DetailView, ItemsBatch, SareeaApi, ToastMessage } from '../app/api.ts';
import type { Settings } from '../app/settings.ts';

const nothing = (): void => undefined;

const api: SareeaApi = {
  getState: () => ipcRenderer.invoke('sareea:getState'),
  ready: () => ipcRenderer.invoke('sareea:ready'),
  probe: (req) => ipcRenderer.invoke('sareea:probe', req),
  add: (req) => ipcRenderer.invoke('sareea:add', req),
  addMany: (req) => ipcRenderer.invoke('sareea:addMany', req),
  pause: (ids) => ipcRenderer.invoke('sareea:pause', ids),
  resume: (ids) => ipcRenderer.invoke('sareea:resume', ids),
  remove: (req) => ipcRenderer.invoke('sareea:remove', req),
  undoRemove: (token) => ipcRenderer.invoke('sareea:undoRemove', token),
  redownload: (ids) => ipcRenderer.invoke('sareea:redownload', ids),
  renewLink: (req) => ipcRenderer.invoke('sareea:renewLink', req),
  reorder: (req) => ipcRenderer.invoke('sareea:reorder', req),
  setItemOptions: (req) => ipcRenderer.invoke('sareea:setItemOptions', req),
  computeHash: (id) => ipcRenderer.invoke('sareea:computeHash', id),
  thumbnail: (id) => ipcRenderer.invoke('sareea:thumbnail', id),
  startDrag: (id) => ipcRenderer.invoke('sareea:startDrag', id),
  openFile: (id) => ipcRenderer.invoke('sareea:openFile', id),
  openFolder: (id) => ipcRenderer.invoke('sareea:openFolder', id),
  copyLink: (id) => ipcRenderer.invoke('sareea:copyLink', id),
  startQueue: () => ipcRenderer.invoke('sareea:startQueue'),
  stopQueue: () => ipcRenderer.invoke('sareea:stopQueue'),
  setWhenFinished: (action) => ipcRenderer.invoke('sareea:setWhenFinished', action),
  cancelCountdown: () => ipcRenderer.invoke('sareea:cancelCountdown'),
  setSettings: (patch) => ipcRenderer.invoke('sareea:setSettings', patch),
  setProxyPassword: (password) => ipcRenderer.invoke('sareea:setProxyPassword', password),
  pickFolder: () => ipcRenderer.invoke('sareea:pickFolder'),
  readClipboardUrl: () => ipcRenderer.invoke('sareea:readClipboardUrl'),
  watch: (id) => ipcRenderer.invoke('sareea:watch', id),
  showMini: (on) => ipcRenderer.invoke('sareea:showMini', on),
  showMain: () => ipcRenderer.invoke('sareea:showMain'),
  getIntegration: () => ipcRenderer.invoke('sareea:getIntegration'),
  installIntegration: () => ipcRenderer.invoke('sareea:installIntegration'),
  removeIntegration: () => ipcRenderer.invoke('sareea:removeIntegration'),
  openExtensionFolder: () => ipcRenderer.invoke('sareea:openExtensionFolder'),
  onItems: (cb) => {
    if (typeof cb !== 'function') return nothing;
    const listener = (_e: IpcRendererEvent, v: ItemsBatch) => cb(v);
    ipcRenderer.on('sareea:ev:items', listener);
    return () => {
      ipcRenderer.removeListener('sareea:ev:items', listener);
    };
  },
  onStatus: (cb) => {
    if (typeof cb !== 'function') return nothing;
    const listener = (_e: IpcRendererEvent, v: AppStatus) => cb(v);
    ipcRenderer.on('sareea:ev:status', listener);
    return () => {
      ipcRenderer.removeListener('sareea:ev:status', listener);
    };
  },
  onSettings: (cb) => {
    if (typeof cb !== 'function') return nothing;
    const listener = (_e: IpcRendererEvent, v: Settings) => cb(v);
    ipcRenderer.on('sareea:ev:settings', listener);
    return () => {
      ipcRenderer.removeListener('sareea:ev:settings', listener);
    };
  },
  onDetail: (cb) => {
    if (typeof cb !== 'function') return nothing;
    const listener = (_e: IpcRendererEvent, v: DetailView) => cb(v);
    ipcRenderer.on('sareea:ev:detail', listener);
    return () => {
      ipcRenderer.removeListener('sareea:ev:detail', listener);
    };
  },
  onShowAdd: (cb) => {
    if (typeof cb !== 'function') return nothing;
    const listener = (_e: IpcRendererEvent, v: AddPrefill) => cb(v);
    ipcRenderer.on('sareea:ev:showAdd', listener);
    return () => {
      ipcRenderer.removeListener('sareea:ev:showAdd', listener);
    };
  },
  onToast: (cb) => {
    if (typeof cb !== 'function') return nothing;
    const listener = (_e: IpcRendererEvent, v: ToastMessage) => cb(v);
    ipcRenderer.on('sareea:ev:toast', listener);
    return () => {
      ipcRenderer.removeListener('sareea:ev:toast', listener);
    };
  },
  onCountdown: (cb) => {
    if (typeof cb !== 'function') return nothing;
    const listener = (_e: IpcRendererEvent, v: Countdown | null) => cb(v);
    ipcRenderer.on('sareea:ev:countdown', listener);
    return () => {
      ipcRenderer.removeListener('sareea:ev:countdown', listener);
    };
  },
  onNavigate: (cb) => {
    if (typeof cb !== 'function') return nothing;
    const listener = (_e: IpcRendererEvent, v: 'settings') => cb(v);
    ipcRenderer.on('sareea:ev:navigate', listener);
    return () => {
      ipcRenderer.removeListener('sareea:ev:navigate', listener);
    };
  },
};

contextBridge.exposeInMainWorld('sareea', Object.freeze(api));
