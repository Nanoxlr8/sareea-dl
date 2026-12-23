/** What can be done with downloads. Used by the rows, the menus, the selection bar, the details panel, the keys and the command list. */
import type { ViewItem } from '../app/api.ts';
import { api } from './api.ts';
import { askTrash, openRenew } from './dialogs.ts';
import { t, tn } from './i18n.ts';
import type { MenuEntry } from './menu.ts';
import { fixFor, isMovable } from './rows.ts';
import { store } from './state.ts';
import { canPause, canResume } from './store.ts';
import { attempt, toast } from './toasts.ts';

/** main accepts at most this many ids in one request. */
const CHUNK = 5000;
const UNDO_MS = 8000;

async function inChunks(ids: string[], send: (part: string[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < ids.length; i += CHUNK) await send(ids.slice(i, i + CHUNK));
}
const idsWhere = (ids: Iterable<string>, test: (it: ViewItem) => boolean): string[] => store.pick(ids).filter(test).map((it) => it.id);

export const pause = (ids: Iterable<string>): Promise<void> => inChunks(idsWhere(ids, canPause), (p) => attempt(api.pause(p)));
export const resume = (ids: Iterable<string>): Promise<void> => inChunks(idsWhere(ids, canResume), (p) => attempt(api.resume(p)));
export const open = (id: string): Promise<unknown> => attempt(api.openFile(id));
export const showInFolder = (id: string): Promise<unknown> => attempt(api.openFolder(id));
export const redownload = (ids: Iterable<string>): Promise<void> => inChunks([...ids], (p) => attempt(api.redownload(p)));

export async function copyLink(id: string): Promise<void> {
  if (await attempt(api.copyLink(id))) toast(t('toast.copied'), { kind: 'success' });
}

export function fix(it: ViewItem): void {
  const how = fixFor(it.errorCode);
  if (how === 'renew') openRenew(it);
  else if (how === 'redownload') void redownload([it.id]);
  else void resume([it.id]);
}

/** Leaves the list at once, with Undo. Files go to the Recycle Bin, and only after a question that names them. */
export async function remove(ids: Iterable<string>, deleteFile: boolean): Promise<void> {
  const items = store.pick(ids);
  if (items.length === 0) return;
  if (deleteFile && !(await askTrash(items))) return;
  const undo: string[] = [];
  let removed = 0;
  await inChunks(items.map((it) => it.id), async (part) => {
    const r = await attempt(api.remove({ ids: part, deleteFile }));
    if (!r) return;
    removed += part.length;
    if (r.undo) undo.push(r.undo);
  });
  if (removed === 0) return;
  toast(removed === 1 ? t('toast.removedOne', { name: items[0].name }) : tn('removed', removed), {
    ms: UNDO_MS,
    action: undo.length === 0 ? undefined : { label: t('action.undo'), run: () => void Promise.all(undo.map((token) => attempt(api.undoRemove(token)))) },
  });
}

/** Move rows inside the queue. `to`: one step, or in front of a given row (null = the end). */
export async function move(ids: string[], to: 'up' | 'down' | 'top' | { before: string | null }): Promise<void> {
  const line = store.order.filter((id) => isMovable(store.get(id)));
  const moving = line.filter((id) => ids.includes(id));
  if (moving.length === 0) return;
  const rest = line.filter((id) => !ids.includes(id));
  let before: string | null;
  if (typeof to === 'object') before = to.before;
  else if (to === 'top') before = rest[0] ?? null;
  else {
    const first = line.indexOf(moving[0]);
    const last = line.indexOf(moving[moving.length - 1]);
    if (to === 'up') {
      if (first === 0) return;
      before = line.slice(0, first).at(-1) as string;
    } else {
      const next = rest.find((id) => line.indexOf(id) > last);
      if (next === undefined) return;
      before = rest[rest.indexOf(next) + 1] ?? null;
    }
  }
  await attempt(api.reorder({ ids: moving, before }));
}

export function rowMenu(ids: string[], showDetails: () => void): MenuEntry[] {
  const items = store.pick(ids);
  const one = items.length === 1 ? items[0] : null;
  const out: MenuEntry[] = [];
  const section = (...e: MenuEntry[]): void => {
    if (e.length === 0) return;
    if (out.length > 0) out.push('-');
    out.push(...e);
  };

  if (one?.status === 'done') {
    section({ icon: 'open', label: t('action.open'), keys: 'Enter', run: () => void open(one.id) }, { icon: 'folder', label: t('action.folder'), run: () => void showInFolder(one.id) });
  } else {
    const main: MenuEntry[] = [];
    if (one?.status === 'error') {
      const how = fixFor(one.errorCode);
      main.push({ icon: how === 'renew' ? 'link' : 'retry', label: t(`action.${how}`), run: () => fix(one) });
      if (how === 'renew') main.push({ icon: 'retry', label: t('action.retry'), run: () => void resume([one.id]) });
    } else {
      if (items.some(canPause)) main.push({ icon: 'pause', label: t('action.pause'), keys: one ? 'Space' : undefined, run: () => void pause(ids) });
      if (items.some(canResume)) main.push({ icon: 'play', label: t(one?.held ? 'action.startNow' : 'action.resume'), keys: one ? 'Space' : undefined, run: () => void resume(ids) });
      if (one && one.status !== 'downloading') main.push({ icon: 'link', label: t('action.renew'), run: () => openRenew(one) });
    }
    section(...main);
  }

  if (items.length > 0 && items.every(isMovable)) {
    section(
      { icon: 'up', label: t('action.moveUp'), keys: 'Alt \u2191', run: () => void move(ids, 'up') },
      { icon: 'down', label: t('action.moveDown'), keys: 'Alt \u2193', run: () => void move(ids, 'down') },
      ...(one
        ? [
            { heading: t('action.priority') },
            ...(['high', 'normal', 'low'] as const).map((p) => ({ label: t(`priority.${p}`), checked: one.priority === p, run: () => void attempt(api.setItemOptions({ id: one.id, priority: p })) })),
          ]
        : []),
    );
  }

  if (one) {
    section(
      { icon: 'panel', label: t('list.details'), keys: 'Alt Enter', run: showDetails },
      { icon: 'copy', label: t('action.copyLink'), run: () => void copyLink(one.id) },
      ...(one.status === 'done' || (one.status === 'error' && fixFor(one.errorCode) !== 'redownload')
        ? [{ icon: 'retry' as const, label: t(one.status === 'done' ? 'action.redownload' : 'action.startOver'), run: () => void redownload([one.id]) }]
        : []),
    );
  }

  section({ icon: 'remove', label: t('action.remove'), keys: 'Del', run: () => void remove(ids, false) });
  if (items.some((it) => it.status === 'done')) out.push({ icon: 'trash', label: t('action.trash'), keys: 'Shift Del', danger: true, run: () => void remove(ids, true) });
  return out;
}
