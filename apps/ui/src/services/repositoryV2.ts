// Presents any contract repository as RepositoryAdapterV2 (contract v0.2.0) for the UI.
//
// Stream C is adding the v0.2 methods to @synclife/sync. Until they land, this
// wrapper feature-detects each one and otherwise falls back to behaviour the v0.1
// sync client already documents (packages/sync/README.md):
//   * restoreEvent   -> native when present; otherwise an update of the tombstone at
//                       its current revision, which the v0.1 client documents as a
//                       restore (same event ID, revision + 1). Exact undo either way.
//   * updateCalendar -> native when present; otherwise a typed error with
//                       reason 'unsupported' (nothing is changed).
//   * offline rule 2 -> applyBatch, updateCalendar, resolveConflict and pullChanges
//                       return `offline` while the device is offline (the v0.1 client
//                       would queue a batch). v0.3 (sync-004): an offline restoreEvent
//                       goes to a client that restores natively, which applies it
//                       optimistically (every field), queues it and returns the event;
//                       only the v0.1 tombstone-update fallback still refuses offline.
//   * SyncState      -> `rejected` from getRejectedOperations() and `authProblem` from
//                       the last authentication failure, when the client has no v0.2 state.
import { err } from '@synclife/contracts';
import type {
  Calendar,
  CalendarEvent,
  CalendarPatch,
  ContractError,
  EventId,
  OperationId,
  RejectedOperation,
  RepositoryAdapter,
  RepositoryAdapterV2,
  Result,
  RevisionedWriteMeta,
  SyncState,
} from '@synclife/contracts';

/** Optional extras a concrete client may have (the v0.1 SyncClient has all but the v0.2 methods). */
interface ClientExtras {
  start?(): Promise<unknown>;
  whenIdle?(): Promise<void>;
  getRejectedOperations?(): RejectedOperation[];
  getLastError?(): ContractError | null;
  dismissRejected?(operationId: OperationId): Promise<void>;
  clear?(): Promise<void>;
  signOut?(): Promise<void>;
  dispose?(): void;
  restoreEvent?(id: EventId, meta: RevisionedWriteMeta): Promise<Result<CalendarEvent>>;
  updateCalendar?(id: string, patch: CalendarPatch, meta: RevisionedWriteMeta): Promise<Result<Calendar>>;
}

export interface UiRepository extends RepositoryAdapterV2 {
  /** Which v0.2 capabilities the underlying client provides natively. */
  readonly supports: { restore: 'native' | 'tombstone-update'; calendarUpdates: boolean };
  /** Loads the local cache and syncs once (no-op for clients without a start step). */
  start(): Promise<void>;
  /** Resolves when nothing is in flight. */
  whenIdle(): Promise<void>;
  dispose(): void;
}

const WIDE_DAYS = 3 * 366;

export const AUTH_PROBLEMS = ['invalid_token', 'membership_revoked', 'household_not_paired'] as const;
type AuthProblem = (typeof AUTH_PROBLEMS)[number];

/** Stable reason of a contract error: v0.2 `reason`, or v0.1 sync's `issues[{ path: 'auth' | 'invite' }]`. */
export function reasonOf(error: ContractError | null | undefined): string | undefined {
  if (!error) return undefined;
  if (error.reason) return error.reason;
  const issue = error.issues?.find((i) => i.path === 'auth' || i.path === 'invite' || i.path === 'household');
  return issue?.message;
}

export function upgradeRepository(inner: RepositoryAdapter & ClientExtras, options: { now?: () => Date } = {}): UiRepository {
  const now = options.now ?? (() => new Date());
  const offline = <T>(what: string): Result<T> => err('offline', `You’re offline. ${what} needs a connection.`);
  const isOffline = () => inner.getSyncState().status === 'offline';

  const augment = (state: SyncState): SyncState => {
    const next: SyncState = { ...state };
    if (next.rejected === undefined && inner.getRejectedOperations) {
      const rejected = inner.getRejectedOperations();
      if (rejected.length) next.rejected = rejected;
    }
    if (next.authProblem === undefined && inner.getLastError) {
      const reason = reasonOf(inner.getLastError());
      if (reason && (AUTH_PROBLEMS as readonly string[]).includes(reason)) next.authProblem = reason as AuthProblem;
    }
    return next;
  };

  const repo: UiRepository = {
    supports: {
      restore: typeof inner.restoreEvent === 'function' ? 'native' : 'tombstone-update',
      calendarUpdates: typeof inner.updateCalendar === 'function',
    },
    getSession: () => inner.getSession(),
    listCalendars: () => inner.listCalendars(),
    listEvents: (q) => inner.listEvents(q),
    createEvent: (d, m) => inner.createEvent(d, m),
    updateEvent: (id, p, m) => inner.updateEvent(id, p, m),
    deleteEvent: (id, m) => inner.deleteEvent(id, m),
    applyBatch: (b, m) => (isOffline() ? Promise.resolve(offline('Importing')) : inner.applyBatch(b, m)),
    pullChanges: (c) => (isOffline() ? Promise.resolve(offline('Syncing')) : inner.pullChanges(c)),
    subscribe: (l) => inner.subscribe(l),
    getSyncState: () => augment(inner.getSyncState()),
    onSyncState: (l) => inner.onSyncState((s) => l(augment(s))),
    resolveConflict: (id, r) => (isOffline() ? Promise.resolve(offline('Resolving a conflict')) : inner.resolveConflict(id, r)),

    async restoreEvent(id, meta) {
      if (inner.restoreEvent) return inner.restoreEvent(id, meta);
      if (isOffline()) return offline('Restoring');
      const day = 86_400_000;
      const window = { start: new Date(now().getTime() - WIDE_DAYS * day).toISOString().replace(/\.\d{3}Z$/, 'Z'), end: new Date(now().getTime() + WIDE_DAYS * day).toISOString().replace(/\.\d{3}Z$/, 'Z') };
      const listed = await inner.listEvents({ window, includeDeleted: true });
      if (!listed.ok) return listed;
      const tombstone = listed.value.find((e) => e.id === id);
      if (!tombstone) return err('not_found', 'This event no longer exists.');
      if (!tombstone.deletedAt) return err('conflict', 'This event is not deleted.', { current: tombstone });
      if (tombstone.revision !== meta.expectedRevision) return err('conflict', 'This event was changed since it was deleted.', { current: tombstone });
      // v0.1 sync: updating a tombstone at its current revision restores it under the same ID.
      return inner.updateEvent(id, { title: tombstone.title }, meta);
    },

    async updateCalendar(id, patch, meta) {
      if (!inner.updateCalendar) return err('unknown', 'Renaming calendars isn’t available with this connection yet.', { reason: 'unsupported' });
      if (isOffline()) return offline('Renaming a calendar');
      return inner.updateCalendar(id, patch, meta);
    },

    async dismissRejected(operationId) {
      await inner.dismissRejected?.(operationId);
    },
    async clear() {
      await inner.clear?.();
    },
    async start() {
      await inner.start?.();
    },
    async whenIdle() {
      await inner.whenIdle?.();
    },
    dispose() {
      inner.dispose?.();
    },
  };
  return repo;
}
