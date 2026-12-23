/** Number, size, time formatting for the UI. Pure. Digits stay Western in every language. */
import type { Language } from './settings.ts';

const UNITS: Record<Language, string[]> = {
  en: ['B', 'KB', 'MB', 'GB', 'TB'],
  ar: ['بايت', 'ك.ب', 'م.ب', 'ج.ب', 'ت.ب'],
};
const PER_SEC: Record<Language, string> = { en: '/s', ar: '/ث' };

export function formatSize(n: number | null | undefined, lang: Language = 'en'): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return '';
  let v = n;
  let i = 0;
  while (v >= 1024 && i < UNITS.en.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${UNITS[lang][i]}`;
}

export function formatRate(bytesPerSec: number, lang: Language = 'en'): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  return formatSize(bytesPerSec, lang) + PER_SEC[lang];
}

const SPAN: Record<Language, [string, string, string, string]> = { en: ['d', 'h', 'min', 's'], ar: ['ي', 'س', 'د', 'ث'] };

/** A length of time in words, two units at most: "14 s", "1 min 34 s", "2 h 5 min". Empty when unknown. */
export function formatSpan(seconds: number | null | undefined, lang: Language = 'en'): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '';
  const [d, h, m, s] = SPAN[lang];
  const total = Math.round(seconds);
  if (total < 60) return `${total} ${s}`;
  if (total < 600) return `${Math.floor(total / 60)} ${m} ${total % 60} ${s}`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} ${m}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} ${h} ${minutes % 60} ${m}` : `${hours} ${h}`;
  return hours % 24 ? `${Math.floor(hours / 24)} ${d} ${hours % 24} ${h}` : `${Math.floor(hours / 24)} ${d}`;
}

/** ISO-style local date and time: 2026-10-20 14:32. Empty for an invalid date. */
export function formatDateTime(iso: string | number | Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function percent(downloaded: number, size: number | null): number {
  if (size === null || size <= 0) return 0;
  return Math.max(0, Math.min(100, (downloaded / size) * 100));
}
