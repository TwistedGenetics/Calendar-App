// Client <-> server transport. The client only ever talks to the backend through
// this interface; the token is attached by the transport (never by the caller).
// Two implementations: createInProcessTransport (simulated network to an
// in-process core: JSON on the wire, online/offline, lost responses, server
// errors) and createHttpTransport (client/http-transport.ts, the self-hosted server).
import { err } from '@synclife/contracts';
import type {
  BatchResult,
  Calendar,
  CalendarEvent,
  CalendarPatch,
  ChangeCursor,
  ChangeSet,
  EventDraft,
  EventId,
  EventQuery,
  Result,
  RevisionedWriteMeta,
  Session,
  Unsubscribe,
  WriteMeta,
} from '@synclife/contracts';
import type { AccessToken, AccountInfo, AuthGrant, BackendApi, HouseholdBackup, InviteTicket, MemoryBackend, RestoreSummary } from '../backend/types';
import type { WireBatch, WirePatch } from '../validation';

export interface TransportMethods {
  getSession: { args: []; result: Session };
  listCalendars: { args: []; result: Calendar[] };
  listEvents: { args: [EventQuery]; result: CalendarEvent[] };
  createEvent: { args: [EventDraft, WriteMeta]; result: CalendarEvent };
  updateEvent: { args: [EventId, WirePatch, RevisionedWriteMeta]; result: CalendarEvent };
  deleteEvent: { args: [EventId, RevisionedWriteMeta]; result: CalendarEvent };
  restoreEvent: { args: [EventId, RevisionedWriteMeta]; result: CalendarEvent };
  applyBatch: { args: [WireBatch, WriteMeta]; result: BatchResult };
  updateCalendar: { args: [string, CalendarPatch, RevisionedWriteMeta]; result: Calendar };
  pullChanges: { args: [ChangeCursor | null]; result: ChangeSet };
  signOut: { args: [] | [{ refreshToken?: string }]; result: null };
  // accounts and pairing (v0.2); persistent sign-in (v0.3, ADR-020)
  signUp: { args: [{ email: string; password: string; displayName: string; persist?: boolean; deviceKey?: unknown }]; result: AuthGrant };
  signIn: { args: [{ email: string; password: string; persist?: boolean; deviceKey?: unknown }]; result: AuthGrant };
  refreshSession: { args: [{ refreshToken: string; proof: string }]; result: AuthGrant };
  getAccount: { args: []; result: AccountInfo };
  createHousehold: { args: [{ name: string; workCalendar: { name: string; color: string }; familyCalendar?: { name: string; color: string } }]; result: AccountInfo };
  createInvite: { args: [{ ttlMinutes?: number }]; result: InviteTicket };
  acceptInvite: { args: [{ code: string; workCalendar: { name: string; color: string } }]; result: Session };
  revokeInvite: { args: [{ code: string }]; result: null };
  leaveHousehold: { args: []; result: null };
  removePartner: { args: []; result: null };
  exportHousehold: { args: []; result: HouseholdBackup };
  restoreHousehold: { args: [unknown, WriteMeta]; result: RestoreSummary };
}

export type TransportMethod = keyof TransportMethods;

/** Methods that do not need (or send) a session token. */
export const UNAUTHENTICATED_METHODS: readonly TransportMethod[] = ['signUp', 'signIn', 'refreshSession'];

export interface SyncTransport {
  /** Results are untrusted until the client validates them. `offline` means the request may or may not have reached the server. */
  call<M extends TransportMethod>(method: M, ...args: TransportMethods[M]['args']): Promise<Result<unknown>>;
  isOnline(): boolean;
  onConnectivityChange(listener: (online: boolean) => void): Unsubscribe;
  /** Optional realtime hint (no data): the household's feed has new changes. */
  onServerChange(listener: () => void): Unsubscribe;
}

export type TransportFault =
  /** The server applies the request but the response is lost (client sees `offline`). */
  | 'drop-response'
  /** The request never reaches the server (client sees `offline`). */
  | 'drop-request'
  /** The server fails before doing anything (client sees `unknown`). */
  | 'server-error';

export interface InProcessTransport extends SyncTransport {
  setOnline(online: boolean): void;
  /** Queue faults for the next calls (one fault per call, in order). */
  injectFaults(...faults: TransportFault[]): void;
  /** Requests that reached the server, by method (tests use this to count retries). */
  readonly delivered: Record<string, number>;
}

export interface InProcessTransportOptions {
  /** Supplies the current access token (from secure storage in a real app). */
  getToken: () => AccessToken | null | Promise<AccessToken | null>;
  online?: boolean;
}

const wire = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/** Calls the backend method behind a transport method (used by the in-process transport and the HTTP server). */
export async function dispatchToBackend(api: BackendApi, token: AccessToken, method: TransportMethod, args: unknown[]): Promise<Result<unknown>> {
  switch (method) {
    case 'getSession':
      return api.getSession(token);
    case 'listCalendars':
      return api.listCalendars(token);
    case 'listEvents':
      return api.listEvents(token, args[0]);
    case 'createEvent':
      return api.createEvent(token, args[0], args[1]);
    case 'updateEvent':
      return api.updateEvent(token, args[0], args[1], args[2]);
    case 'deleteEvent':
      return api.deleteEvent(token, args[0], args[1]);
    case 'restoreEvent':
      return api.restoreEvent(token, args[0], args[1]);
    case 'applyBatch':
      return api.applyBatch(token, args[0], args[1]);
    case 'updateCalendar':
      return api.updateCalendar(token, args[0], args[1], args[2]);
    case 'pullChanges':
      return api.pullChanges(token, args[0]);
    case 'signOut':
      return api.signOut(token, args[0]);
    case 'refreshSession':
      return api.refreshSession(args[0], args[1] as { path?: string } | undefined);
    case 'signUp':
      return api.signUp(args[0]);
    case 'signIn':
      return api.signIn(args[0]);
    case 'getAccount':
      return api.getAccount(token);
    case 'createHousehold':
      return api.createHousehold(token, args[0]);
    case 'createInvite':
      return api.createInvite(token, args[0]);
    case 'acceptInvite':
      return api.acceptInvite(token, args[0]);
    case 'revokeInvite':
      return api.revokeInvite(token, args[0]);
    case 'leaveHousehold':
      return api.leaveHousehold(token);
    case 'removePartner':
      return api.removePartner(token);
    case 'exportHousehold':
      return api.exportHousehold(token);
    case 'restoreHousehold':
      return api.restoreHousehold(token, args[0], args[1]);
  }
}

/** Connects a client to an in-process backend, simulating a JSON network hop. */
export function createInProcessTransport(backend: MemoryBackend, options: InProcessTransportOptions): InProcessTransport {
  let online = options.online ?? true;
  const faults: TransportFault[] = [];
  const connectivity = new Set<(online: boolean) => void>();
  const delivered: Record<string, number> = {};
  /** Last token seen by call(); used to scope realtime hints to the caller's household. */
  let lastToken: AccessToken | null = null;

  return {
    async call(method, ...args) {
      // Always asynchronous, like a real request.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!online) return err('offline', 'You are offline');
      const fault = faults.shift();
      if (fault === 'drop-request') return err('offline', 'Connection lost');
      if (fault === 'server-error') return err('unknown', 'Server error; will retry');
      const token = UNAUTHENTICATED_METHODS.includes(method) ? '' : await options.getToken();
      if (token === null) return err('unauthorized', 'Sign in again', { reason: 'invalid_token', issues: [{ path: 'auth', message: 'invalid_token' }] });
      if (token) lastToken = token;
      delivered[method] = (delivered[method] ?? 0) + 1;
      const result = wire(await dispatchToBackend(backend, token, method, wire(args)));
      if (fault === 'drop-response') return err('offline', 'Connection lost');
      return result;
    },
    isOnline: () => online,
    onConnectivityChange(listener) {
      connectivity.add(listener);
      return () => connectivity.delete(listener);
    },
    onServerChange(listener) {
      return backend.onChange((householdId) => {
        void (async () => {
          const token = (await options.getToken()) ?? lastToken;
          if (!online || token === null) return;
          const account = backend.getAccount(token);
          if (account.ok && account.value.household?.id === householdId) listener();
          // A removed partner hears about it too (their next call reports membership_revoked).
          else if (!account.ok || account.value.household === null) listener();
        })();
      });
    },
    setOnline(value) {
      if (value === online) return;
      online = value;
      for (const l of [...connectivity]) l(value);
    },
    injectFaults(...f) {
      faults.push(...f);
    },
    delivered,
  };
}
