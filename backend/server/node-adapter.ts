// node:http / node:https <-> Web-standard handler. Streams request bodies (the
// handler enforces per-route limits; this layer caps everything at the largest
// route limit) and response bodies (Server-Sent Events) with backpressure, and
// cancels a stream when the client goes.
//
// Client identity (SL-SEC-002): the socket peer, unless the peer is a configured
// trusted proxy, in which case X-Forwarded-For is walked from the right (see
// proxy.ts). HTTPS (SL-SEC-001): a TLS socket here, or a trusted proxy that says
// X-Forwarded-Proto: https. Forwarded headers from anyone else are ignored.
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { Server as HttpsServer } from 'node:https';
import { Readable } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import type { SyncHandler } from './handler';
import { NO_TRUSTED_PROXIES, forwardedProtoIsHttps, resolveClientAddress } from './proxy';
import type { TrustedProxies } from './proxy';

export interface NodeAdapterOptions {
  /** Proxies whose X-Forwarded-For / X-Forwarded-Proto are honoured. Default: none. */
  trustedProxies?: TrustedProxies;
  /** Terminate TLS here (node:https). */
  tls?: { cert: Buffer; key: Buffer } | null;
  /** Hard cap on any request body, before the per-route limits. Default 16 MiB + 1 KiB. */
  maxBodyBytes?: number;
}

export type NodeServer = HttpServer | HttpsServer;

/** The request's transport facts, from the socket and (only from a trusted proxy) forwarded headers. */
export function requestContext(req: IncomingMessage, trusted: TrustedProxies): { ip: string; secure: boolean } {
  const peer = req.socket.remoteAddress;
  const client = resolveClientAddress(peer, req.headers['x-forwarded-for'], trusted);
  const tlsHere = (req.socket as Partial<TLSSocket>).encrypted === true;
  const viaHttpsProxy = client.viaTrustedProxy && forwardedProtoIsHttps(req.headers['x-forwarded-proto']);
  return { ip: client.ip, secure: tlsHere || viaHttpsProxy };
}

/**
 * Resolves when the response can take more data ('drain'), the connection closed, or
 * `stopped` settled (the body stream was closed or errored by the handler, for example
 * a slow client being dropped). Always removes the listeners it added (SL-SEC-004).
 */
export function waitForDrain(res: Pick<ServerResponse, 'once' | 'off'>, stopped?: Promise<unknown>): Promise<'drain' | 'close' | 'stopped'> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (why: 'drain' | 'close' | 'stopped') => {
      if (done) return;
      done = true;
      res.off('drain', onDrain);
      res.off('close', onClose);
      resolve(why);
    };
    const onDrain = () => finish('drain');
    const onClose = () => finish('close');
    res.once('drain', onDrain);
    res.once('close', onClose);
    stopped?.then(
      () => finish('stopped'),
      () => finish('stopped'),
    );
  });
}

export function createNodeServer(handler: SyncHandler, options: NodeAdapterOptions = {}): NodeServer {
  const trusted = options.trustedProxies ?? NO_TRUSTED_PROXIES;
  const cap = options.maxBodyBytes ?? 16 * 1024 * 1024 + 1024;

  const listener = async (req: IncomingMessage, res: ServerResponse) => {
    const aborted = new AbortController();
    const onGone = () => aborted.abort();
    res.once('close', onGone);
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
        signal: aborted.signal,
        ...(body ? { body, duplex: 'half' } : {}),
      } as RequestInit);
      const response = await handler.handle(request, requestContext(req, trusted));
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
      const cancel = () => {
        void reader.cancel().catch(() => undefined);
      };
      res.once('close', cancel);
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(value)) {
            const why = await waitForDrain(res, reader.closed);
            if (why === 'close') break;
            // 'stopped': the handler closed or errored the stream; the next read() settles it.
          }
        }
        if (!res.destroyed) res.end();
      } finally {
        res.off('close', cancel);
      }
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(JSON.stringify({ ok: false, error: { code: 'unknown', message: 'Something went wrong on the server; try again' } }));
      } else {
        // A body stream that errored (for example a slow client dropped by the handler): cut the connection.
        res.destroy();
      }
    } finally {
      res.off('close', onGone);
    }
  };

  const server: NodeServer = options.tls
    ? createHttpsServer({ cert: options.tls.cert, key: options.tls.key, minVersion: 'TLSv1.2' }, listener)
    : createHttpServer(listener);
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 50;
  return server;
}
