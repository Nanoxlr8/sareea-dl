/**
 * Does the running copy still answer? A copy that hangs keeps the single-instance lock, so nothing else would ever replace
 * it. The running copy writes its process id into a small file and touches it whenever a second copy knocks (Electron's
 * 'second-instance'). The second copy waits for that touch: none for a long time means that the first one hangs, and it is
 * ended. Nothing is written in between, and without a readable file nobody is ever ended.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Longer than a PC short of memory needs to wake up an app it has put aside. */
const PATIENCE_MS = 40_000;

/** Wait without leaving the start of the program, which has nothing else to do yet. */
export function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export class LifeSign {
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, 'running');
  }

  /** This is now the running copy. */
  claim(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, String(process.pid));
    } catch {
      fs.rm(this.file, { force: true }, () => undefined); // an old id must not stay either
    }
  }

  answer(): void {
    const now = new Date();
    fs.utimes(this.file, now, now, () => undefined);
  }

  stamp(): number | null {
    try {
      return fs.statSync(this.file).mtimeMs;
    } catch {
      return null;
    }
  }

  /** `before`: the stamp from before this copy knocked. True if the running copy never answered and was ended. */
  endHung(before: number | null, patienceMs = PATIENCE_MS): boolean {
    if (before === null) return false;
    for (const end = Date.now() + patienceMs; Date.now() < end; pause(100)) if (this.stamp() !== before) return false;
    try {
      const pid = Number(fs.readFileSync(this.file, 'utf8'));
      if (!Number.isInteger(pid) || pid <= 0) return false;
      if (process.platform === 'win32') {
        const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
        execFileSync(taskkill, ['/F', '/T', '/PID', String(pid), '/FI', `IMAGENAME eq ${path.basename(process.execPath)}`], { windowsHide: true, stdio: 'ignore' });
      } else process.kill(pid, 'SIGKILL');
      return true;
    } catch {
      return false; // gone by itself meanwhile, or not ours to end
    }
  }
}
