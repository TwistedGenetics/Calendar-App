// Web-standard request handler: (Request, { ip, secure }) -> Response. No Node APIs
// in the request path except hashing, so it can move to a Workers-style runtime
// unchanged; node-adapter.ts plugs it into node:http / node:https.
//
// Security: identity and membership come only from the bearer token (via the
// shared core); strict JSON bodies with per-route size limits; CORS allow-list
// (no wildcard, no credentials mode: tokens travel in the Authorization header);
// rate limits on auth and invite endpoints plus a per-IP ceiling (IPv6 per /64);
// security headers on every response; logs carry the route template, status and
// duration only. Production (SL-SEC-001): requests that did not arrive over HTTPS
// are refused and HSTS is sent. Realtime streams (SL-SEC-004): bounded buffering,
// coalesced notifications, slow clients dropped, per-user and global caps, and
// every timer and listener released on any ending.
import { CONTRACT_VERSION, err } from '@synclife/contracts';
import type { ContractError, HouseholdId, Result } from '@synclife/contracts';
import { HEALTH_PATH, PROTOCOL_VERSION, ROUTES, STREAM_PATH, decodeArgs, dispatchToBackend, statusFor } from '@synclife/sync';
import type { RouteSpec, SyncCore, TransportMethod } from '@synclife/sync';
import { rateLimitKey } from './ip';
import { createRateLimiter, DEFAULT_RATE_LIMITS } from './rate-limit';
import type { RateLimits } from './rate-limit';
import { isServerBusy } from './work-limiter';

export interface RequestContext {
  /** Client address as seen by the adapter (or, from a trusted proxy only, the forwarded address). */
  ip: string;
  /** The request reached us over HTTPS (TLS here, or a trusted proxy that says so). */
  secure?: boolean;
}

/** Timer functions (injectable so tests can count live timers). */
export interface TimerApi {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const SYSTEM_TIMERS: TimerApi = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface StreamStats {
  open: number;
  /** Live change-feed subscriptions, timers and abort listeners held by streams (all 0 when none are open). */
  subscriptions: number;
  timers: number;
  abortListeners: number;
  /** Totals since start. */
  opened: number;
  slowClosed: number;
  changeEvents: number;
}

export type LogEntry = Record<string, string | number | boolean | null>;

export interface HandlerOptions {
  core: SyncCore;
  /** Exact origins allowed to call from a browser (e.g. http://localhost:5173, capacitor://localhost). */
  allowedOrigins?: string[];
  /** Send Strict-Transport-Security on every response (production). */
  hsts?: boolean;
  /** Refuse any request whose context is not `secure` (production). */
  requireHttps?: boolean;
  rateLimits?: Partial<RateLimits>;
  /** Milliseconds clock for rate limits and streams. */
  now?: () => number;
  log?: (entry: LogEntry) => void;
  sha256: (input: string) => string;
  /** SSE heartbeat (also re-checks the session). Default 25 s. */
  heartbeatMs?: number;
  /** Streams are closed after this long; clients reconnect and re-authenticate. Default 1 h. */
  maxStreamMs?: number;
  /** Open realtime streams, all users together. Default 64. */
  maxStreams?: number;
  /** A stream that cannot take data for this long is dropped. Default 60 s. */
  slowClientMs?: number;
  /** At most one change notification per stream per this interval; later changes are merged. Default 250 ms. */
  coalesceMs?: number;
  timers?: TimerApi;
  /** Monotonic milliseconds for stream timing. Default performance.now(). */
  monotonic?: () => number;
}

export interface SyncHandler {
  handle(request: Request, context: RequestContext): Promise<Response>;
  /** Closes every open realtime stream (shutdown). */
  closeStreams(): void;
  openStreams(): number;
  streamStats(): StreamStats;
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
  const maxStreams = options.maxStreams ?? 64;
  const slowClientMs = options.slowClientMs ?? 60_000;
  const coalesceMs = options.coalesceMs ?? 250;
  const timers = options.timers ?? SYSTEM_TIMERS;
  const monotonic = options.monotonic ?? (() => performance.now());
  const streams = new Set<{ tokenHash: string; userId: string; close: (event?: string) => void }>();
  const stats = { subscriptions: 0, timers: 0, abortListeners: 0, opened: 0, slowClosed: 0, changeEvents: 0 };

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

  /** Server-wide capacity (password hashing queue, stream cap): temporary, the client retries. */
  function busy(seconds: number, origin: string | null, bucket: string): Response {
    log({ event: 'server_busy', bucket });
    return json(503, fail('unknown', 'The server is busy. Try again in a moment.', 'server_busy'), origin, { 'retry-after': String(seconds) });
  }

  // ---- realtime stream (Server-Sent Events) ----------------------------------------
  //
  // Pull-based and bounded: the stream's queue holds at most one chunk (plus one final
  // `auth` event). A change only marks the stream "dirty"; a notification carrying the
  // household's CURRENT cursor is sent when the consumer can take it, at most once per
  // `coalesceMs`, so any number of changes cost one small event. A consumer that cannot
  // take data for `slowClientMs` is dropped (the stream errors, and the adapter cuts the
  // connection). Every ending (client gone, request aborted, sign-out, revocation or
  // expiry, lifetime, slow client, shutdown) runs the same cleanup exactly once.

  function openStream(token: string, request: Request, origin: string | null): Response {
    const start = core.feedPosition(token);
    if (!start.ok) return result(start, origin);
    const { householdId, userId } = start.value;
    if (streams.size >= maxStreams) return busy(30, origin, 'streams-global');
    if ([...streams].filter((s) => s.userId === userId).length >= limits.streamsPerUser) return limited(30, origin, 'streams');
    const url = new URL(request.url);
    let lastSent = request.headers.get('last-event-id') ?? url.searchParams.get('cursor');
    if (lastSent !== null && lastSent.length > 200) lastSent = null;
    const encoder = new TextEncoder();
    const tokenHash = options.sha256(token);
    const signal = request.signal;

    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let finished = false;
    let dirty = false;
    let stalledSince: number | null = null;
    let lastChangeAt = Number.NEGATIVE_INFINITY;
    let coalesceTimer: unknown = null;
    let heartbeat: unknown = null;
    let lifetime: unknown = null;
    let unsubscribe: (() => void) | null = null;

    const canSend = () => !finished && (controller.desiredSize ?? 0) > 0;
    const authEvent = (reason: string) => `event: auth\ndata: ${JSON.stringify({ reason })}\n\n`;
    const changeEvent = (cursor: string) => `event: change\nid: ${cursor}\ndata: ${JSON.stringify({ cursor })}\n\n`;

    const clearTimer = (h: unknown, kind: 'interval' | 'timeout') => {
      if (h === null) return;
      if (kind === 'interval') timers.clearInterval(h);
      else timers.clearTimeout(h);
      stats.timers -= 1;
    };

    /** The one cleanup. `close` ends gracefully (optionally with a final event) if the consumer keeps up; otherwise the stream errors. */
    const finish = (how: 'close' | 'error' | 'cancelled', final?: string) => {
      if (finished) return;
      const consumerReady = (controller.desiredSize ?? 0) > 0;
      finished = true;
      unsubscribe?.();
      unsubscribe = null;
      stats.subscriptions -= 1;
      clearTimer(heartbeat, 'interval');
      clearTimer(lifetime, 'timeout');
      clearTimer(coalesceTimer, 'timeout');
      heartbeat = lifetime = coalesceTimer = null;
      signal.removeEventListener('abort', onAbort);
      stats.abortListeners -= 1;
      streams.delete(handle);
      if (how === 'cancelled') return;
      try {
        if (how === 'close' && consumerReady) {
          if (final) controller.enqueue(encoder.encode(final));
          controller.close();
        } else {
          // A consumer that is not reading cannot receive a goodbye: drop it.
          controller.error(new Error(how === 'error' ? 'slow client' : 'stream ended'));
        }
      } catch {
        // already closed by the client
      }
    };

    const tooSlow = () => {
      if (stalledSince !== null && monotonic() - stalledSince >= slowClientMs) {
        stats.slowClosed += 1;
        log({ event: 'stream_slow_client_closed' });
        finish('error');
        return true;
      }
      return false;
    };

    /** Re-checks the session, then delivers the current cursor if it is new and the consumer is ready. */
    const flush = () => {
      if (finished) return;
      const pos = core.feedPosition(token);
      if (!pos.ok) {
        finish('close', authEvent(pos.error.reason ?? 'invalid_token'));
        return;
      }
      if (!dirty) return;
      if (!core.cursorBehind(lastSent, pos.value.cursor)) {
        dirty = false;
        return;
      }
      if (!canSend()) {
        stalledSince ??= monotonic();
        tooSlow();
        return;
      }
      dirty = false;
      stalledSince = null;
      lastSent = pos.value.cursor;
      lastChangeAt = monotonic();
      stats.changeEvents += 1;
      controller.enqueue(encoder.encode(changeEvent(pos.value.cursor)));
    };

    const onChange = (h: HouseholdId) => {
      if (finished || h !== householdId) return;
      dirty = true;
      if (coalesceTimer !== null) return; // already merged into the next notification
      const wait = lastChangeAt + coalesceMs - monotonic();
      if (wait > 0) {
        coalesceTimer = timers.setTimeout(() => {
          coalesceTimer = null;
          stats.timers -= 1;
          flush();
        }, wait);
        stats.timers += 1;
        return;
      }
      flush();
    };

    const onAbort = () => finish('cancelled');
    const handle = { tokenHash, userId, close: (event?: string) => finish('close', event) };

    const body = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
          stats.opened += 1;
          streams.add(handle);
          unsubscribe = core.onChange(onChange);
          stats.subscriptions += 1;
          signal.addEventListener('abort', onAbort, { once: true });
          stats.abortListeners += 1;
          heartbeat = timers.setInterval(() => {
            if (finished) return;
            if (canSend()) {
              stalledSince = null;
              controller.enqueue(encoder.encode(': ping\n\n'));
            } else {
              stalledSince ??= monotonic();
              if (tooSlow()) return;
            }
            dirty = true; // re-check the session (expiry, revocation) and the cursor
            flush();
          }, heartbeatMs);
          // Ends quietly just before the access token expires (ADR-020: tokens are short-lived), so the
          // client reconnects with a renewed token; an `auth` event is only for revocation.
          const untilExpiry = Date.parse(start.value.expiresAt) - now() - 5_000;
          lifetime = timers.setTimeout(
            () => {
              lifetime = null;
              stats.timers -= 1;
              finish('close');
            },
            Math.max(1_000, Math.min(maxStreamMs, Number.isFinite(untilExpiry) ? untilExpiry : maxStreamMs)),
          );
          stats.timers += 2;
          // One first chunk: reconnect delay, and, if the client is behind (or new), the current cursor.
          let first = 'retry: 3000\n: connected\n\n';
          if (core.cursorBehind(lastSent, start.value.cursor)) {
            lastSent = start.value.cursor;
            lastChangeAt = monotonic();
            stats.changeEvents += 1;
            first += changeEvent(start.value.cursor);
          }
          c.enqueue(encoder.encode(first));
          if (signal.aborted) finish('cancelled');
        },
        pull() {
          // The consumer took everything: it is keeping up. Deliver anything that waited.
          stalledSince = null;
          if (dirty && coalesceTimer === null) flush();
        },
        cancel() {
          finish('cancelled');
        },
      },
      new CountQueuingStrategy({ highWaterMark: 1 }),
    );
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
    const ipKey = rateLimitKey(ctx.ip);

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
      const wait = limiter.hit('sign-in-ip', ipKey, limits.signInPerIp);
      if (wait) return limited(wait, origin, 'sign-in-ip');
      accountKey = typeof body.email === 'string' ? body.email.slice(0, 1024).trim().toLowerCase().slice(0, 254) : '';
      const blocked = limiter.blocked('sign-in-account', accountKey, limits.signInFailuresPerAccount);
      if (blocked) return limited(blocked, origin, 'sign-in-account');
    } else if (method === 'signUp') {
      const wait = limiter.hit('sign-up-ip', ipKey, limits.signUpPerIp);
      if (wait) return limited(wait, origin, 'sign-up-ip');
    } else if (method === 'refreshSession') {
      const wait = limiter.hit('refresh-ip', ipKey, limits.refreshPerIp);
      if (wait) return limited(wait, origin, 'refresh-ip');
    } else if (method === 'acceptInvite' || method === 'createInvite' || method === 'revokeInvite') {
      const wait = limiter.hit('invite-ip', ipKey, limits.invitePerIp);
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
    const url = new URL(request.url);
    const args = decodeArgs(method, { ...(id !== undefined ? { id } : {}), cursor: url.searchParams.get('cursor'), path: url.pathname }, body);
    let r: Result<unknown>;
    try {
      r = await dispatchToBackend(core, token ?? '', method, args);
    } catch (e) {
      // SL-SEC-003: the password-hashing queue is full. Nothing was decided about the account.
      if (isServerBusy(e)) return busy(e.retryAfterSeconds, origin, 'password-hashing');
      throw e;
    }

    if (method === 'signIn' && accountKey !== null) {
      if (!r.ok && r.error.reason === 'invalid_credentials') limiter.hit('sign-in-account', accountKey, limits.signInFailuresPerAccount);
      if (r.ok) limiter.reset('sign-in-account', accountKey);
    }
    if (method === 'signOut' && r.ok && token) {
      const hash = options.sha256(token);
      for (const s of [...streams]) if (s.tokenHash === hash) s.close(`event: auth\ndata: ${JSON.stringify({ reason: 'invalid_token' })}\n\n`);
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
        if (options.requireHttps && ctx.secure !== true) {
          // SL-SEC-001: production never serves a request that did not arrive over HTTPS.
          // Transient for the client (code unknown): its queue is kept until the address is fixed.
          route = 'https_required';
          return json(403, fail('unknown', 'This server only accepts HTTPS. Use its https:// address.', 'https_required'), null);
        }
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
        const wait = limiter.hit('requests-ip', rateLimitKey(ctx.ip), limits.requestsPerIp);
        if (wait) return limited(wait, origin, 'requests-ip');
        if (url.pathname === HEALTH_PATH && request.method === 'GET') {
          route = HEALTH_PATH;
          return json(200, { ok: true, value: { status: 'ok', protocol: PROTOCOL_VERSION, contractVersion: CONTRACT_VERSION } }, origin);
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
    streamStats: () => ({ open: streams.size, ...stats }),
  };
}
