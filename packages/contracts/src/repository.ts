// Repository adapter contract (implemented by packages/sync; a mock with the same
// observable behaviour is used by the UI). The server re-validates authorisation;
// clients never send roles.
import type { Calendar, CalendarEvent, EventDraft, EventPatch, Member } from './model';
import type { BatchId, CalendarId, EventId, HouseholdId, Instant, OperationId, Result, TimeWindow, UserId } from './primitives';

export interface Session {
  userId: UserId;
  householdId: HouseholdId;
  members: [Member, Member];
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
  | { op: 'delete'; id: EventId; expectedRevision: number };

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
  /** Created, updated or deleted (tombstoned) events since the previous cursor. */
  events: CalendarEvent[];
  calendars: Calendar[];
}

export type ConnectionStatus = 'online' | 'offline' | 'syncing';

export interface ConflictRecord {
  operationId: OperationId;
  eventId: EventId;
  /** What this device tried to write. */
  local: { kind: 'update'; patch: EventPatch } | { kind: 'delete' } | { kind: 'create'; draft: EventDraft };
  /** Authoritative server version at detection time. */
  remote: CalendarEvent;
  detectedAt: Instant;
}

export interface SyncState {
  status: ConnectionStatus;
  /** Queued operations not yet acknowledged by the server. */
  pendingOperations: number;
  /** Unresolved conflicts. Never resolved silently (no last-write-wins). */
  conflicts: ConflictRecord[];
  lastSyncedAt?: Instant;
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
