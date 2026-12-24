/** Finds links in pasted or dropped text and expands number patterns such as file[01-20].zip. Pure: also used by the page. */

export const MAX_LINKS = 500;

const PATTERN = /\[(\d{1,6})-(\d{1,6})\]/;

/**
 * "https://x/file[01-20].zip" gives 20 links; leading zeros keep the width ("[1-20]" gives 1, 2, ... 20). Several
 * patterns multiply. Counting down works too. Text without a pattern comes back as it is. Never more than `max`.
 */
export function expandPattern(url: string, max = MAX_LINKS): string[] {
  let out = [url];
  while (out.length > 0 && PATTERN.test(out[0])) {
    const next: string[] = [];
    for (const u of out) {
      const m = PATTERN.exec(u) as RegExpExecArray;
      const from = Number(m[1]);
      const to = Number(m[2]);
      const width = m[1].length > 1 && m[1].startsWith('0') ? m[1].length : 0;
      const step = from <= to ? 1 : -1;
      for (let n = from; next.length < max; n += step) {
        next.push(u.slice(0, m.index) + String(n).padStart(width, '0') + u.slice(m.index + m[0].length));
        if (n === to) break;
      }
      if (next.length >= max) break;
    }
    out = next;
  }
  return out;
}

/** An http(s) link in its normal form, or null. */
export function normalizeLink(text: string): string | null {
  if (text.length === 0 || text.length > 8192) return null;
  try {
    const u = new URL(text);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

function trimTail(link: string): string {
  let s = link;
  for (;;) {
    const last = s[s.length - 1];
    if (/[.,;:!?'"،؛؟»…]/.test(last)) s = s.slice(0, -1);
    else if ((last === ')' && !s.includes('(')) || (last === ']' && !s.includes('['))) s = s.slice(0, -1);
    else return s;
    if (s.length === 0) return s;
  }
}

/** Every http(s) link in any text, in order, without duplicates, patterns expanded, at most `max`. */
export function extractLinks(text: string, max = MAX_LINKS): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`{}|\\^«»]+/gi)) {
    for (const u of expandPattern(trimTail(m[0]), max)) {
      const link = normalizeLink(u);
      if (link) out.add(link);
      if (out.size >= max) return [...out];
    }
  }
  return [...out];
}
