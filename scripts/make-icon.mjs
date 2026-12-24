// Draws the Sareea DL icon from scratch (no image libraries) and writes
// assets/icon.png and docs/images/icon.png (256 px), assets/icon.ico (16..256 px, PNG-compressed entries) and extension/icons/icon{16,32,48,128}.png.
// Run: node scripts/make-icon.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function crc32(buf) {
  let c;
  const table = (crc32.table ??= Array.from({ length: 256 }, (_, n) => {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  }));
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- the artwork: a blue tile with two chevrons, "down" and "fast" ---------------------------------
// Measured on a 32 unit grid, the same drawing as the mark in src/renderer/index.html.

const TILE = [0x1f, 0x55, 0xe5];
const UPPER = [0xa9, 0xc1, 0xff];
const LOWER = [0xff, 0xff, 0xff];

/** Small sizes get their own geometry: strokes a little heavier, tips on pixel edges, so 16 px is a sign and not a smudge. */
const GEOMETRY = {
  16: { half: 7, rise: 5.6, stroke: 4, upper: 7.4, lower: 17.4, radius: 7 },
  20: { half: 7.2, rise: 6.4, stroke: 4.4, upper: 7.4, lower: 16.8, radius: 7.4 },
  24: { half: 7, rise: 6.4, stroke: 4.2, upper: 7.5, lower: 17, radius: 7.6 },
};
const LARGE = { half: 7, rise: 6.5, stroke: 4, upper: 7.5, lower: 17, radius: 8 };

function toSegment(px, py, ax, ay, bx, by) {
  const t = Math.min(1, Math.max(0, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay));
}

/** Colour at a point of the 32 unit grid, or null outside the tile. */
function sample(x, y, g, shade) {
  const cx = Math.min(Math.max(x, g.radius), 32 - g.radius);
  const cy = Math.min(Math.max(y, g.radius), 32 - g.radius);
  if (Math.hypot(x - cx, y - cy) > g.radius) return null;
  // both halves are the same, so only one arm of each chevron is measured
  const mx = 16 - Math.abs(x - 16);
  const on = (top) => toSegment(mx, y, 16 - g.half, top, 16, top + g.rise) <= g.stroke / 2;
  if (on(g.lower)) return LOWER;
  if (on(g.upper)) return UPPER;
  if (!shade) return TILE;
  const k = (0.5 - y / 32) * 0.16; // a touch lighter at the top, a touch deeper at the foot
  return TILE.map((c) => c + (k > 0 ? (255 - c) * k : c * k));
}

function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const g = GEOMETRY[size] ?? LARGE;
  const n = size >= 128 ? 6 : 12; // samples per pixel side
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0];
      let hit = 0;
      for (let k = 0; k < n * n; k++) {
        const c = sample(((px + ((k % n) + 0.5) / n) * 32) / size, ((py + (Math.floor(k / n) + 0.5) / n) * 32) / size, g, size >= 48);
        if (!c) continue;
        hit++;
        for (let i = 0; i < 3; i++) sum[i] += c[i];
      }
      if (hit === 0) continue;
      const o = (py * size + px) * 4;
      for (let i = 0; i < 3; i++) buf[o + i] = Math.round(sum[i] / hit);
      buf[o + 3] = Math.round((hit / (n * n)) * 255);
    }
  }
  return encodePng(size, size, buf);
}

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const pngs = sizes.map((s) => render(s));

// ICO: header, directory, then the PNG images
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const dir = [];
sizes.forEach((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s;
  e[1] = s === 256 ? 0 : s;
  e.writeUInt16LE(1, 4); // planes
  e.writeUInt16LE(32, 6); // bpp
  e.writeUInt32LE(pngs[i].length, 8);
  e.writeUInt32LE(offset, 12);
  offset += pngs[i].length;
  dir.push(e);
});

fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
fs.writeFileSync(path.join(root, 'assets', 'icon.png'), pngs[pngs.length - 1]);
fs.writeFileSync(path.join(root, 'docs', 'images', 'icon.png'), pngs[pngs.length - 1]);
fs.writeFileSync(path.join(root, 'assets', 'icon.ico'), Buffer.concat([header, ...dir, ...pngs]));
// the browser extension uses the same artwork
fs.mkdirSync(path.join(root, 'extension', 'icons'), { recursive: true });
for (const s of [16, 32, 48, 128]) fs.writeFileSync(path.join(root, 'extension', 'icons', 'icon' + s + '.png'), pngs[sizes.indexOf(s)]);
console.log('wrote assets/icon.png, assets/icon.ico, docs/images/icon.png and extension/icons/', sizes.join(','));
