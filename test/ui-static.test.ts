/** Checks on the files of the interface: readable colours, no way to inject HTML, and a release without the sample data. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildRenderer } from '../scripts/build.mjs';
import { rmDir, tmpDir } from './helpers.ts';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer');
const read = (f: string): string => fs.readFileSync(path.join(dir, f), 'utf8');

type Rgba = [r: number, g: number, b: number, a: number];
function color(text: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(text.trim());
  if (hex) return [0, 2, 4].map((i) => Number.parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as Rgba;
  const m = /^rgba?\(([^)]+)\)$/.exec(text.trim());
  if (!m) throw new Error(`not a colour: ${text}`);
  const v = m[1].split(',').map(Number);
  return [v[0], v[1], v[2], v[3] ?? 1];
}
const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgba;
function light(c: Rgba): number {
  const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const tokens = new Map<string, [light: Rgba, dark: Rgba]>();
for (const m of read('tokens.css').matchAll(/--([\w-]+):\s*light-dark\(((?:[^()]|\([^()]*\))+?),\s*((?:[^(),]|\([^()]*\))+)\);/g)) tokens.set(m[1], [color(m[2]), color(m[3])]);

describe('contrast in both themes', () => {
  const token = (name: string, theme: 0 | 1): Rgba => {
    const t = tokens.get(name);
    assert.ok(t, `no token ${name}`);
    return t[theme];
  };
  /** Tints lie on a surface: "select/surface" is a selected row. */
  const ground = (spec: string, theme: 0 | 1): Rgba => {
    const [top, under] = spec.split('/');
    return under ? over(token(top, theme), token(under, theme)) : token(top, theme);
  };
  const check = (min: number, fronts: string[], grounds: string[]): void => {
    for (const theme of [0, 1] as const) {
      for (const f of fronts) {
        for (const g of grounds) {
          const back = ground(g, theme);
          const c = contrast(over(token(f, theme), back), back);
          assert.ok(c >= min, `${f} on ${g}, ${theme ? 'dark' : 'light'}: ${c.toFixed(2)} is under ${min}`);
        }
      }
    }
  };
  it('text reads at 4.5 to 1 or better', () => {
    check(4.5, ['text', 'text-2', 'text-3'], ['app', 'surface', 'raised', 'sunken', 'hover/surface', 'hover/app', 'hover/raised', 'select/surface', 'select/app', 'select/raised']);
    check(4.5, ['accent-text'], ['app', 'surface', 'raised', 'select/surface', 'select/app', 'select/raised']);
    check(4.5, ['warn', 'err'], ['surface', 'select/surface', 'hover/surface']);
    check(4.5, ['err'], ['app', 'raised']);
    check(4.5, ['ok'], ['surface']);
    check(4.5, ['text', 'text-2'], ['err-soft/surface', 'err-soft/app']);
    check(4.5, ['on-accent'], ['accent', 'accent-hover']);
  });
  it('shapes that carry meaning stand out at 3 to 1 or better', () => {
    check(3, ['stroke-strong'], ['surface', 'raised', 'sunken']);
    check(3, ['bar'], ['surface', 'track']);
    check(3, ['t-compressed', 't-documents', 't-music', 't-programs', 't-video', 't-other'], ['surface', 'raised']);
  });
});

describe('the page', () => {
  const code = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
  it('never parses text as HTML and has no inline style or script', () => {
    for (const f of code) assert.doesNotMatch(read(f), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|setAttribute\(\s*'style'/, f);
    for (const f of ['index.html', 'mini.html']) {
      assert.doesNotMatch(read(f), /\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)/, f);
      assert.match(read(f), /default-src 'self'; script-src 'self'; style-src 'self'/, f);
    }
  });
  it('animates only what the graphics card can move', () => {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.css'))) {
      for (const m of read(f).matchAll(/transition:([^;]+);/g)) {
        for (const part of m[1].split(/,(?![^(]*\))/)) assert.match(part.trim(), /^(opacity|transform|translate|scale|rotate|background-color|color|overlay|display|stroke-dashoffset|none)\b/, `${f}: ${part.trim()}`);
      }
    }
  });
});

describe('bundles', () => {
  const out = tmpDir('sareea-ui-');
  after(() => rmDir(out));
  it('the sample data is in the test flavour and not in the release', async () => {
    fs.mkdirSync(path.join(out, 'r'));
    fs.mkdirSync(path.join(out, 't'));
    await buildRenderer(path.join(out, 'r'), false);
    await buildRenderer(path.join(out, 't'), true);
    const js = (d: string): string => fs.readFileSync(path.join(out, d, 'app.js'), 'utf8') + fs.readFileSync(path.join(out, d, 'mini.js'), 'utf8');
    const left = (d: string): string[] => ['sareeaMock', 'SAREEA_TEST_HOOKS', 'holiday-video', 'course-week', '203.0.113'].filter((x) => js(d).includes(x));
    assert.ok(left('t').length >= 4);
    assert.deepEqual(left('r'), []);
    assert.deepEqual(fs.readdirSync(path.join(out, 'r')).sort(), ['app.js', 'index.html', 'mini.html', 'mini.js', 'styles.css']);
  });
});
