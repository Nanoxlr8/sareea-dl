/** "When finished": after the last download, count down, then quit, sleep or shut down. Pure. */
import type { Countdown, WhenFinished } from '../app/api.ts';

export const COUNTDOWN_SECONDS = 60;

export interface FinishHooks {
  /** null = cancelled. */
  countdown(c: Countdown | null): void;
  perform(action: Countdown['action']): void;
  /** The chosen action changed by itself (used up or cancelled). */
  changed(): void;
}

export class FinishAction {
  action: WhenFinished = 'none';
  private readonly hooks: FinishHooks;
  private readonly tickMs: number;
  private busy = false;
  private seconds = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(hooks: FinishHooks, tickMs = 1000) {
    this.hooks = hooks;
    this.tickMs = tickMs;
  }

  set(action: WhenFinished): void {
    this.stop();
    this.action = action;
  }

  /** Call whenever something changed. `busy`: something runs, or will run by itself. */
  update(busy: boolean): void {
    if (busy) this.stop(); // new work: the action stays chosen for when that is done
    else if (this.busy && this.action !== 'none') this.start();
    this.busy = busy;
  }

  cancel(): void {
    this.stop();
    this.action = 'none';
    this.hooks.changed();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private start(): void {
    const action = this.action as Countdown['action'];
    this.seconds = COUNTDOWN_SECONDS;
    this.hooks.countdown({ action, seconds: this.seconds });
    this.timer = setInterval(() => {
      this.seconds--;
      if (this.seconds > 0) {
        this.hooks.countdown({ action, seconds: this.seconds });
        return;
      }
      this.stop();
      this.action = 'none'; // used once
      this.hooks.changed();
      this.hooks.perform(action);
    }, this.tickMs);
  }

  private stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    this.hooks.countdown(null);
  }
}
