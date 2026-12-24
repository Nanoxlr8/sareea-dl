/**
 * runs.log: one line for every start and every end of the app, with the reason, so "it was gone again" can be answered.
 * Also what the next start has to know: did the last run end properly, did the user quit on purpose, does the graphics
 * driver keep failing. Written at once (an exit has no time for later) and kept short. Never holds a link, a file name or
 * the text of an error, only fixed words, error names and places in our own code.
 */
import fs from 'node:fs';
import path from 'node:path';

export type StartReason = 'manual' | 'sign-in' | 'keep-alive';
/** 'quit': the user wanted it. 'update': the installer asked. 'session end': Windows shuts down or the user signs out. */
export type ExitReason = 'quit' | 'update' | 'session end' | 'unexpected';

const KEEP_LINES = 400;
const ALIVE_MS = 5 * 60_000;

/** "TypeError ERR_X at main.cjs:120:7": enough to find the bug, nothing of what the app was working on. */
export function errorPlace(e: unknown): string {
  if (!(e instanceof Error)) return typeof e;
  const code = (e as NodeJS.ErrnoException).code;
  const at = /([\w.-]+\.(?:cjs|js|ts):\d+:\d+)/.exec((e.stack ?? '').split('\n').slice(1).join('\n'));
  return [e.name.replace(/[^\w]/g, '').slice(0, 40), typeof code === 'string' && /^\w{1,60}$/.test(code) ? code : '', at ? `at ${at[1]}` : ''].filter(Boolean).join(' ');
}

export class RunLog {
  /** The last run ended without a word: a crash, a power cut, or something closed it. */
  readonly crashed: boolean;
  /** The user quit on purpose and has not started the app since. */
  readonly quitByUser: boolean;
  /** How often the graphics process died in the last run. */
  readonly gpuFailures: number;

  private readonly file: string;
  private readonly now: () => Date;
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private ended = false;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.file = path.join(dir, 'runs.log');
    this.now = now;
    let lines: string[] = [];
    try {
      fs.mkdirSync(dir, { recursive: true });
      lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean);
      if (lines.length > KEEP_LINES) fs.writeFileSync(this.file, lines.slice(-KEEP_LINES / 2).join('\n') + '\n');
    } catch {
      /* the first run, or a folder that cannot be written: the app must start anyway */
    }
    const at = lines.findLastIndex((l) => /^\S+ start /.test(l));
    const lastRun = at < 0 ? [] : lines.slice(at);
    const exit = lastRun.find((l) => /^\S+ exit /.test(l));
    this.crashed = lastRun.length > 0 && !exit;
    this.quitByUser = exit !== undefined && / exit quit$/.test(exit);
    this.gpuFailures = lastRun.filter((l) => / GPU process gone/.test(l)).length;
  }

  start(reason: StartReason, version: string): void {
    if (this.crashed) this.write(`note the last run ended without a word, last seen alive ${this.lastAlive()}`);
    this.write(`start ${reason} ${version}`);
    this.started = true;
    // The time of the file says until when the app was alive, without filling it.
    this.timer = setInterval(() => {
      const t = this.now();
      fs.utimes(this.file, t, t, () => undefined);
    }, ALIVE_MS);
    this.timer.unref();
  }

  note(text: string): void {
    this.write(`note ${text}`);
  }

  /** The first reason counts. */
  exit(reason: ExitReason, detail = ''): void {
    if (!this.started || this.ended) return;
    this.ended = true;
    if (this.timer) clearInterval(this.timer);
    this.write(`exit ${reason}${detail && ` ${detail}`}`);
  }

  private lastAlive(): string {
    try {
      return fs.statSync(this.file).mtime.toISOString();
    } catch {
      return 'unknown';
    }
  }

  private write(text: string): void {
    try {
      fs.appendFileSync(this.file, `${this.now().toISOString()} ${text}\n`, { flush: true });
    } catch {
      /* a full disk must not stop the app */
    }
  }
}
