import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expandPattern, extractLinks, MAX_LINKS, normalizeLink } from '../src/app/links.ts';

describe('links in a text', () => {
  it('finds every http(s) link once, without the punctuation around it', () => {
    const text = 'See https://a.com/x.zip, (http://b.com/y.pdf) and "https://a.com/x.zip"!\nhttps://ar.com/ملف.pdf، ftp://no.com/z';
    assert.deepEqual(extractLinks(text), ['https://a.com/x.zip', 'http://b.com/y.pdf', 'https://ar.com/%D9%85%D9%84%D9%81.pdf']);
    assert.deepEqual(extractLinks('https://w.org/File_(1).zip'), ['https://w.org/File_(1).zip']);
    assert.deepEqual(extractLinks('nothing here'), []);
  });
  it('expands number patterns', () => {
    assert.deepEqual(expandPattern('https://a.com/f[08-11].zip'), ['08', '09', '10', '11'].map((n) => `https://a.com/f${n}.zip`));
    assert.deepEqual(expandPattern('https://a.com/[3-1]'), ['https://a.com/3', 'https://a.com/2', 'https://a.com/1']);
    assert.equal(expandPattern('https://a.com/s[1-2]e[1-3].mkv').length, 6);
    assert.equal(extractLinks('https://a.com/file[01-20].zip').length, 20);
    assert.equal(extractLinks('https://a.com/[1-999999]').length, MAX_LINKS);
  });
  it('normalizeLink takes one plain link only', () => {
    assert.equal(normalizeLink('HTTPS://A.com/x y'), 'https://a.com/x%20y');
    for (const s of ['', 'javascript:alert(1)', 'a.com/x', 'https://']) assert.equal(normalizeLink(s), null, s);
  });
});
