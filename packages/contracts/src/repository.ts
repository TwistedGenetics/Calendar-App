// Repository adapter contract (implemented by packages/sync; a mock with the same
// observable behaviour is used by the UI). The server re-validates authorisation;
// clients never send roles.
import type { Calendar, CalendarEvent, EventDraft, EventPatch, Member } from './model';
import type { BatchId, CalendarId, ContractError, EventId, HouseholdId, Instant, OperationId, Result, TimeWindow, UserId } from './primitives';

export interface Session {
  userId: UserId;
  householdId: HouseholdId;
  members: [Member, Member];
  /**
   * v0.3 (ADR-021): how long deleted events stay restorable. After that the tombstone is purged
   * and `restoreEvent` returns `not_found` with reason 'restore_expired'.
   */
  retention?: { deletedEventDays: number };
}

export interface EventQuery {
  window: TimeWindow;
  calendarIds?: CalendarId[];
  /** Include tombstones (sync clients need deletes). Default false. */
  includeDeleted?: boolean;
}

/** Every write carries a client-generated operation ID; replays with the same ID are idempotent. */
export interface WriteMeta {
  operationId: OperationId;
}

export interface RevisionedWriteMeta extends WriteMeta {
  /** Optimistic concurrency: the revision the client last saw. Mismatch -> `conflict`. */
  expectedRevision: number;
}

export type BatchOperation =
  | { op: 'create'; draft: EventDraft }
  | { op: 'update'; id: EventId; patch: EventPatch; expectedRevision: number }
  | { op: 'delete'; id: EventId; expectedRevision: number }
  /** v0.2: revive a tombstone, keeping its ID. Same authorisation as delete; expectedRevision must equal the tombstone's. */
  | { op: 'restore'; id: EventId; expectedRevision: number };

/** Applied atomically: all operations succeed or none do. */
export interface WriteBatch {
  batchId: BatchId;
  operations: BatchOperation[];
}

export interface BatchResult {
  batchId: BatchId;
  /** Resulting state of each touched event, in operation order (tombstones for deletes). */
  events: CalendarEvent[];
}

/** Opaque, monotonic position in the change feed. */
export type ChangeCursor = string;

export interface ChangeSet {
  cursor: ChangeCursor;
  /** v0.2: more changes are available; pull again with `cursor` until false or absent. */
  hasMore?: boolean;
  /** Created, updated or deleted (tombstoned) events since the previous cursor. */
  events: CalendarEvent[];
  calendars: Calendar[];
}

export type ConnectionStatus = 'online' | 'offline' | 'syncing';

export interface ConflictRecord {
  operationId: OperationId;
  eventId: EventId;
  /** What this device tried to write. */
  local: { kind: 'update'; patch: EventPatch } | { kind: 'delete' } | { kind: 'create'; draft: EventDraft } | { kind: 'restore' };
  /** Authoritative server version at detection time. */
  remote: CalendarEvent;
  /** v0.2 (optional): the version the local change started from, for a three-way view. */
  base?: CalendarEvent;
  detectedAt: Instant;
}

/** v0.2 (sync-002): a queued write the server refused for a reason other than a conflict. Not retried. */
export interface RejectedOperation {
  operationId: OperationId;
  kind: 'create' | 'update' | 'delete' | 'restore' | 'batch';
  eventIds: EventId[];
  error: Omit<ContractError, 'current'>;
  rejectedAt: Instant;
}

export interface SyncState {
  status: ConnectionStatus;
  /** Queued operations not yet acknowledged by the server. */
  pendingOperations: number;
  /** Unresolved conflicts. Never resolved silently (no last-write-wins). */
  conflicts: ConflictRecord[];
  lastSyncedAt?: Instant;
  /** v0.2: refused operations, kept until dismissed. */
  rejected?: RejectedOperation[];
  /** v0.2: why the adapter cannot sync at all. `membership_revoked` means the cache has been wiped. */
  authProblem?: 'invalid_token' | 'membership_revoked' | 'household_not_paired';
}

export type ConflictResolution = { choose: 'local' } | { choose: 'remote' } | { merged: EventPatch };

export type Unsubscribe = () => void;

export interface RepositoryAdapter {
  getSession(): Promise<Result<Session>>;
  listCalendars(): Promise<Result<Calendar[]>>;
  listEvents(query: EventQuery): Promise<Result<CalendarEvent[]>>;
  createEvent(draft: EventDraft, meta: WriteMeta): Promise<Result<CalendarEvent>>;
  updateEvent(id: EventId, patch: EventPatch, meta: RevisionedWriteMeta): Promise<Result<CalendarEvent>>;
  /** Soft delete: returns the tombstone. */
  deleteEvent(id: EventId, meta: RevisionedWriteMeta): Promise<Result<CalendarEvent>>;
  applyBatch(batch: WriteBatch, meta: WriteMeta): Promise<Result<BatchResult>>;
  /** Pull changes after `cursor` (null = from the beginning), including deletes. */
  pullChanges(cursor: ChangeCursor | null): Promise<Result<ChangeSet>>;
  subscribe(listener: (changes: ChangeSet) => void): Unsubscribe;
  getSyncState(): SyncState;
  onSyncState(listener: (state: SyncState) => void): Unsubscribe;
  resolveConflict(operationId: OperationId, resolution: ConflictResolution): Promise<Result<CalendarEvent>>;
}

/** v0.2 (ui-001): calendar fields either permitted partner may change. Colour stays a per-device preference (ISS-006). */
export interface CalendarPatch {
  name?: string;
}

/**
 * v0.2 repository. Observable rules every implementation follows (ui-003, sync-001):
 * 1. An online write returns the server's result. A `conflict` from an online single
 *    write is also recorded in `SyncState.conflicts`; batch conflicts are not (the caller re-plans).
 * 2. Offline single writes are validated and authorised locally, applied optimistically,
 *    queued durably and return the optimistic event. v0.3 (sync-004): `restoreEvent` too.
 *    `applyBatch`, `pullChanges`, `resolveConflict` and `updateCalendar` return `offline`.
 *    A queued restore whose event has moved past `expectedRevision` (edited, deleted again or
 *    restored elsewhere) becomes a conflict with `local: { kind: 'restore' }`; it never overwrites.
 *    Resolution 'local' restores at the current revision; 'remote' keeps the server's version.
 * 3. Replay keeps the original operation IDs and order; afterwards every difference is
 *    delivered through `subscribe`. An optimistic create the server rejects is retracted
 *    by delivering a tombstone and recorded in `SyncState.rejected`.
 * 4. `deleteEvent` on a tombstone is idempotent and returns the tombstone. `updateEvent` on a
 *    tombstone is a `conflict`; bring an event back explicitly with `restoreEvent`.
 * 5. Patches use `null` to clear clearable fields (`CLEARABLE_EVENT_FIELDS`).
 * 6. v0.3 (ADR-021): tombstones keep every field until purged after `Session.retention`; a purged
 *    event is never resurrected by sync, and restoring it returns `not_found` / 'restore_expired'.
 */
export interface RepositoryAdapterV2 extends RepositoryAdapter {
  restoreEvent(id: EventId, meta: RevisionedWriteMeta): Promise<Result<CalendarEvent>>;
  /** Owner only for work calendars; either partner for Family. */
  updateCalendar(id: CalendarId, patch: CalendarPatch, meta: RevisionedWriteMeta): Promise<Result<Calendar>>;
  dismissRejected(operationId: OperationId): Promise<void>;
  /** Sign-out: wipe the local cache and queue. */
  clear(): Promise<void>;
}

// ---------- v0.3 (sync-003): household backup

/** JSON backup of one household: everything its members can read, nothing secret (no e-mails, hashes, tokens, invites or logs). */
export interface HouseholdBackup {
  format: 'synclife.household-backup';
  version: 1;
  exportedAt: Instant;
  exportedBy: UserId;
  household: { id: HouseholdId; name: string; createdAt: Instant };
  members: { userId: UserId; displayName: string; initials: string }[];
  calendars: Calendar[];
  /** Including tombstones. */
  events: CalendarEvent[];
}

export interface RestoreSummary {
  /** Events written back (created, changed, revived or re-deleted) to match the backup. */
  restoredEvents: number;
  /** Events not in the backup that were soft-deleted (tombstones; recoverable with restoreEvent). */
  tombstonedEvents: number;
  unchangedEvents: number;
  renamedCalendars: number;
  /** Calendars in the backup the caller may not write (the partner's work calendar): left untouched. */
  skippedCalendars: CalendarId[];
}

/** Non-destructive and owner-scoped: server-managed fields never come from the file. */
export interface BackupAdapter {
  exportHousehold(): Promise<Result<HouseholdBackup>>;
  restoreHousehold(backup: HouseholdBackup): Promise<Result<RestoreSummary>>;
}
