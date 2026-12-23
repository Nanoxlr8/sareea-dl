/** A web server with bad habits, one per option. Every habit was seen on a real server or in the engine audit. */
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Habits {
  body: Buffer;
  mime?: string;
  /** Answer to more than this many GETs at the same time with `refuseWith`. */
  maxOpen?: number;
  refuseWith?: number;
  /** Bytes per second of each connection. */
  rate?: number;
  /** Bytes per second of the n-th GET (1-based), instead of `rate`. */
  slow?: { nth: number; rate: number };
  /** Never send more than this many bytes per request, whatever was asked for. */
  capRange?: number;
  /** ETag of the n-th request. */
  etag?: (n: number) => string;
  /** Content of the n-th request, when it is not always the same. */
  bodyOf?: (n: number) => Buffer;
  /** Send the whole file with a 200 to the n-th request although a part was asked for. */
  wholeFor?: (n: number) => boolean;
  /** Knows no ranges at all. */
  noRanges?: boolean;
  /** Leave Content-Length out (chunked). Only for whole replies. */
  noLength?: boolean;
  /** Called first; return true if it answered. */
  first?: (req: IncomingMessage, res: ServerResponse, n: number) => boolean;
  headers?: Record<string, string>;
}

export interface Hostile {
  url: string;
  port: number;
  gets: { url: string; range: string | null; headers: http.IncomingHttpHeaders }[];
  heads: number;
  refused: number;
  /** Bytes of the file written so far, with a `rate` only. */
  sent: number;
  habits: Habits;
  /** Cut every connection and refuse new ones. */
  down(): Promise<void>;
  up(): Promise<void>;
  close(): Promise<void>;
}

export async function startHostile(habits: Habits): Promise<Hostile> {
  let open = 0;
  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method === 'HEAD') {
      h.heads++; // the engine never asks; when it does, the lie is on
      res.writeHead(200, { 'content-length': '0' }).end();
      return;
    }
    const n = h.gets.push({ url: req.url ?? '', range: req.headers.range ?? null, headers: req.headers });
    const o = h.habits;
    if (o.first?.(req, res, n)) return;
    if (o.maxOpen !== undefined && open >= o.maxOpen) {
      h.refused++;
      res.writeHead(o.refuseWith ?? 503).end('busy');
      return;
    }
    open++;
    res.on('close', () => open--);
    const body = o.bodyOf?.(n) ?? o.body;
    const head: Record<string, string> = { 'content-type': o.mime ?? 'application/octet-stream', etag: o.etag?.(n) ?? '"v1"', ...o.headers };
    if (!o.noRanges) head['accept-ranges'] = 'bytes';
    let from = 0;
    let to = body.length - 1;
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (m && !o.noRanges && !o.wholeFor?.(n)) {
      from = Number(m[1]);
      to = m[2] === '' ? to : Math.min(to, Number(m[2]));
      if (from > to) {
        res.writeHead(416, { 'content-range': `bytes */${body.length}` }).end();
        return;
      }
      if (o.capRange) to = Math.min(to, from + o.capRange - 1);
      res.writeHead(206, { ...head, 'content-range': `bytes ${from}-${to}/${body.length}`, 'content-length': String(to - from + 1) });
    } else {
      if (!o.noLength) head['content-length'] = String(body.length);
      res.writeHead(200, head);
    }
    const rate = o.slow?.nth === n ? o.slow.rate : o.rate;
    if (!rate) {
      res.end(body.subarray(from, to + 1));
      return;
    }
    const step = Math.max(1, Math.floor(rate / 50));
    let at = from;
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      if (at > to) {
        clearInterval(timer);
        res.end();
        return;
      }
      const piece = body.subarray(at, Math.min(to + 1, at + step));
      res.write(piece);
      h.sent += piece.length;
      at += step;
    }, 20);
    res.on('close', () => clearInterval(timer));
  };

  let server = http.createServer(handler);
  const listen = (port: number) => new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r()));
  const stop = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  await listen(0);
  const port = (server.address() as AddressInfo).port;
  const h: Hostile = {
    url: `http://127.0.0.1:${port}`,
    port,
    gets: [],
    heads: 0,
    refused: 0,
    sent: 0,
    habits,
    down: stop,
    async up() {
      server = http.createServer(handler);
      await listen(port);
    },
    close: stop,
  };
  return h;
}
