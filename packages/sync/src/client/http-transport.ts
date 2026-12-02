// SyncTransport over HTTP to the self-hosted server (protocol in ../http/protocol.ts).
// Browser-safe: fetch only. The token is read from secure storage for each request
// and sent only in the Authorization header; cookies are never used.
//
// ui-008 (contract v0.3): every transport failure says why in ContractError.reason,
// and errors that come from an HTTP response carry ContractError.status:
//   device_offline  not sent: the platform reports no network      (code offline)
//   network         fetch failed: DNS, TLS, refused, blocked (CSP)  (code offline)
//   timeout         aborted by this transport's own timer           (code offline)
//   server_error    5xx without a protocol body                     (code unknown)
//   bad_response    an answer that is not this protocol's JSON      (code unknown)
// `offline` means the request may or may not have reached the server; both offline
// and unknown keep queued operations, so transient failures never drop work.
import { err, ok } from '@synclife/contracts';
import type { ContractError, ErrorCode } from '@synclife/contracts';
import { HEALTH_PATH, encodeRequest } from '../http/protocol';
import { isPlainObject } from '../util';
import { UNAUTHENTICATED_METHODS } from './transport';
import type { SyncTransport } from './transport';

export interface HttpTransportOptions {
  baseUrl: string;
  /** Current session token from secure storage (null when signed out). */
  getToken: () => Promise<string | null>;
  fetch?: typeof fetch;
  /** Per-request timeout. Default 30 s (batches and restores: 120 s). */
  timeoutMs?: number;
  /** Connectivity probe backoff while offline. Defaults 1 s doubling to 30 s. */
  probeMinMs?: number;
  probeMaxMs?: number;
  /** Allow plain http:// to hosts other than this machine, the home network and *.local (not recommended). */
  allowInsecureHttp?: boolean;
}

/** Transport failure reasons (ui-008; part of KnownErrorReason in contract v0.3). */
export type TransportFailureReason = 'device_offline' | 'network' | 'timeout' | 'server_error' | 'bad_response';

export interface TransportFailure {
  reason: TransportFailureReason | string;
  /** HTTP status, when the failure came from a response. */
  status?: number;
}

export interface HttpTransport extends SyncTransport {
  readonly baseUrl: string;
  /** How the last failed request ended (null after a success). For a sync badge or diagnostics. */
  lastFailure(): TransportFailure | null;
  /** GET /v1/health (no token): the server's protocol and contract versions (v0.3). */
  health(): Promise<{ protocol: number; contractVersion: string | null } | null>;
  /** Platform network events or tests. Going online triggers a sync in the client. */
  setOnline(online: boolean): void;
  /** Called by the realtime stream when the server reports new changes. */
  notifyServerChange(): void;
  close(): void;
}

const CODES = new Set<ErrorCode>(['unauthorized', 'invalid', 'conflict', 'offline', 'not_found', 'unknown']);

function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.localhost')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (!m) return /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h);
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Validates and normalises the server address. https anywhere; http only to this machine or the home network. */
export function normaliseBaseUrl(baseUrl: string, allowInsecureHttp = false): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('baseUrl must be an absolute http(s) URL');
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('baseUrl must not contain credentials, a query or a fragment');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('baseUrl must use https (or http on the home network)');
  if (url.protocol === 'http:' && !allowInsecureHttp && !isPrivateHost(url.hostname)) throw new Error('Use https:// for a server outside this machine or home network');
  return url.toString().replace(/\/+$/, '');
}

function readError(value: unknown): ContractError | null {
  if (!isPlainObject(value) || typeof value.code !== 'string' || !CODES.has(value.code as ErrorCode) || typeof value.message !== 'string') return null;
  const e: ContractError = { code: value.code as ErrorCode, message: value.message.slice(0, 500) };
  if (Array.isArray(value.issues)) e.issues = (value.issues as unknown[]).filter(isPlainObject).map((i) => ({ path: String(i.path ?? ''), message: String(i.message ?? '') }));
  if (value.current !== undefined) e.current = value.current;
  if (typeof value.reason === 'string') e.reason = value.reason.slice(0, 64);
  return e;
}

export function createHttpTransport(options: HttpTransportOptions): HttpTransport {
  const baseUrl = normaliseBaseUrl(options.baseUrl, options.allowInsecureHttp);
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const probeMin = options.probeMinMs ?? 1_000;
  const probeMax = options.probeMaxMs ?? 30_000;
  const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
  let online = nav?.onLine ?? true;
  /** The platform says there is no network (read fresh each time). */
  const deviceOffline = (): boolean => nav?.onLine === false;
  /** Why the transport is latched offline: the platform said so, or the last request failed. */
  let offlineReason: TransportFailureReason = 'device_offline';
  let last: TransportFailure | null = null;
  let closed = false;
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let probeDelay = probeMin;
  const connectivity = new Set<(online: boolean) => void>();
  const changes = new Set<() => void>();

  const setOnline = (value: boolean, reason: TransportFailureReason = 'device_offline') => {
    if (closed) return;
    if (!value) offlineReason = reason;
    if (value === online) return;
    online = value;
    if (value) {
      probeDelay = probeMin;
      if (probeTimer) clearTimeout(probeTimer);
      probeTimer = null;
    } else {
      scheduleProbe();
    }
    for (const l of [...connectivity]) l(value);
  };

  function scheduleProbe(): void {
    if (closed || probeTimer) return;
    probeTimer = setTimeout(async () => {
      probeTimer = null;
      try {
        const res = await doFetch(`${baseUrl}${HEALTH_PATH}`, { method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error' });
        if (res.ok) {
          setOnline(true);
          return;
        }
      } catch {
        // still unreachable
      }
      probeDelay = Math.min(probeDelay * 2, probeMax);
      scheduleProbe();
    }, probeDelay);
    (probeTimer as { unref?: () => void }).unref?.();
  }

  const onlineListener = () => setOnline(true);
  const offlineListener = () => setOnline(false, 'device_offline');
  /** A failure with a machine-readable reason (and the HTTP status when there was a response). */
  const failure = (code: ErrorCode, message: string, reason: TransportFailureReason, status?: number): { ok: false; error: ContractError } => {
    last = status === undefined ? { reason } : { reason, status };
    const error: ContractError = { code, message, reason, ...(status !== undefined ? { status } : {}) };
    return { ok: false, error };
  };
  const win = globalThis as { addEventListener?: (t: string, l: () => void) => void; removeEventListener?: (t: string, l: () => void) => void };
  win.addEventListener?.('online', onlineListener);
  win.addEventListener?.('offline', offlineListener);

  return {
    baseUrl,
    async call(method, ...args) {
      if (closed) return err('offline', 'The connection was closed');
      if (deviceOffline()) {
        setOnline(false, 'device_offline');
        return failure('offline', 'You are offline', 'device_offline');
      }
      if (!online) {
        return offlineReason === 'device_offline'
          ? failure('offline', 'You are offline', 'device_offline')
          : failure('offline', 'Cannot reach the sync server', offlineReason);
      }
      const needsToken = !UNAUTHENTICATED_METHODS.includes(method);
      const token = needsToken ? await options.getToken() : null;
      if (needsToken && !token) return err('unauthorized', 'Sign in again', { reason: 'invalid_token', issues: [{ path: 'auth', message: 'invalid_token' }] });
      const req = encodeRequest(method, args);
      const headers: Record<string, string> = { accept: 'application/json' };
      if (token) headers.authorization = `Bearer ${token}`;
      if (req.body !== undefined) headers['content-type'] = 'application/json';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), method === 'applyBatch' || method === 'restoreHousehold' ? Math.max(timeoutMs, 120_000) : timeoutMs);
      let res: Response;
      try {
        res = await doFetch(`${baseUrl}${req.path}`, {
          method: req.verb,
          headers,
          ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
          signal: controller.signal,
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
        });
      } catch {
        clearTimeout(timer);
        const reason: TransportFailureReason = controller.signal.aborted ? 'timeout' : deviceOffline() ? 'device_offline' : 'network';
        setOnline(false, reason);
        return failure('offline', reason === 'timeout' ? 'The sync server took too long to answer' : reason === 'device_offline' ? 'You are offline' : 'Cannot reach the sync server', reason);
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        clearTimeout(timer);
        if (controller.signal.aborted) {
          setOnline(false, 'timeout');
          return failure('offline', 'The sync server took too long to answer', 'timeout', res.status);
        }
        return res.status >= 500
          ? failure('unknown', 'The sync server had a problem; will retry', 'server_error', res.status)
          : failure('unknown', 'The server sent an unreadable response', 'bad_response', res.status);
      }
      clearTimeout(timer);
      if (isPlainObject(body) && body.ok === true && 'value' in body) {
        last = null;
        return ok(body.value);
      }
      if (isPlainObject(body) && body.ok === false) {
        const e = readError(body.error);
        if (e) {
          // The server's own answer: its code and reason stand; the status is added (v0.3 ContractError.status).
          last = { reason: e.reason ?? e.code, status: res.status };
          return { ok: false, error: { ...e, status: res.status } };
        }
      }
      return res.status >= 500
        ? failure('unknown', 'The sync server had a problem; will retry', 'server_error', res.status)
        : failure('unknown', 'The server sent an unreadable response', 'bad_response', res.status);
    },
    lastFailure: () => (last ? { ...last } : null),
    async health() {
      try {
        const res = await doFetch(`${baseUrl}${HEALTH_PATH}`, { method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error' });
        const body = (await res.json()) as unknown;
        if (!isPlainObject(body) || body.ok !== true || !isPlainObject(body.value) || typeof body.value.protocol !== 'number') return null;
        return { protocol: body.value.protocol, contractVersion: typeof body.value.contractVersion === 'string' ? body.value.contractVersion.slice(0, 32) : null };
      } catch {
        return null;
      }
    },
    isOnline: () => online && !closed,
    onConnectivityChange(listener) {
      connectivity.add(listener);
      return () => connectivity.delete(listener);
    },
    onServerChange(listener) {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    setOnline,
    notifyServerChange() {
      if (closed) return;
      for (const l of [...changes]) l();
    },
    close() {
      closed = true;
      if (probeTimer) clearTimeout(probeTimer);
      probeTimer = null;
      win.removeEventListener?.('online', onlineListener);
      win.removeEventListener?.('offline', offlineListener);
    },
  };
}
