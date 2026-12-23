import { Worker } from 'node:worker_threads';

// Runs in its own thread, so hashing a large file never holds up the app. Plain source text: it works the same from
// the TypeScript sources and from the bundle.
const SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const h = createHash('sha256');
const fd = fs.openSync(workerData, 'r');
const size = fs.fstatSync(fd).size;
const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
let done = 0, told = 0;
for (;;) {
  const n = fs.readSync(fd, buf, 0, buf.length, null);
  if (n === 0) break;
  h.update(n === buf.length ? buf : buf.subarray(0, n));
  done += n;
  if (Date.now() - told > 200) { told = Date.now(); parentPort.postMessage({ progress: size > 0 ? done / size : 1 }); }
}
fs.closeSync(fd);
parentPort.postMessage({ hash: h.digest('hex') });
`;

/** SHA-256 of a file as lower-case hex. `onProgress` gets 0..1 about five times a second. */
export function sha256File(file: string, opts: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('aborted'));
    const w = new Worker(SOURCE, { eval: true, workerData: file });
    const finish = (act: () => void) => {
      opts.signal?.removeEventListener('abort', onAbort);
      act();
      void w.terminate();
    };
    const onAbort = () => finish(() => reject(new Error('aborted')));
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    w.on('message', (m: { progress?: number; hash?: string }) => {
      if (m.hash) finish(() => resolve(m.hash as string));
      else if (m.progress !== undefined) opts.onProgress?.(m.progress);
    });
    w.on('error', (e) => finish(() => reject(e)));
  });
}
