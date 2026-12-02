// Web-standard request handler: (Request, { ip }) -> Response. No Node APIs in
// the request path except hashing, so it can move to a Workers-style runtime
// unchanged; node-adapter.ts plugs it into node:http.
//
// Security: identity and membership come only from the bearer token (via the
// shared core); strict JSON bodies with per-route size limits; CORS allow-list
// (no wildcard, no credentials mode: tokens travel in the Authorization header);
// rate limits on auth and invite endpoints plus a per-IP ceiling; security headers
// on every response; logs carry the route template, status and duration only.
import { err } from '@synclife/contracts';
import type { ContractError, Result } from '@synclife/contracts';
import { HEALTH_PATH, PROTOCOL_VERSION, ROUTES, STREAM_PATH, decodeArgs, dispatchToBackend, statusFor } from '@synclife/sync';
import type { RouteSpec, SyncCore, TransportMethod } from '@synclife/sync';
import { createRateLimiter, DEFAULT_RATE_LIMITS } from './rate-limit';
import type { RateLimits } from './rate-limit';

export interface RequestContext {
  /** Client address as seen by the adapter (or the trusted proxy's forwarded address). */
  ip: string;
}

export type LogEntry = Record<string, string | number | boolean | null>;

export interface HandlerOptions {
  core: SyncCore;
  /** Exact origins allowed to call from a browser (e.g. http://localhost:5173, capacitor://localhost). */
  allowedOrigins?: string[];
  /** Send Strict-Transport-Security (only when served over HTTPS). */
  hsts?: boolean;
  rateLimits?: Partial<RateLimits>;
  /** Milliseconds clock for rate limits and streams. */
  now?: () => number;
  log?: (entry: LogEntry) => void;
  sha256: (input: string) => string;
  /** SSE heartbeat (also re-checks the session). Default 25 s. */
  heartbeatMs?: number;
  /** Streams are closed after this long; clients reconnect and re-authenticate. Default 1 h. */
  maxStreamMs?: number;
}

export interface SyncHandler {
  handle(request: Request, context: RequestContext): Promise<Response>;
  /** Closes every open realtime stream (shutdown). */
  closeStreams(): void;
  openStreams(): number;
}

interface CompiledRoute {
  method: TransportMethod;
  spec: RouteSpec;
  pattern: RegExp;
}

const compiled: CompiledRoute[] = (Object.entries(ROUTES) as [TransportMethod, RouteSpec][]).map(([method, spec]) => ({
  method,
  spec,
  pattern: new RegExp(`^${spec.path.replace(':id', '([^/]{1,100})')}$`),
}));

const SECURITY_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'cross-origin-opener-policy': 'same-origin',
};

const fail = (code: ContractError['code'], message: string, reason?: string): { ok: false; error: ContractError } => ({
  ok: false,
  error: { code, message, ...(reason ? { reason } : {}) },
});

function bearer(header: string | null): string | null {
  if (header === null) return null;
  const m = /^Bearer ([A-Za-z0-9_-]{8,200})$/.exec(header);
  return m ? m[1]! : '';
}

async function readBody(request: Request, limit: number): Promise<Result<Record<string, unknown>>> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json\s*(;\s*charset=utf-8\s*)?$/i.test(type)) return fail('invalid', 'Send JSON (Content-Type: application/json)', 'unsupported_media_type');
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d{1,10}$/.test(declared) || Number(declared) > limit)) return fail('invalid', 'Request body is too large', 'body_too_large');
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return fail('invalid', 'Request body is too large', 'body_too_large');
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return fail('invalid', 'Request body is not valid JSON', 'malformed_json');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('invalid', 'Request body must be a JSON object', 'malformed_json');
  return { ok: true, value: parsed as Record<string, unknown> };
}

export function createRequestHandler(options: HandlerOptions): SyncHandler {
  const core = options.core;
  const allowed = new Set(options.allowedOrigins ?? []);
  const limits: RateLimits = { ...DEFAULT_RATE_LIMITS, ...options.rateLimits };
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const limiter = createRateLimiter(now);
  const heartbeatMs = options.heartbeatMs ?? 25_000;
  const maxStreamMs = options.maxStreamMs ?? 60 * 60_000;
  const streams = new Set<{ tokenHash: string; userId: string; close: () => void }>();

  function headers(origin: string | null, extra: Record<string, string> = {}): Headers {
    const h = new Headers({ ...SECURITY_HEADERS, ...extra });
    if (options.hsts) h.set('strict-transport-security', 'max-age=31536000');
    if (origin !== null && allowed.has(origin)) {
      h.set('access-control-allow-origin', origin);
      h.set('access-control-expose-headers', 'Retry-After');
      h.append('vary', 'Origin');
    }
    return h;
  }

  function json(status: number, body: unknown, origin: string | null, extra: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: headers(origin, { 'content-type': 'application/json; charset=utf-8', ...extra }) });
  }

  function result(r: Result<unknown>, origin: string | null, extra: Record<string, string> = {}): Response {
    return r.ok ? json(200, { ok: true, value: r.value }, origin, extra) : json(statusFor(r.error), { ok: false, error: r.error }, origin, extra);
  }

  function limited(seconds: number, origin: string | null, bucket: string): Response {
    log({ event: 'rate_limited', bucket });
    return json(429, fail('unknown', `Too many attempts. Try again in ${Math.ceil(seconds / 60)} minute(s).`, 'rate_limited'), origin, { 'retry-after': String(seconds) });
  }

  // ---- realtime stream (Server-Sent Events) ----------------------------------------

  function openStream(token: string, request: Request, origin: string | null): Response {
    const start = core.feedPosition(token);
    if (!start.ok) return result(start, origin);
    const { householdId, userId } = start.value;
    if ([...streams].filter((s) => s.userId === userId).length >= limits.streamsPerUser) return limited(30, origin, 'streams');
    const url = new URL(request.url);
    let lastSent = request.headers.get('last-event-id') ?? url.searchParams.get('cursor');
    if (lastSent !== null && lastSent.length > 200) lastSent = null;
    const encoder = new TextEncoder();
    const tokenHash = options.sha256(token);
    let cleanup = () => undefined as void;

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (text: string) => {
          if (!closed) controller.enqueue(encoder.encode(text));
        };
        const close = () => {
          if (closed) return;
          closed = true;
          cleanup();
          try {
            controller.close();
          } catch {
            // already closed by the client
          }
        };
        const check = () => {
          const pos = core.feedPosition(token);
          if (!pos.ok) {
            send(`event: auth\ndata: ${JSON.stringify({ reason: pos.error.reason ?? 'invalid_token' })}\n\n`);
            close();
            return;
          }
          if (core.cursorBehind(lastSent, pos.value.cursor)) {
            lastSent = pos.value.cursor;
            send(`event: change\nid: ${pos.value.cursor}\ndata: ${JSON.stringify({ cursor: pos.value.cursor })}\n\n`);
          }
        };
        const unsubscribe = core.onChange((h) => {
          if (h === householdId) check();
        });
        const heartbeat = setInterval(() => {
          send(': ping\n\n');
          check();
        }, heartbeatMs);
        const lifetime = setTimeout(close, maxStreamMs);
        const handle = { tokenHash, userId, close };
        streams.add(handle);
        cleanup = () => {
          unsubscribe();
          clearInterval(heartbeat);
          clearTimeout(lifetime);
          streams.delete(handle);
        };
        send(`retry: 3000\n: connected\n\n`);
        // Resume: a client whose Last-Event-ID is behind (or absent) is told to pull at once.
        check();
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(body, {
      status: 200,
      headers: headers(origin, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }),
    });
  }

  // ---- API ---------------------------------------------------------------------

  async function api(route: CompiledRoute, match: RegExpExecArray, request: Request, ctx: RequestContext, origin: string | null): Promise<Response> {
    const { method, spec } = route;
    const token = bearer(request.headers.get('authorization'));
    if (token === '') return result(err('unauthorized', 'Sign in again', { reason: 'invalid_token' }), origin);

    let body: Record<string, unknown> = {};
    if (spec.body !== null) {
      const b = await readBody(request, spec.maxBody);
      if (!b.ok) return result(b, origin);
      const extra = Object.keys(b.value).filter((k) => !spec.body!.includes(k));
      if (extra.length > 0) return result(err('invalid', 'Request contains unrecognized keys', { issues: extra.map((k) => ({ path: k, message: 'Unrecognized key' })) }), origin);
      body = b.value;
    }

    // Rate limits on authentication and pairing.
    let accountKey: string | null = null;
    if (method === 'signIn') {
      const wait = limiter.hit('sign-in-ip', ctx.ip, limits.signInPerIp);
      if (wait) return limited(wait, origin, 'sign-in-ip');
      accountKey = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : '';
      const blocked = limiter.blocked('sign-in-account', accountKey, limits.signInFailuresPerAccount);
      if (blocked) return limited(blocked, origin, 'sign-in-account');
    } else if (method === 'signUp') {
      const wait = limiter.hit('sign-up-ip', ctx.ip, limits.signUpPerIp);
      if (wait) return limited(wait, origin, 'sign-up-ip');
    } else if (method === 'acceptInvite' || method === 'createInvite' || method === 'revokeInvite') {
      const wait = limiter.hit('invite-ip', ctx.ip, limits.invitePerIp);
      if (wait) return limited(wait, origin, 'invite-ip');
      const who = core.authenticate(token ?? '');
      if (who.ok) {
        const w = limiter.hit('invite-account', who.value.userId, limits.invitePerAccount);
        if (w) return limited(w, origin, 'invite-account');
      }
    }

    let id: string | undefined;
    try {
      id = match[1] === undefined ? undefined : decodeURIComponent(match[1]);
    } catch {
      return result(err('invalid', 'Malformed identifier in the path', { issues: [{ path: 'id', message: 'Expected UUID' }] }), origin);
    }
    const args = decodeArgs(method, { ...(id !== undefined ? { id } : {}), cursor: new URL(request.url).searchParams.get('cursor') }, body);
    const r = await dispatchToBackend(core, token ?? '', method, args);

    if (method === 'signIn' && accountKey !== null) {
      if (!r.ok && r.error.reason === 'invalid_credentials') limiter.hit('sign-in-account', accountKey, limits.signInFailuresPerAccount);
      if (r.ok) limiter.reset('sign-in-account', accountKey);
    }
    if (method === 'signOut' && r.ok && token) {
      const hash = options.sha256(token);
      for (const s of [...streams]) if (s.tokenHash === hash) s.close();
    }
    return result(r, origin);
  }

  async function handle(request: Request, ctx: RequestContext): Promise<Response> {
    const started = now();
    let route = 'unmatched';
    let response: Response;
    const origin = request.headers.get('origin');
    try {
      response = await (async () => {
        if (origin !== null && !allowed.has(origin)) return json(403, fail('unauthorized', 'Origin not allowed', 'origin_not_allowed'), null);
        const url = new URL(request.url);
        if (request.method === 'OPTIONS') {
          route = 'preflight';
          return new Response(null, {
            status: 204,
            headers: headers(origin, {
              'access-control-allow-methods': 'GET, POST, PATCH',
              'access-control-allow-headers': 'Authorization, Content-Type, Last-Event-ID',
              'access-control-max-age': '600',
            }),
          });
        }
        const wait = limiter.hit('requests-ip', ctx.ip, limits.requestsPerIp);
        if (wait) return limited(wait, origin, 'requests-ip');
        if (url.pathname === HEALTH_PATH && request.method === 'GET') {
          route = HEALTH_PATH;
          return json(200, { ok: true, value: { status: 'ok', protocol: PROTOCOL_VERSION } }, origin);
        }
        if (url.pathname === STREAM_PATH) {
          route = STREAM_PATH;
          if (request.method !== 'GET') return json(405, fail('invalid', 'Method not allowed', 'method_not_allowed'), origin, { allow: 'GET' });
          const token = bearer(request.headers.get('authorization'));
          return openStream(token ?? '', request, origin);
        }
        let pathMatched = false;
        for (const r of compiled) {
          const m = r.pattern.exec(url.pathname);
          if (!m) continue;
          pathMatched = true;
          if (r.spec.verb !== request.method) continue;
          route = r.spec.path;
          return api(r, m, request, ctx, origin);
        }
        if (pathMatched) return json(405, fail('invalid', 'Method not allowed', 'method_not_allowed'), origin);
        return json(404, fail('not_found', 'Not found'), origin);
      })();
    } catch (e) {
      log({ event: 'error', route, error: e instanceof Error ? e.message.slice(0, 200) : 'unknown' });
      response = json(500, fail('unknown', 'Something went wrong on the server; try again'), origin && allowed.has(origin) ? origin : null);
    }
    log({ method: request.method, route, status: response.status, ms: now() - started });
    return response;
  }

  return {
    handle,
    closeStreams() {
      for (const s of [...streams]) s.close();
    },
    openStreams: () => streams.size,
  };
}
