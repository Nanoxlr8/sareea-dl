/** Folder rules. The app runs on Windows; its tests also run elsewhere, on that system's own paths. Pure. */
import path from 'node:path';

const MAX_PATH = 1024;

/** The rules that belong to this path: Windows', except for "/..." on a system that has such paths. */
export function rulesOf(p: string): path.PlatformPath {
  return path.sep === '/' && p.startsWith('/') ? path.posix : path.win32;
}

/** A full folder path with nothing unusual in it: no device names, no "..", no alternate data streams. */
export function isAbsoluteFolder(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0 || p.length > MAX_PATH || p.includes('\0')) return false;
  if (p.split(/[\\/]/).some((part) => part === '..')) return false;
  if (rulesOf(p) === path.posix) return true;
  if (p.startsWith('\\\\.\\') || p.startsWith('\\\\?\\')) return false; // device and extended paths
  if (/[<>:"|?*]/.test(p.slice(2))) return false; // also blocks alternate data streams (C:\x:stream)
  return /^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(p);
}

function normal(p: string): string {
  const rules = rulesOf(p);
  const n = rules.normalize(p).replace(/[\\/]+$/, '');
  return rules === path.win32 ? n.toLowerCase() : n;
}

/** True if child is the same folder as parent or lies inside it (Windows: whatever the upper and lower case). */
export function isInsideDir(child: string, parent: string): boolean {
  const c = normal(child);
  const p = normal(parent);
  return c === p || c.startsWith(p + rulesOf(parent).sep);
}

/** A folder from the renderer is accepted only if it is the default folder tree or one the user picked in the folder dialog. */
export function isDirAllowed(dir: string, defaultDir: string, pickedDirs: Iterable<string>): boolean {
  if (!isAbsoluteFolder(dir)) return false;
  if (isInsideDir(dir, defaultDir)) return true;
  for (const p of pickedDirs) if (isInsideDir(dir, p)) return true;
  return false;
}
