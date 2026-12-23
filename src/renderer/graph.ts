/** Canvas drawing. Sizes come from a ResizeObserver and colours are cached, so drawing never asks the browser for layout. */
import type { SegmentView } from '../app/api.ts';
import { rtl } from './i18n.ts';

const colors = new Map<HTMLCanvasElement, string>();

/** The theme changed: read the colours again on the next draw. */
export function forgetColors(): void {
  colors.clear();
}

export class Surface {
  width = 0;
  height = 0;
  readonly g: CanvasRenderingContext2D;
  readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement, draw: () => void) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d') as CanvasRenderingContext2D;
    new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      this.width = width;
      this.height = height;
      canvas.width = Math.round(width * devicePixelRatio);
      canvas.height = Math.round(height * devicePixelRatio);
      this.g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      draw();
    }).observe(canvas);
  }

  /** The canvas's own CSS colour, as rgb(). */
  get color(): string {
    let c = colors.get(this.canvas);
    if (c === undefined) {
      c = getComputedStyle(this.canvas).color;
      colors.set(this.canvas, c);
    }
    return c;
  }
}

/** A speed curve over time, filled down to the baseline. Newest on the right in English, on the left in Arabic. */
export function drawSpeed(s: Surface, samples: readonly number[]): void {
  const { g, width: w, height: h } = s;
  if (w === 0) return;
  g.clearRect(0, 0, w, h);
  if (samples.length < 2) return;
  const top = Math.max(...samples, 1);
  const step = w / (samples.length - 1);
  const x = (i: number): number => (rtl() ? w - i * step : i * step);
  const y = (v: number): number => h - 1.5 - (v / top) * (h - 5);
  g.beginPath();
  g.moveTo(x(0), y(samples[0]));
  for (let i = 1; i < samples.length; i++) {
    const mid = (x(i) + x(i - 1)) / 2;
    g.bezierCurveTo(mid, y(samples[i - 1]), mid, y(samples[i]), x(i), y(samples[i]));
  }
  g.lineWidth = 1.75;
  g.lineJoin = 'round';
  g.strokeStyle = s.color;
  const quiet = samples.every((v) => v === 0);
  g.globalAlpha = quiet ? 0.28 : 1;
  g.stroke();
  if (quiet) {
    g.globalAlpha = 1;
    return;
  }
  g.lineTo(x(samples.length - 1), h);
  g.lineTo(x(0), h);
  g.closePath();
  const fade = g.createLinearGradient(0, 0, 0, h);
  const clear = s.color.replace(/^rgba?\(([^,]+,[^,]+,[^,)]+).*$/, 'rgba($1, 0)');
  fade.addColorStop(0, s.color);
  fade.addColorStop(1, clear);
  g.globalAlpha = 0.24;
  g.fillStyle = fade;
  g.fill();
  g.globalAlpha = 1;
}

/** The whole file as one strip: what is done is filled, with a solid tip where a connection is writing now. */
export function drawParts(s: Surface, segments: readonly SegmentView[], size: number): void {
  const { g, width: w, height: h } = s;
  if (w === 0) return;
  g.clearRect(0, 0, w, h);
  const x = (byte: number): number => (rtl() ? w - (byte / size) * w : (byte / size) * w);
  g.fillStyle = s.color;
  for (const seg of segments) {
    const a = x(seg.start);
    const b = x(Math.min(seg.pos, seg.end + 1));
    g.globalAlpha = seg.active ? 0.62 : 1;
    if (a !== b) g.fillRect(Math.min(a, b), 0, Math.abs(b - a), h);
    if (seg.active) {
      g.globalAlpha = 1;
      g.fillRect(b - (rtl() ? 0 : 3), 0, 3, h);
    }
  }
  g.globalAlpha = 1;
}
