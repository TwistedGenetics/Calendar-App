// Client <-> server transport. The client only ever talks to the backend through
// this interface; a hosted backend would implement it over HTTPS with the token
// attached by the transport (never by the caller). The in-process implementation
// simulates the network: JSON on the wire, online/offline, lost responses and
// server errors.
import { err } from '@synclife/contracts';
import type {
  BatchResult,
  Calendar,
  CalendarEvent,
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
import type { AccessToken, BackendApi, MemoryBackend } from '../backend/types';
import type { WireBatch, WirePatch } from '../validation';

export interface TransportMethods {
  getSession: { args: []; result: Session };
  listCalendars: { args: []; result: Calendar[] };
  listEvents: { args: [EventQuery]; result: CalendarEvent[] };
  createEvent: { args: [EventDraft, WriteMeta]; result: CalendarEvent };
  updateEvent: { args: [EventId, WirePatch, RevisionedWriteMeta]; result: CalendarEvent };
  deleteEvent: { args: [EventId, RevisionedWriteMeta]; result: CalendarEvent };
  applyBatch: { args: [WireBatch, WriteMeta]; result: BatchResult };
  pullChanges: { args: [ChangeCursor | null]; result: ChangeSet };
  signOut: { args: []; result: null };
}

export type TransportMethod = keyof TransportMethods;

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
  getToken: () => AccessToken | null;
  online?: boolean;
}

const wire = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/** Connects a client to an in-process backend, simulating a JSON network hop. */
export function createInProcessTransport(backend: MemoryBackend, options: InProcessTransportOptions): InProcessTransport {
  let online = options.online ?? true;
  const faults: TransportFault[] = [];
  const connectivity = new Set<(online: boolean) => void>();
  const delivered: Record<string, number> = {};

  function dispatch(api: BackendApi, token: AccessToken, method: TransportMethod, args: unknown[]): Result<unknown> {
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
      case 'applyBatch':
        return api.applyBatch(token, args[0], args[1]);
      case 'pullChanges':
        return api.pullChanges(token, args[0]);
      case 'signOut':
        return api.signOut(token);
    }
  }

  return {
    async call(method, ...args) {
      // Always asynchronous, like a real request.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!online) return err('offline', 'You are offline');
      const fault = faults.shift();
      if (fault === 'drop-request') return err('offline', 'Connection lost');
      if (fault === 'server-error') return err('unknown', 'Server error; will retry');
      const token = options.getToken();
      if (token === null) return err('unauthorized', 'Sign in again', { issues: [{ path: 'auth', message: 'invalid_token' }] });
      delivered[method] = (delivered[method] ?? 0) + 1;
      const result = wire(dispatch(backend, token, method, wire(args)));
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
        const token = options.getToken();
        if (!online || token === null) return;
        const account = backend.getAccount(token);
        if (account.ok && account.value.household?.id === householdId) listener();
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
