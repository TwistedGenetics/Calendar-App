// node:http <-> Web-standard handler. Streams request bodies (the handler enforces
// per-route limits; this layer caps everything at the largest route limit) and
// response bodies (Server-Sent Events), and cancels a stream when the client goes.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { SyncHandler } from './handler';

export interface NodeAdapterOptions {
  /** Use the right-most X-Forwarded-For address (only behind your own reverse proxy). Default false. */
  trustProxy?: boolean;
  /** Hard cap on any request body, before the per-route limits. Default 16 MiB + 1 KiB. */
  maxBodyBytes?: number;
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const value = Array.isArray(xff) ? xff.join(',') : xff;
    const last = value?.split(',').map((s) => s.trim()).filter(Boolean).at(-1);
    if (last && last.length <= 64) return last;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export function createNodeServer(handler: SyncHandler, options: NodeAdapterOptions = {}): Server {
  const trustProxy = options.trustProxy ?? false;
  const cap = options.maxBodyBytes ?? 16 * 1024 * 1024 + 1024;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
      let received = 0;
      const body = hasBody
        ? (Readable.toWeb(
            req.on('data', (chunk: Buffer) => {
              received += chunk.length;
              if (received > cap) req.destroy(new Error('body too large'));
            }),
          ) as ReadableStream<Uint8Array>)
        : null;
      // A fixed origin: the Host header never influences anything.
      const request = new Request(`http://localhost${req.url ?? '/'}`, {
        method: req.method ?? 'GET',
        headers,
        ...(body ? { body, duplex: 'half' } : {}),
      } as RequestInit);
      const response = await handler.handle(request, { ip: clientIp(req, trustProxy) });
      const outHeaders: Record<string, string | string[]> = {};
      response.headers.forEach((value, key) => {
        outHeaders[key] = value;
      });
      res.writeHead(response.status, outHeaders);
      if (!response.body) {
        res.end();
        return;
      }
      const reader = response.body.getReader();
      res.on('close', () => {
        void reader.cancel().catch(() => undefined);
      });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(value)) await new Promise<void>((resolve) => res.once('drain', resolve).once('close', resolve));
      }
      res.end();
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(JSON.stringify({ ok: false, error: { code: 'unknown', message: 'Something went wrong on the server; try again' } }));
      } else {
        res.destroy();
      }
    }
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 50;
  return server;
}
