/**
 * The search box language. Pure.
 *   holiday 2026        every word has to be in the name or the link
 *   "week 07"           an exact phrase
 *   type:video          archive, document, music, app, video, other (also in Arabic)
 *   size>1gb size<20mb  compare the size
 *   site:example.com    the host contains this
 *   is:failed           failed, done, paused, queued, active
 *   -word -type:video   leave these out
 */
import type { ViewItem } from '../app/api.ts';
import type { Category } from '../app/categories.ts';
import { hostOf } from './dom.ts';

export type Predicate = (it: ViewItem) => boolean;

const TYPES: Record<string, Category> = {
  archive: 'compressed', archives: 'compressed', compressed: 'compressed', zip: 'compressed', 'مضغوط': 'compressed', 'مضغوطة': 'compressed',
  document: 'documents', documents: 'documents', doc: 'documents', 'مستند': 'documents', 'مستندات': 'documents',
  music: 'music', audio: 'music', 'موسيقى': 'music', 'صوت': 'music',
  app: 'programs', apps: 'programs', program: 'programs', programs: 'programs', 'برنامج': 'programs', 'برامج': 'programs',
  video: 'video', videos: 'video', 'فيديو': 'video',
  other: 'other', 'أخرى': 'other',
};

type State = 'failed' | 'done' | 'paused' | 'queued' | 'active';
const STATES: Record<string, State> = {
  failed: 'failed', error: 'failed', 'فاشل': 'failed', 'فشل': 'failed',
  done: 'done', completed: 'done', finished: 'done', 'مكتمل': 'done',
  paused: 'paused', 'متوقف': 'paused',
  queued: 'queued', waiting: 'queued', 'منتظر': 'queued',
  active: 'active', downloading: 'active', 'نشط': 'active',
};
const KEYS: Record<string, 'type' | 'site' | 'is'> = { type: 'type', 'نوع': 'type', site: 'site', 'موقع': 'site', is: 'is', 'حالة': 'is' };
const UNIT: Record<string, number> = { b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2, g: 1024 ** 3, gb: 1024 ** 3, t: 1024 ** 4, tb: 1024 ** 4 };

export function stateOf(it: ViewItem): State {
  switch (it.status) {
    case 'done': return 'done';
    case 'error':
    case 'cancelled': return 'failed';
    case 'paused': return it.held ? 'queued' : 'paused';
    case 'queued':
    case 'idle': return 'queued';
    default: return 'active';
  }
}

function term(word: string): Predicate | null {
  const size = /^(?:size|حجم)([<>])(\d+(?:\.\d+)?)([kmgt]?b?)$/i.exec(word);
  if (size) {
    const bytes = Number(size[2]) * (UNIT[size[3].toLowerCase()] ?? 1024 ** 2);
    return size[1] === '>' ? (it) => it.size !== null && it.size > bytes : (it) => it.size !== null && it.size < bytes;
  }
  const colon = word.indexOf(':');
  const key = colon > 0 ? KEYS[word.slice(0, colon)] : undefined;
  if (key) {
    const value = word.slice(colon + 1);
    if (!value) return null; // still typing
    if (key === 'site') return (it) => hostOf(it.url).toLowerCase().includes(value);
    if (key === 'type') {
      const c = TYPES[value];
      return c ? (it) => it.category === c : () => false;
    }
    const s = STATES[value];
    return s ? (it) => stateOf(it) === s : () => false;
  }
  return (it) => it.name.toLowerCase().includes(word) || it.url.toLowerCase().includes(word);
}

/** null when the text filters nothing. */
export function parseQuery(text: string): Predicate | null {
  const tests: Predicate[] = [];
  for (const m of text.toLowerCase().matchAll(/(-?)(?:"([^"]*)"?|(\S+))/g)) {
    const phrase = m[2];
    let word = phrase ?? m[3];
    let not = m[1] === '-';
    if (!not && phrase === undefined && word.startsWith('-') && word.length > 1) {
      not = true;
      word = word.slice(1);
    }
    if (!word || word === '-') continue;
    const p = phrase !== undefined ? (it: ViewItem) => it.name.toLowerCase().includes(phrase) || it.url.toLowerCase().includes(phrase) : term(word);
    if (p) tests.push(not ? (it) => !p(it) : p);
  }
  return tests.length === 0 ? null : (it) => tests.every((t) => t(it));
}
