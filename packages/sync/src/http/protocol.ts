// HTTP protocol v1 of the self-hosted sync server, shared by the client transport
// (packages/sync) and the server (backend/server) so the two cannot disagree.
// JSON in, JSON out. Every response body is a contract `Result`:
//   200 { ok: true, value }     4xx/5xx { ok: false, error: ContractError }
// The session token travels only in `Authorization: Bearer <token>`, never in a URL.
import type { ContractError } from '@synclife/contracts';
import type { TransportMethod } from '../client/transport';

export type HttpVerb = 'GET' | 'POST' | 'PATCH';

export interface RouteSpec {
  verb: HttpVerb;
  /** `:id` marks a path parameter. */
  path: string;
  /** Request-body keys (strict), or null for no body. */
  body: readonly string[] | null;
  /** Largest accepted request body in bytes. */
  maxBody: number;
}

const KB = 1024;
const MB = 1024 * KB;

export const PROTOCOL_VERSION = 1;
export const HEALTH_PATH = '/v1/health';
/** Server-Sent Events: `change` (id = cursor) and `auth` (session or membership ended). Resume with `Last-Event-ID`. */
export const STREAM_PATH = '/v1/stream';

export const ROUTES: Record<TransportMethod, RouteSpec> = {
  signUp: { verb: 'POST', path: '/v1/auth/sign-up', body: ['email', 'password', 'displayName', 'persist', 'deviceKey'], maxBody: 4 * KB },
  signIn: { verb: 'POST', path: '/v1/auth/sign-in', body: ['email', 'password', 'persist', 'deviceKey'], maxBody: 4 * KB },
  signOut: { verb: 'POST', path: '/v1/auth/sign-out', body: ['refreshToken'], maxBody: KB },
  refreshSession: { verb: 'POST', path: '/v1/auth/refresh', body: ['refreshToken', 'proof'], maxBody: 4 * KB },
  getAccount: { verb: 'GET', path: '/v1/account', body: null, maxBody: 0 },
  createHousehold: { verb: 'POST', path: '/v1/household', body: ['name', 'workCalendar', 'familyCalendar'], maxBody: 4 * KB },
  leaveHousehold: { verb: 'POST', path: '/v1/household/leave', body: [], maxBody: KB },
  removePartner: { verb: 'POST', path: '/v1/household/remove-partner', body: [], maxBody: KB },
  createInvite: { verb: 'POST', path: '/v1/invites', body: ['ttlMinutes'], maxBody: KB },
  acceptInvite: { verb: 'POST', path: '/v1/invites/accept', body: ['code', 'workCalendar'], maxBody: 4 * KB },
  revokeInvite: { verb: 'POST', path: '/v1/invites/revoke', body: ['code'], maxBody: KB },
  getSession: { verb: 'GET', path: '/v1/session', body: null, maxBody: 0 },
  listCalendars: { verb: 'GET', path: '/v1/calendars', body: null, maxBody: 0 },
  updateCalendar: { verb: 'PATCH', path: '/v1/calendars/:id', body: ['patch', 'meta'], maxBody: 4 * KB },
  listEvents: { verb: 'POST', path: '/v1/events/query', body: ['query'], maxBody: 8 * KB },
  createEvent: { verb: 'POST', path: '/v1/events', body: ['draft', 'meta'], maxBody: 64 * KB },
  updateEvent: { verb: 'PATCH', path: '/v1/events/:id', body: ['patch', 'meta'], maxBody: 64 * KB },
  deleteEvent: { verb: 'POST', path: '/v1/events/:id/delete', body: ['meta'], maxBody: KB },
  restoreEvent: { verb: 'POST', path: '/v1/events/:id/restore', body: ['meta'], maxBody: KB },
  applyBatch: { verb: 'POST', path: '/v1/batches', body: ['batch', 'meta'], maxBody: 4 * MB },
  pullChanges: { verb: 'GET', path: '/v1/changes', body: null, maxBody: 0 },
  exportHousehold: { verb: 'GET', path: '/v1/export', body: null, maxBody: 0 },
  restoreHousehold: { verb: 'POST', path: '/v1/restore', body: ['backup', 'meta'], maxBody: 16 * MB },
};

export interface EncodedRequest {
  verb: HttpVerb;
  /** Path with parameters filled in and the query string appended. */
  path: string;
  body?: Record<string, unknown>;
}

/** Turns a transport call into an HTTP request (client side). */
export function encodeRequest(method: TransportMethod, args: unknown[]): EncodedRequest {
  const route = ROUTES[method];
  const withId = (id: unknown) => route.path.replace(':id', encodeURIComponent(String(id)));
  switch (method) {
    case 'pullChanges':
      return { verb: route.verb, path: args[0] === null || args[0] === undefined ? route.path : `${route.path}?cursor=${encodeURIComponent(String(args[0]))}` };
    case 'listEvents':
      return { verb: route.verb, path: route.path, body: { query: args[0] } };
    case 'createEvent':
      return { verb: route.verb, path: route.path, body: { draft: args[0], meta: args[1] } };
    case 'updateEvent':
    case 'updateCalendar':
      return { verb: route.verb, path: withId(args[0]), body: { patch: args[1], meta: args[2] } };
    case 'deleteEvent':
    case 'restoreEvent':
      return { verb: route.verb, path: withId(args[0]), body: { meta: args[1] } };
    case 'applyBatch':
      return { verb: route.verb, path: route.path, body: { batch: args[0], meta: args[1] } };
    case 'restoreHousehold':
      return { verb: route.verb, path: route.path, body: { backup: args[0], meta: args[1] } };
    case 'signUp':
    case 'signIn':
    case 'signOut':
    case 'refreshSession':
    case 'createHousehold':
    case 'createInvite':
    case 'acceptInvite':
    case 'revokeInvite':
      return { verb: route.verb, path: route.path, body: (args[0] ?? {}) as Record<string, unknown> };
    default:
      return route.body === null ? { verb: route.verb, path: route.path } : { verb: route.verb, path: route.path, body: {} };
  }
}

/** Turns a validated request body back into transport-call arguments (server side). */
export function decodeArgs(method: TransportMethod, params: { id?: string; cursor: string | null; path?: string }, body: Record<string, unknown>): unknown[] {
  switch (method) {
    case 'pullChanges':
      return [params.cursor];
    case 'listEvents':
      return [body.query];
    case 'createEvent':
      return [body.draft, body.meta];
    case 'updateEvent':
    case 'updateCalendar':
      return [params.id, body.patch, body.meta];
    case 'deleteEvent':
    case 'restoreEvent':
      return [params.id, body.meta];
    case 'applyBatch':
      return [body.batch, body.meta];
    case 'restoreHousehold':
      return [body.backup, body.meta];
    case 'refreshSession':
      return [body, { path: params.path }];
    case 'signUp':
    case 'signIn':
    case 'signOut':
    case 'createHousehold':
    case 'createInvite':
    case 'acceptInvite':
    case 'revokeInvite':
      return [body];
    default:
      return [];
  }
}

const AUTHENTICATION_REASONS = new Set(['invalid_token', 'invalid_credentials', 'session_expired', 'device_key_mismatch', 'proof_stale', 'proof_replayed']);

/** HTTP status for a contract error. */
export function statusFor(error: ContractError): number {
  switch (error.code) {
    case 'invalid':
      return error.reason === 'body_too_large' ? 413 : error.reason === 'unsupported_media_type' ? 415 : 400;
    case 'unauthorized':
      // Authentication failures (sign in or renew again) are 401; permission and membership answers are 403.
      return AUTHENTICATION_REASONS.has(error.reason ?? '') ? 401 : 403;
    case 'not_found':
      return 404;
    case 'conflict':
      return 409;
    case 'unknown':
      return error.reason === 'rate_limited' ? 429 : 500;
    case 'offline':
      return 503;
  }
}
