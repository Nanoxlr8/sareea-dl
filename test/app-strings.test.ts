import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRtl, PLURALS, STRINGS, translate, translateCount } from '../src/app/strings.ts';
import type { StringKey } from '../src/app/strings.ts';
import { formatDateTime, formatRate, formatSize, formatSpan, percent } from '../src/app/fmt.ts';
import { redact } from '../src/app/redact.ts';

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
    for (const k of ['view.all', 'nav.settings', 'tray.quit', 'notify.done', 'finish.sleep'] as StringKey[]) {
      assert.match(STRINGS.ar[k], /[؀-ۿ]/, k);
    }
  });
  it('translate fills placeholders and only RTL languages are RTL', () => {
    assert.equal(translate('en', 'notify.clipBody', { name: 'a.zip' }), 'Click to add a.zip.');
    assert.ok(translate('ar', 'notify.clipBody', { name: 'a.zip' }).includes('a.zip'));
    assert.equal(isRtl('ar'), true);
    assert.equal(isRtl('en'), false);
  });
  it('every key the pages and the main process name exists', () => {
    const src = path.join(here, '..', 'src');
    const keys = new Set<string>([...enKeys, ...Object.keys(PLURALS.en)]);
    const used = new Set<string>();
    for (const dir of ['renderer', 'main']) {
      for (const f of fs.readdirSync(path.join(src, dir))) {
        const text = fs.readFileSync(path.join(src, dir, f), 'utf8');
        if (f.endsWith('.html')) for (const m of text.matchAll(/data-(?:i18n|text|label|title|placeholder)[\w-]*="([^"]+)"/g)) used.add(m[1]);
        if (f.endsWith('.ts')) for (const m of text.matchAll(/\b(?:t|tt|tn|tc)\('([a-zA-Z.]+)'/g)) used.add(m[1]);
      }
    }
    for (const k of used) assert.ok(keys.has(k), `missing string key ${k}`);
    assert.ok(used.size > 60, `only ${used.size} keys found`);
  });
  it('counts in the plural forms of each language', () => {
    assert.equal(translateCount('en', 'notifyDone', 1), '1 file finished');
    assert.equal(translateCount('en', 'notifyDone', 5), '5 files finished');
    assert.equal(translateCount('ar', 'notifyDone', 2), 'اكتمل ملفان');
    for (const lang of ['en', 'ar'] as const) assert.deepEqual(Object.keys(PLURALS[lang]).sort(), Object.keys(PLURALS.en).sort());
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
  it('formatSpan', () => {
    assert.equal(formatSpan(null), '');
    assert.equal(formatSpan(Number.POSITIVE_INFINITY), '');
    assert.equal(formatSpan(5), '5 s');
    assert.equal(formatSpan(94), '1 min 34 s');
    assert.equal(formatSpan(7500), '2 h 5 min');
  });
  it('formatDateTime is ISO-style', () => {
    assert.equal(formatDateTime(new Date(2026, 9, 20, 7, 5)), '2026-10-20 07:05');
    assert.equal(formatDateTime('not a date'), '');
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
