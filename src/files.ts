import fs from 'node:fs';
import path from 'node:path';

/** What Windows answers while another program (a virus scanner, a backup) has the file open. */
export const LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

/** Virus scanners briefly lock freshly written files: try again for a moment before believing the error. */
export async function patiently<T>(fn: () => Promise<T>, tries = 10): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || !LOCK_CODES.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise((r) => setTimeout(r, 40 * i));
    }
  }
}

export interface Loaded {
  /** The parsed content, or null when there is no usable file. */
  value: unknown;
  /** The file was damaged; this is the backup copy (or nothing, when that was unusable too). */
  restored: boolean;
}

/**
 * A small JSON file that survives a crash or a power cut at any moment: the new content goes into a temporary file and
 * onto the disk first, the old file becomes "<name>.bak", then the new one takes its place. Saves are put off for a
 * moment and only the newest content is written, so a slow disk never builds up a queue of old versions. A damaged file
 * is put aside, never written over.
 */
export class JsonFile {
  readonly path: string;
  private readonly delayMs: number;
  private readonly onError: (e: unknown) => void;
  private readonly onSaved: () => void;
  private make: (() => string) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> | null = null;

  constructor(file: string, opts: { delayMs?: number; onError?: (e: unknown) => void; onSaved?: () => void } = {}) {
    this.path = path.resolve(file);
    this.delayMs = opts.delayMs ?? 1000;
    this.onError = opts.onError ?? (() => undefined);
    this.onSaved = opts.onSaved ?? (() => undefined);
  }

  load(): Loaded {
    const main = this.read(this.path);
    if (main.ok) return { value: main.value, restored: false };
    const backup = this.read(this.path + '.bak');
    if (main.missing) return { value: backup.ok ? backup.value : null, restored: false }; // stopped between the two renames, or a first start
    try {
      fs.renameSync(this.path, `${this.path}.damaged-${Date.now()}`);
    } catch {
      /* locked: the next save replaces it, the backup stays */
    }
    return { value: backup.ok ? backup.value : null, restored: true };
  }

  private read(file: string): { ok: true; value: unknown } | { ok: false; missing: boolean } {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      return typeof value === 'object' && value !== null ? { ok: true, value } : { ok: false, missing: false };
    } catch (e) {
      return { ok: false, missing: (e as NodeJS.ErrnoException).code === 'ENOENT' };
    }
  }

  /** `make` is called when the file is really written, so it gives the newest content. */
  save(make: () => string): void {
    this.make = make;
    if (this.timer || this.writing) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.write();
    }, this.delayMs);
  }

  /** Write what is waiting now. Resolves when it is on the disk. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    while (this.writing || this.make) await (this.writing ?? this.write());
  }

  private write(): Promise<void> {
    const make = this.make;
    if (!make) return Promise.resolve();
    this.make = null;
    this.writing = this.replace(make())
      .then(this.onSaved, this.onError)
      .then(() => {
        this.writing = null;
        if (this.make && !this.timer) this.save(this.make);
      });
    return this.writing;
  }

  private async replace(text: string): Promise<void> {
    const tmp = this.path + '.tmp';
    await fs.promises.mkdir(path.dirname(this.path), { recursive: true });
    const fh = await patiently(() => fs.promises.open(tmp, 'w'));
    try {
      await fh.writeFile(text);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await patiently(() => fs.promises.rename(this.path, this.path + '.bak')).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    await patiently(() => fs.promises.rename(tmp, this.path));
  }
}
