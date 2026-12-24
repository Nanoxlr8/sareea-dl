/** Offers to download a link to a file when one is copied. Electron has no event for a changed clipboard, so it looks once a second. */
import { clipboard } from 'electron';
import { looksLikeDownloadLink } from '../app/categories.ts';

const MAX_TEXT = 1_000_000;

export class ClipboardWatch {
  private readonly found: (url: string) => void;
  private last = '';
  private timer: NodeJS.Timeout | null = null;

  constructor(found: (url: string) => void) {
    this.found = found;
  }

  set(on: boolean): void {
    if (on === (this.timer !== null)) return;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!on) return;
    void this.read().then((t) => {
      this.last = t; // what is already there is not offered
    });
    let reading = false;
    this.timer = setInterval(() => {
      if (reading) return;
      reading = true;
      void this.read().then((text) => {
        reading = false;
        if (!text || text === this.last) return;
        this.last = text;
        if (looksLikeDownloadLink(text)) this.found(text);
      });
    }, 1000);
  }

  /** Our own "Copy link" is not offered back. */
  async write(text: string): Promise<void> {
    this.last = text;
    await clipboard.writeText(text);
  }

  async read(): Promise<string> {
    const text = await Promise.resolve(clipboard.readText()).catch(() => '');
    return text.length > MAX_TEXT ? '' : text.trim();
  }
}
