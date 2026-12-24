/**
 * Helper of test/installed.ps1, the check of the installed release on a real Windows desktop.
 *   node test/installed-helper.ts serve <folder>      serves big.bin and small.pdf (their SHA-256 in <folder>), until it is ended
 *   node test/installed-helper.ts add <url> <name>    hands a link to the running app over the pipe, as the browser extension does
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import path from 'node:path';
import { pipeNameFor } from '../src/main/bridge.ts';
import { makeBuffer, sha256 } from './helpers.ts';

const [command, target, name] = process.argv.slice(2);

if (command === 'serve') {
  // One second per 4 MiB and connection, so there is time to look at it, to kill the app and to go on.
  const files: Record<string, { body: Buffer; mime: string; rate: number }> = {
    '/big.bin': { body: makeBuffer(160 * 1024 * 1024, 7), mime: 'application/octet-stream', rate: 1024 * 1024 },
    '/small.pdf': { body: makeBuffer(3 * 1024 * 1024, 8), mime: 'application/pdf', rate: 0 },
  };
  const server = http.createServer((req, res) => {
    const file = files[(req.url ?? '').split('?')[0]];
    if (!file) return void res.writeHead(404).end();
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    let at = m ? Number(m[1]) : 0;
    const end = m?.[2] ? Number(m[2]) + 1 : file.body.length;
    res.writeHead(m ? 206 : 200, {
      'content-type': file.mime, 'accept-ranges': 'bytes', etag: '"1"', 'content-length': end - at,
      ...(m ? { 'content-range': `bytes ${at}-${end - 1}/${file.body.length}` } : {}),
    });
    if (!file.rate) return void res.end(file.body.subarray(at, end));
    const timer = setInterval(() => {
      const piece = file.body.subarray(at, Math.min(end, at + file.rate / 20));
      at += piece.length;
      if (at < end) res.write(piece);
      else {
        clearInterval(timer);
        res.end(piece);
      }
    }, 50);
    res.on('close', () => clearInterval(timer));
  });
  server.listen(0, '127.0.0.1', () => {
    for (const [url, f] of Object.entries(files)) fs.writeFileSync(path.join(target, `${url.slice(1)}.sha256`), sha256(f.body));
    fs.writeFileSync(path.join(target, 'url'), `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  });
} else if (command === 'add') {
  const sock = net.connect(pipeNameFor(), () => sock.write(JSON.stringify({ v: 1, id: 1, type: 'add', url: target, fileName: name }) + '\n'));
  sock.setEncoding('utf8').once('data', (reply: string) => {
    process.stdout.write(reply);
    sock.destroy();
    process.exitCode = (JSON.parse(reply) as { ok: boolean }).ok ? 0 : 1;
  });
  sock.on('error', (e) => {
    process.stdout.write(`${e.message}\n`);
    process.exitCode = 1;
  });
} else throw new Error('serve or add');
