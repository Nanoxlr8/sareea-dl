/** Line icons on a 24 px grid, one stroke width. Nodes are cloned from a cached template: cheaper than building one per row. */
const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const SHEET = 'M7 3.5h6.5L18 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1zM13.5 3.5V8H18';
const FRAME = 'M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z';

const PATHS = {
  // actions
  add: ['M12 5.5v13M5.5 12h13'],
  play: ['M8.5 6.2v11.6a.6.6 0 0 0 .9.5l9.3-5.8a.6.6 0 0 0 0-1L9.4 5.7a.6.6 0 0 0-.9.5z'],
  pause: ['M9 6v12M15 6v12'],
  close: ['M6.5 6.5l11 11M17.5 6.5l-11 11'],
  more: ['M6 12h.01M12 12h.01M18 12h.01'],
  trash: ['M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 11.5a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7'],
  remove: ['M4 6.5h16M4 12h8M4 17.5h7M15.5 13l5 5M20.5 13l-5 5'],
  folder: ['M3.5 17.5v-10A1.5 1.5 0 0 1 5 6h4l2 2.3h8a1.5 1.5 0 0 1 1.5 1.5v7.7A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z'],
  open: ['M13.5 5H19v5.5M19 5l-8 8M17 14v3.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 5 17.5v-9A1.5 1.5 0 0 1 6.5 7H10'],
  retry: ['M19 12a7 7 0 1 1-2.1-5L19 9M19 4.5V9h-4.5'],
  undo: ['M8.5 5L4.5 9l4 4M4.5 9h9.5a5 5 0 0 1 0 10h-3'],
  search: [circle(11, 11, 6), 'M15.5 15.5l4 4'],
  copy: ['M9 9h9.5a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1z', 'M5.5 15H5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1h9.5a1 1 0 0 1 1 1V5.5'],
  check: ['M5.5 12.5l4.5 4.5 9-10'],
  chevron: ['M8 10l4 4 4-4'],
  grip: ['M9 7h.01M9 12h.01M9 17h.01M15 7h.01M15 12h.01M15 17h.01'],
  up: ['M12 19V5.5M6.5 11L12 5.5l5.5 5.5'],
  down: ['M12 5v13.5M6.5 13l5.5 5.5 5.5-5.5'],
  // window and settings
  gear: ['M4 8h8.5M17.5 8H20M4 16h2.5M11.5 16H20', circle(15, 8, 2.5), circle(9, 16, 2.5)],
  rail: [FRAME, 'M9.5 5v14'],
  panel: [FRAME, 'M14.5 5v14'],
  mini: [FRAME, 'M12.5 12.5h5v4h-5z'],
  sort: ['M5 7h14M7.5 12h9M10 17h4'],
  rows: ['M4 6.5h16M4 12h16M4 17.5h16'],
  command: ['M5 7l5 5-5 5M12.5 17.5H19'],
  // meanings
  link: ['M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1'],
  gauge: ['M4.8 17.5a8.5 8.5 0 1 1 14.4 0M12 13.5l3.8-4.3'],
  alert: [circle(12, 12, 8.5), 'M12 8v4.7M12 16h.01'],
  clock: [circle(12, 12, 8.5), 'M12 7.5V12l3 2'],
  moon: ['M19.5 14.3A8 8 0 0 1 9.7 4.5a8 8 0 1 0 9.8 9.8z'],
  sun: [circle(12, 12, 3.5), 'M12 4v1.5M12 18.5V20M4 12h1.5M18.5 12H20M6.3 6.3l1.1 1.1M16.6 16.6l1.1 1.1M17.7 6.3l-1.1 1.1M7.4 16.6l-1.1 1.1'],
  power: ['M12 4v7.5M7.2 7a7.5 7.5 0 1 0 9.6 0'],
  bell: ['M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10.5 20.5h3'],
  globe: [circle(12, 12, 8.5), 'M3.5 12h17M12 3.5c5 5 5 12 0 17M12 3.5c-5 5-5 12 0 17'],
  shield: ['M12 3.5l7 2.5v5.5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2.3 2.3L15.3 10'],
  key: [circle(8.5, 15.5, 4), 'M11.5 12.5l7.5-7.5M15.5 8.5l3 3'],
  language: ['M4 6.5h10M9 4.5v2M12 6.5c-1 4-4 7-7.5 8.5M6.5 10c1.5 2.5 3.5 4 6 5M11.5 20l4.3-9.5L20 20M13 17h5.6'],
  tray: ['M4 14.5l2.5-8.5h11l2.5 8.5V18a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 14.5h4.5l1 2h5l1-2H20'],
  browser: [FRAME, 'M4 9.2h16M7 7.1h.01M9.5 7.1h.01'],
  calendar: ['M5 6h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM4 10.5h16M8.5 4v3.5M15.5 4v3.5'],
  network: ['M5 9.5a10 10 0 0 1 14 0M8 13a5.8 5.8 0 0 1 8 0M12 17h.01'],
  parts: ['M4 9.5h16v5H4zM9.3 9.5v5M14.7 9.5v5'],
  drag: ['M8 12.5V7.7a1.3 1.3 0 0 1 2.6 0V11M10.6 11V6.3a1.3 1.3 0 0 1 2.6 0V11M13.2 11V7.3a1.3 1.3 0 0 1 2.6 0v6.2a6 6 0 0 1-6 6c-2.3 0-3.5-1-4.6-3l-1.7-3.2a1.2 1.2 0 0 1 2-1.3L8 14'],
  // library views
  all: ['M12 4v10.5M7.5 10L12 14.5 16.5 10M5 19h14'],
  active: ['M13 3.5L5.5 13.5H12l-1 7 7.5-10H12z'],
  queue: ['M4 6.5h16M4 12h9.5M4 17.5h6M17 13v7M13.5 16.5h7'],
  done: [circle(12, 12, 8.5), 'M8.5 12.3l2.5 2.5 4.5-5'],
  failed: ['M12 4.5l8.3 14.5H3.7zM12 10v4M12 16.5h.01'],
  // file types
  compressed: ['M5 8h14v10.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM4 4.5h16V8H4zM10 12h4'],
  documents: [SHEET, 'M9.5 13h5M9.5 16.5h5'],
  music: ['M9 17.5V6.5l9.5-2v11', circle(6.5, 17.5, 2.5), circle(16, 15.5, 2.5)],
  programs: ['M5 4.5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1zM4 9h16M7 6.75h.01'],
  video: ['M5 5.5h14a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM10.5 9.3v5.4l4.5-2.7z'],
  other: [SHEET],
} satisfies Record<string, string[]>;

export type IconName = keyof typeof PATHS;

const NS = 'http://www.w3.org/2000/svg';
const templates = new Map<string, SVGSVGElement>();

function template(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  const attrs = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  for (const d of PATHS[name]) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    if (name === 'more' || name === 'grip') p.setAttribute('stroke-width', '2.5');
    svg.appendChild(p);
  }
  return svg;
}

export function icon(name: IconName, size = 18): SVGSVGElement {
  let t = templates.get(name);
  if (!t) {
    t = template(name);
    templates.set(name, t);
  }
  const n = t.cloneNode(true) as SVGSVGElement;
  if (name === 'rail' || name === 'panel') n.classList.add('flip');
  n.setAttribute('width', String(size));
  n.setAttribute('height', String(size));
  return n;
}
