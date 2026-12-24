# Download engine and command line tool

The engine has zero runtime dependencies (Node built-ins only).

```
node src/cli.ts <url> [-o dir] [-c 8] [--limit 2M] [-n name] [-H "Name: value"] [--sha256 hex]
```

| Option | Meaning |
|---|---|
| `-o, --out <dir>` | Output folder (default: current folder) |
| `-c, --connections <n>` | Parallel connections, 1 to 32 (default 8) |
| `--limit <rate>` | Speed cap: `500K`, `2M`, `1.5G` (bytes per second, binary units) |
| `-n, --name <file>` | Save under this name instead of the server's |
| `-H, --header <h>` | Extra request header, repeatable (cookies, referrer, user agent). Values are never printed or saved |
| `--sha256 <hex>` | Fail unless the finished file has this hash |

The CLI shows one live line: percent, MB/s, ETA, bytes. **Ctrl+C pauses cleanly** (the progress file is
saved); run the same command again and it resumes. Press Ctrl+C twice to quit immediately.
Exit codes: 0 done, 130 paused, 1 failed, 2 bad arguments.

```ts
import { Download, Limiter, Queue } from './src/index.ts';

const limiter = new Limiter(2 * 1024 * 1024);          // shared cap, change any time: limiter.setLimit(0)
const d = new Download({ url, dir: 'C:/dl', connections: 8, limiters: [limiter],
                         headers: { Cookie: '...', Referer: '...' } });
d.on('progress', (p) => console.log(p.downloaded, p.size, p.speed, p.eta, p.segments));
d.on('warning', (w) => console.warn(w.code));
d.on('done',    (r) => console.log(r.path, r.sha256));  // sha256 only with expectedSha256, else null
d.on('error',   (e) => console.error(e.message));
const finalState = await d.start();   // 'done' | 'paused' | 'error' | 'cancelled' (never rejects)
await d.pause();                      // later: d.start() resumes
await d.cancel(true);                 // true = delete the .part and the progress record
```

Download events: `state`, `progress` (about every 250 ms), `warning`, `done`, `error` (only emitted if you listen, so it can
never crash the process). While the network or the server is away the state is `waiting`: the download retries by itself.
Why something failed is a short code (`src/errors.ts`): `expired`, `forbidden`, `auth`, `webPage`, `notFound`, `changed`,
`network`, `dns`, `tls`, `proxy`, `server`, `diskFull`, `folder`, `fileLocked`, `hash`, `unknown`.
Warning codes: `single-connection`, `fewer-connections`, `part-invalid`.

```ts
const q = new Queue({ persistPath: 'queue.json', maxConcurrent: 3, limitBytesPerSec: 0 });
const id = q.add({ url, dir });                     // starts when a slot is free
const held = q.add({ url, dir, held: true });       // waits for resume()
q.on('progress', (id, p) => {});
await q.pause(id); q.resume(id); await q.cancel(id, true); q.setLimit(1_000_000); q.list();
await q.close();                                    // pauses everything and saves
```

Queue events carry the id first: `added`, `changed`, `removed`, `progress`, `settled`, `done`, `failed`.

## How it treats servers

Measured on Linux against a local server with these habits, the old engine and this one, 8 connections:

| Server | Before | Now |
|---|---|---|
| HEAD says 0 bytes, the file has 20 MB | "done", 0 bytes | whole file |
| HEAD says less than is sent | "done", cut off | whole file |
| 2 connections allowed, more get 403 | error | whole file |
| 2 connections allowed, more get 503 or 429 | 4 to 5 s | 2 s |
| At most 1 MB per range | error | whole file |
| Two back-ends with different ETags | error | whole file |
| Link that works once | error | whole file |
| HEAD never answered | after 30 s | at once |
| One very slow connection at the end | 30 s | 7 s |

`test/hostile.test.ts` holds these cases and more. The delay of the event loop stayed under 6 ms in all of them.
