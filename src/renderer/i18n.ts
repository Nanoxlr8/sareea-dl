/** The page's language: strings, plurals, sizes, times. Everything on screen is formatted here. */
import type { ViewItem } from '../app/api.ts';
import { formatRate, formatSize, formatSpan, percent } from '../app/fmt.ts';
import type { Language } from '../app/settings.ts';
import { isRtl, translate, translateCount } from '../app/strings.ts';
import type { PluralKey, StringKey } from '../app/strings.ts';

let lang: Language = 'en';
let time: Intl.DateTimeFormat;
let day: Intl.DateTimeFormat;
let full: Intl.DateTimeFormat;

export function setLanguage(next: Language): void {
  lang = next;
  // Western digits in both languages, like the numbers next to them
  const locale = next === 'ar' ? 'ar-EG-u-nu-latn' : undefined;
  time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
  day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
  full = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  document.documentElement.lang = next;
  document.documentElement.dir = isRtl(next) ? 'rtl' : 'ltr';
}
export const language = (): Language => lang;
export const rtl = (): boolean => isRtl(lang);

export const t = (key: StringKey, vars?: Record<string, string | number>): string => translate(lang, key, vars);
export const tn = (key: PluralKey, n: number, vars?: Record<string, string | number>): string => translateCount(lang, key, n, vars);

/** A size that stays put: "60 MB", not "60.0 MB". */
export const sizeText = (n: number | null): string => formatSize(n, lang).replace(/\.0+(?= )/, '');
export const rateText = (n: number): string => formatRate(n, lang) || formatRate(1024, lang).replace(/^\S+/, '0');
export const spanText = (s: number | null): string => formatSpan(s, lang);
/** "25.3 of 60 MB": the unit is written once when both share it. */
export function progressText(done: number, total: number | null): string {
  const a = formatSize(done, lang);
  if (total === null) return a;
  const b = sizeText(total);
  const [number, unit] = a.split(' ');
  return t('fact.of', { a: unit === b.split(' ')[1] ? number : a, b });
}
export const limitText = (kib: number): string => (kib > 0 ? sizeText(kib * 1024) + (lang === 'ar' ? '/ث' : '/s') : t('limit.none'));
/** Never rounded up: 99.96% is not done. */
export const percentText = (it: ViewItem, digits = 0): string => `${(Math.floor(percent(it.downloaded, it.size) * 10 ** digits) / 10 ** digits).toFixed(digits)}%`;

const DAY = 86_400_000;
export function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}
/** The time for today and yesterday (their group says which), the date for anything older. */
export function whenText(iso: string): string {
  const d = new Date(iso);
  return (d.getTime() >= startOfToday() - DAY ? time : day).format(d);
}
export const dateText = (iso: string): string => full.format(new Date(iso));
export function clockText(iso: string): string {
  const d = new Date(iso);
  return (d.getTime() < startOfToday() + DAY ? time : full).format(d);
}
/** Short week-day names, Sunday first. */
export function weekdays(): string[] {
  const f = new Intl.DateTimeFormat(lang, { weekday: lang === 'ar' ? 'long' : 'short' });
  return Array.from({ length: 7 }, (_, i) => f.format(new Date(2026, 1, 1 + i)));
}
