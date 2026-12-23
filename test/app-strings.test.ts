import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRtl, PLURALS, STRINGS, translate, translateCount } from '../src/app/strings.ts';
import type { PluralKey, StringKey } from '../src/app/strings.ts';
import { formatRate, formatSpan, formatSize, percent } from '../src/app/fmt.ts';
import { redact } from '../src/app/redact.ts';
import { ERROR_CODES } from '../src/errors.ts';
import { pauseLeft, POPUP_STRINGS, popupLanguage } from '../src/extension/strings.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('strings table', () => {
  const enKeys = Object.keys(STRINGS.en) as StringKey[];
  it('has exactly the same keys in English and Arabic', () => {
    assert.deepEqual(Object.keys(STRINGS.ar).sort(), [...enKeys].sort());
  });
  it('has no empty strings', () => {
    for (const lang of ['en', 'ar'] as const) for (const k of enKeys) assert.ok(STRINGS[lang][k].trim().length > 0, `${lang}:${k}`);
  });
  it('uses the same placeholders in both languages', () => {
    for (const k of enKeys) assert.deepEqual(placeholders(STRINGS.ar[k]), placeholders(STRINGS.en[k]), k);
  });
  it('Arabic really is Arabic for the main labels', () => {
    for (const k of ['add.button', 'action.pause', 'view.video', 'nav.settings', 'error.expired'] as StringKey[]) {
      assert.match(STRINGS.ar[k], /[؀-ۿ]/, k);
    }
  });
  it('translate fills placeholders and only RTL languages are RTL', () => {
    assert.equal(translate('en', 'toast.removedOne', { name: 'a.zip' }), 'Removed a.zip');
    assert.ok(translate('ar', 'toast.removedOne', { name: 'a.zip' }).includes('a.zip'));
    assert.equal(isRtl('ar'), true);
    assert.equal(isRtl('en'), false);
  });
  it('counts in Arabic the way Arabic does', () => {
    const say = (n: number) => translateCount('ar', 'files', n);
    assert.deepEqual([1, 2, 3, 10, 11, 99, 100, 103].map(say), ['ملف واحد', 'ملفان', '3 ملفات', '10 ملفات', '11 ملفًا', '99 ملفًا', '100 ملف', '103 ملفات']);
    assert.deepEqual([0, 1, 2, 5000].map((n) => translateCount('en', 'files', n)), ['0 files', '1 file', '2 files', '5,000 files']);
  });
  it('has every form Arabic needs, for everything that is counted', () => {
    for (const k of Object.keys(PLURALS.ar) as PluralKey[]) for (const form of ['one', 'two', 'few', 'many', 'other'] as const) assert.ok(PLURALS.ar[k][form], `${k}.${form}`);
  });
  it('has a plain sentence for every error the engine can report', () => {
    for (const code of ERROR_CODES) for (const lang of ['en', 'ar'] as const) assert.ok(`error.${code}` in STRINGS[lang], `${lang} error.${code}`);
  });
  it('no string is left over: every key is used somewhere in the app', () => {
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|html)$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const src = path.join(here, '..', 'src');
    const code = files(src).filter((f) => !f.endsWith(path.join('app', 'strings.ts'))).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    // keys put together at run time: `error.${code}` uses everything under "error."
    const prefixes = new Set([...code.matchAll(/`([a-zA-Z]+(?:\.[a-zA-Z]+)*\.)\$\{/g)].map((m) => m[1]));
    const unused = enKeys.filter((k) => !code.includes(`'${k}'`) && !code.includes(`"${k}"`) && ![...prefixes].some((p) => k.startsWith(p)));
    const waitingForMain = /^(tray|notify|thumb|dialog)\./; // used by the main process
    assert.deepEqual(unused.filter((k) => !waitingForMain.test(k)), []);
  });
});

describe('popup words', () => {
  it('has the same keys and placeholders in both languages', () => {
    const { en, ar } = POPUP_STRINGS;
    assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
    for (const k of Object.keys(en) as (keyof typeof en)[]) assert.deepEqual(placeholders(ar[k]), placeholders(en[k]), k);
  });
  it('follows the language of the browser', () => {
    assert.deepEqual(['ar', 'ar-SA', 'en-US', 'arn', 'fr', ''].map(popupLanguage), ['ar', 'ar', 'en', 'en', 'en', 'en']);
    assert.deepEqual([1, 2, 5].map((n) => pauseLeft((k) => POPUP_STRINGS.ar[k], n)), ['دقيقة واحدة أخرى في المتصفح', 'دقيقتان أخريان في المتصفح', '5 دقائق أخرى في المتصفح']);
  });
});

describe('formatting', () => {
  it('formatSize', () => {
    assert.equal(formatSize(0), '0 B');
    assert.equal(formatSize(1023), '1023 B');
    assert.equal(formatSize(1536), '1.50 KB');
    assert.equal(formatSize(10 * 1024 * 1024), '10.0 MB');
    assert.equal(formatSize(150 * 1024 * 1024), '150 MB');
    assert.equal(formatSize(5 * 1024 ** 3), '5.00 GB');
    assert.equal(formatSize(null), '');
    assert.equal(formatSize(-1), '');
    assert.equal(formatSize(Number.NaN), '');
    assert.equal(formatSize(2048, 'ar'), '2.00 ك.ب');
  });
  it('formatRate', () => {
    assert.equal(formatRate(0), '');
    assert.equal(formatRate(1024 * 1024), '1.00 MB/s');
    assert.equal(formatRate(1024 * 1024, 'ar'), '1.00 م.ب/ث');
  });
  it('formatSpan says a length of time in two units at most', () => {
    assert.deepEqual([null, Number.POSITIVE_INFINITY, -1].map((n) => formatSpan(n)), ['', '', '']);
    assert.deepEqual([0, 14, 94, 599.6, 1500, 3600, 7500, 100_000].map((n) => formatSpan(n)), ['0 s', '14 s', '1 min 34 s', '10 min', '25 min', '1 h', '2 h 5 min', '1 d 3 h']);
    assert.equal(formatSpan(94, 'ar'), '1 د 34 ث');
  });
  it('percent is clamped and safe for unknown sizes', () => {
    assert.equal(percent(50, 200), 25);
    assert.equal(percent(300, 200), 100);
    assert.equal(percent(5, null), 0);
    assert.equal(percent(5, 0), 0);
  });
});

describe('redact', () => {
  it('drops query strings, fragments and credentials from URLs', () => {
    assert.equal(redact('GET https://example.com/a/b.zip?token=SECRET&x=1#frag failed'), 'GET https://example.com/a/b.zip?[redacted] failed');
    assert.equal(redact('see https://user:pw@example.com/x'), 'see https://[redacted]@example.com/x');
    assert.equal(redact('http://host/path'), 'http://host/path');
  });
  it('masks cookie and authorization header values', () => {
    assert.equal(redact('Cookie: sid=abc123; other=1'), 'Cookie: [redacted]');
    assert.equal(redact('set-cookie=abc'), 'set-cookie=[redacted]');
    assert.equal(redact('{"cookie":"sid=abc","userAgent":"x"}'.replace('"userAgent":"x"', '"u":1')).includes('abc'), false);
    assert.equal(redact('Authorization: Bearer abcdef123456'), 'Authorization: [redacted]');
    assert.equal(redact('proxy-authorization: Basic Zm9vOmJhcg=='), 'proxy-authorization: [redacted]');
  });
  it('masks bare bearer and basic tokens', () => {
    assert.equal(redact('token was Bearer abc.def-123_456'), 'token was Bearer [redacted]');
  });
  it('leaves ordinary text alone', () => {
    assert.equal(redact('download 3f2b8a3e finished: setup.exe'), 'download 3f2b8a3e finished: setup.exe');
  });
});
