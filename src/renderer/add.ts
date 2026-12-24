/** The Add dialog: any text goes in, every link in it becomes a line that is checked with the site, then all start together. */
import type { AddManyRequest, AddPrefill, ProbeInfo, RefusalCode } from '../app/api.ts';
import { categoryOf } from '../app/categories.ts';
import { extractLinks, MAX_LINKS } from '../app/links.ts';
import { api } from './api.ts';
import { openDialog } from './dialogs.ts';
import { button, h, hostOf, iconButton, label, ltr, nameFromUrl, setName, setText } from './dom.ts';
import { icon } from './icons.ts';
import { sizeText, t, tn } from './i18n.ts';
import { live } from './state.ts';
import { refusalText, toast } from './toasts.ts';
import { stepper } from './widgets.ts';

/** Links asked at the same time, and at all: a pattern of 500 files does not need 500 answers before it can start. */
const PROBES_AT_ONCE = 4;
const PROBES_MAX = 60;

interface Line {
  url: string;
  wanted: boolean;
  info: ProbeInfo | null;
  error: RefusalCode | null;
  state: 'waiting' | 'checking' | 'known' | 'failed' | 'skipped';
  el: HTMLElement | null;
  draw: () => void;
}

let open: { append: (text: string) => void } | null = null;
/** Links the browser sent while the dialog was busy with another one. Each has its own sign-in, so they are asked one by one. */
const queue: AddPrefill[] = [];

export function openAdd(o: { text?: string; prefill?: AddPrefill } = {}): void {
  if (open) {
    if (o.prefill) queue.push(o.prefill);
    else if (o.text) open.append(o.text);
    return;
  }
  const prefill = o.prefill ?? null;
  const token = prefill?.bridgeToken ?? null;

  let lines: Line[] = [];
  let checking = 0;
  let dir: string | null = null;
  let connections = live.settings.defaultConnections;

  // ---- parts
  const text = h('textarea', 'inp');
  text.rows = prefill ? 2 : 3;
  text.dir = 'ltr';
  text.spellcheck = false;
  text.placeholder = t('add.placeholder');
  text.setAttribute('aria-label', t('add.placeholder'));
  text.value = prefill?.url ?? o.text ?? '';
  const hint = h('p', 'sub', t('add.pattern'));

  const all = h('input', 'cb');
  all.type = 'checkbox';
  label(all, t('add.all'));
  const found = h('span', 'sub n');
  const allRow = h('label', 'lk-all', all, found);
  const list = h('div', 'lk-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', t('add.links'));

  const name = h('input', 'inp fname');
  name.type = 'text';
  name.dir = 'ltr'; // as in the list: the extension of an Arabic name stays at the end
  name.spellcheck = false;
  name.maxLength = 255;
  /** The name follows the link until it is typed over. */
  let named = false;
  const suggestName = (suggestion: string): void => {
    if (!named) name.value = suggestion;
  };
  name.addEventListener('input', () => {
    named = name.value.trim() !== '';
  });
  const nameField = h('label', 'field', h('span', 'cap', t('add.name')), name);
  const folderText = h('span', 'grow');
  const reset = iconButton('undo', t('add.reset'), () => {
    dir = null;
    drawFolder();
  }, 16);
  const folder = h('div', 'folder', icon('folder', 17), folderText, reset, button('btn small', null, t('add.browse'), () => void pickFolder()));
  const limit = h('input', 'inp narrow');
  limit.type = 'text';
  limit.inputMode = 'decimal';
  limit.dir = 'ltr';
  limit.setAttribute('aria-label', t('add.limit'));
  const startAt = h('input', 'inp');
  startAt.type = 'datetime-local';
  startAt.setAttribute('aria-label', t('add.startAt'));
  const sha = h('input', 'inp');
  sha.type = 'text';
  sha.dir = 'ltr';
  sha.spellcheck = false;
  sha.placeholder = t('add.hashPlaceholder');
  const shaFail = h('span', 'fail', t('add.hashBad'));
  shaFail.hidden = true;
  const shaField = h('label', 'field wide', h('span', 'cap', t('add.hash')), sha, shaFail);
  const extra = h(
    'details',
    'fold',
    h('summary', '', icon('chevron', 16), t('add.more')),
    h(
      'div',
      'opts extra',
      h('div', 'field', h('span', 'cap', t('add.limit')), h('span', 'with-unit', limit, t('limit.unit'))),
      h('label', 'field', h('span', 'cap', t('add.startAt')), startAt),
      shaField,
    ),
  );
  const options = h(
    'div',
    'opts',
    h('div', 'field', h('span', 'cap', t('add.folder')), folder),
    h('div', 'field', h('span', 'cap', t('add.connections')), stepper({ value: connections, min: 1, max: 16, name: t('add.connections'), change: (n) => (connections = n) })),
  );
  const cookie = h('p', 'sub cookie', icon('key', 15), t('add.cookie'));
  cookie.hidden = !prefill?.hasCookie;
  const total = h('span', 'sub n');
  total.setAttribute('aria-live', 'polite');
  const later = button('btn', null, t('add.later'), () => void submit(false));
  const now = button('btn primary', 'all', t('add.now'), () => void submit(true));

  // ---- lines
  /** The browser may know a better name than the link and the server. */
  const nameOf = (line: Line): string => (line.url === prefill?.url ? prefill.fileName : null) ?? line.info?.fileName ?? nameFromUrl(line.url);

  function lineView(line: Line, single: boolean): HTMLElement {
    const tile = h('div', 'tile');
    const nm = h('div', 'nm');
    const state = h('span', 'st');
    const size = h('span', 'n');
    const site = h('span', 'x', hostOf(line.url));
    const mid = h('div', 'mid', nm, h('div', 'meta', state, size, site));
    const box = h('input', 'cb');
    box.type = 'checkbox';
    box.checked = line.wanted;
    box.addEventListener('change', () => {
      line.wanted = box.checked;
      line.el?.classList.toggle('off', !line.wanted);
      drawTotals();
    });
    const el = single ? h('div', 'lk one', tile, mid) : h('label', 'lk', box, tile, mid);
    line.el = el;
    line.draw = () => {
      const shown = nameOf(line);
      const cat = categoryOf(shown);
      if (tile.dataset.c !== cat) {
        tile.dataset.c = cat;
        tile.replaceChildren(icon(cat, single ? 20 : 18));
      }
      setName(nm, shown);
      box.checked = line.wanted;
      box.setAttribute('aria-label', t('add.pick', { name: shown }));
      el.classList.toggle('off', !line.wanted);
      const bytes = line.info?.size ?? prefill?.size ?? null;
      state.className = `st${line.state === 'failed' ? ' err' : line.state === 'known' && line.info?.resumable === false ? ' warn' : ''}`;
      setText(state, line.state === 'failed' ? refusalText(line.error ?? 'unknown') : line.state === 'checking' || line.state === 'waiting' ? t('add.checking') : line.state === 'skipped' ? t('add.unchecked') : line.info?.resumable === false ? t('add.noResume') : '');
      setText(size, bytes !== null ? sizeText(bytes) : line.state === 'known' ? t('add.sizeUnknown') : '');
    };
    line.draw();
    return el;
  }

  function drawTotals(): void {
    const wanted = lines.filter((l) => l.wanted);
    const bytes = wanted.reduce((sum, l) => sum + (l.info?.size ?? 0), 0);
    setText(total, lines.length === 0 ? (text.value.trim() ? t('add.none') : '') : [tn('links', wanted.length), bytes > 0 ? sizeText(bytes) : ''].filter(Boolean).join(' \u00b7 '));
    setText(found, lines.length >= MAX_LINKS ? t('add.tooMany') : tn('links', lines.length));
    all.checked = wanted.length === lines.length;
    all.indeterminate = wanted.length > 0 && wanted.length < lines.length;
    now.disabled = later.disabled = wanted.length === 0;
  }

  function parse(): void {
    const known = new Map(lines.map((l) => [l.url, l]));
    lines = extractLinks(text.value).map(
      (url, i) => known.get(url) ?? { url, wanted: true, info: null, error: null, state: i < PROBES_MAX ? 'waiting' : 'skipped', el: null, draw: () => undefined },
    );
    const single = lines.length === 1;
    list.replaceChildren(...lines.map((l) => lineView(l, single)));
    list.hidden = lines.length === 0;
    allRow.hidden = lines.length < 2;
    hint.hidden = lines.length > 0;
    nameField.hidden = !single;
    shaField.hidden = !single;
    if (single) suggestName(nameOf(lines[0]));
    drawTotals();
    while (checking < PROBES_AT_ONCE && checkNext());
  }

  /** Start checking the next link, if there is one. */
  function checkNext(): boolean {
    const line = lines.find((l) => l.state === 'waiting');
    if (!line || !d.el.open) return false;
    line.state = 'checking';
    checking++;
    void check(line).finally(() => {
      checking--;
      checkNext();
    });
    return true;
  }

  async function check(line: Line): Promise<void> {
    const r = await api.probe({ url: line.url, bridgeToken: token && line.url === prefill?.url ? token : null });
    if (r.ok) {
      line.info = r.info;
      line.state = 'known';
    } else {
      line.error = r.error;
      line.state = 'failed';
      // a dead link in a long list is left out; a single one stays, because the site may only dislike the question
      if (lines.length > 1) line.wanted = false;
    }
    if (!lines.includes(line)) return;
    line.draw();
    if (lines.length === 1 && line.info) suggestName(nameOf(line));
    drawTotals();
  }

  function drawFolder(): void {
    reset.hidden = dir === null;
    const usual = live.settings.defaultDir;
    const shown = ltr('', dir ?? usual);
    folderText.replaceChildren(shown);
    folderText.title = dir ?? (live.settings.categorySubfolders ? t('add.folderSorted', { dir: usual }) : usual);
  }

  async function pickFolder(): Promise<void> {
    const r = await api.pickFolder();
    if (!r.ok || !r.dir) return;
    dir = r.dir;
    drawFolder();
  }

  async function submit(start: boolean): Promise<void> {
    const wanted = lines.filter((l) => l.wanted);
    if (wanted.length === 0) return;
    const single = lines.length === 1;
    const hash = sha.value.trim().toLowerCase();
    const badHash = single && hash !== '' && !/^[0-9a-f]{64}$/.test(hash);
    shaFail.hidden = !badHash;
    sha.setAttribute('aria-invalid', String(badHash));
    const mb = Number(limit.value.trim().replace(',', '.') || 0);
    const badLimit = !Number.isFinite(mb) || mb < 0 || mb > 9000;
    limit.setAttribute('aria-invalid', String(badLimit));
    if (badHash || badLimit) {
      extra.open = true;
      return (badHash ? sha : limit).focus();
    }
    const typedName = name.value.trim();
    const request: AddManyRequest = {
      items: wanted.map((l) => ({ url: l.url, fileName: single && typedName ? typedName : (l.info?.fileName ?? null) })),
      dir,
      connections,
      start,
      speedLimitKiBps: Math.round(mb * 1024),
      expectedSha256: single && hash ? hash : null,
      startAt: startAt.value ? new Date(startAt.value).toISOString() : null,
      bridgeToken: single ? token : null,
    };
    now.disabled = later.disabled = true;
    const r = await api.addMany(request);
    if (!r.ok) {
      drawTotals();
      toast(refusalText(r.error), { kind: 'error' });
      return;
    }
    d.close();
    const refused = r.results.filter((x) => !x.ok);
    const duplicates = refused.filter((x) => !x.ok && x.error === 'duplicate').length;
    if (duplicates > 0) toast(single ? t('refusal.duplicate') : tn('duplicates', duplicates));
    const other = refused.find((x) => !x.ok && x.error !== 'duplicate');
    if (other && !other.ok) toast(refusalText(other.error), { kind: 'error' });
  }

  // ---- behaviour
  text.addEventListener('input', parse);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || (!e.shiftKey && lines.length === 1 && !text.value.includes('\n')))) {
      e.preventDefault();
      void submit(true);
    }
  });
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void submit(true);
  });
  all.addEventListener('change', () => {
    for (const l of lines) {
      l.wanted = all.checked;
      l.draw();
    }
    drawTotals();
  });

  const d = openDialog(
    'add',
    t(prefill?.source === 'bridge' ? 'add.titleBrowser' : 'add.title'),
    {
      onClose: () => {
        open = null;
        const next = queue.shift();
        if (next) openAdd({ prefill: next });
      },
    },
    h('div', 'field', text, hint),
    h('div', 'lk-box', allRow, list),
    nameField,
    options,
    extra,
    cookie,
    h('div', 'foot', total, h('span', 'grow'), button('btn ghost', null, t('action.cancel'), () => d.close()), later, now),
  );
  open = {
    append: (more) => {
      text.value = `${text.value.trim()}\n${more}`.trim();
      parse();
    },
  };
  drawFolder();
  parse();
  if (lines.length > 0) now.focus();
  else text.focus();
}
