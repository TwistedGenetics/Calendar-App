// Client RepositoryAdapter: local persistent cache + durable operation queue over a
// SyncTransport. Design (see packages/sync/README.md and docs/sync/REPORT.md):
//
//  * Persisted truth = last server-confirmed events (the "server snapshot") + the
//    ordered queue of pending operations. The visible view is derived by folding
//    the queue over the snapshot, so a crash at any point loses nothing and never
//    double-applies (operation IDs make server writes idempotent).
//  * Writes are validated and permission-checked locally (presentation only; the
//    server re-checks), durably queued, applied optimistically, then flushed in
//    order. Online callers get the server's answer; offline callers get the
//    optimistic event and the operation replays on reconnect.
//  * Conflicts (revision mismatch) become ConflictRecords and are never resolved
//    silently. Other permanent failures become RejectedOperations.
//  * Ordering is the queue sequence and the server's change cursor; client and
//    server clocks are never used for ordering.
import { err, ok, parseCalendar, parseCalendarEvent, parseEventDraft } from '@synclife/contracts';
import type {
  BatchResult,
  Calendar,
  CalendarEvent,
  CalendarId,
  ChangeCursor,
  ChangeSet,
  ConflictRecord,
  ConflictResolution,
  ConnectionStatus,
  ContractError,
  EventDraft,
  EventId,
  EventPatch,
  EventQuery,
  HouseholdId,
  Instant,
  Member,
  OperationId,
  RepositoryAdapter,
  Result,
  RevisionedWriteMeta,
  Session,
  SyncState,
  Unsubscribe,
  UserId,
  WriteBatch,
  WriteMeta,
} from '@synclife/contracts';
import { eventSortKey, materializeCreate, materializeDelete, materializeUpdate, overlapsWindow, redactTombstone } from '../events';
import type { WriteContext } from '../events';
import { clone, isPlainObject, isUuid, randomUuid, stableStringify, systemClock } from '../util';
import {
  CLEARABLE_KEYS,
  checkPatchShape,
  decodePatch,
  invalid,
  isCursor,
  parseEventId,
  parseEventQuery,
  parseRevisionedMeta,
  parseWriteBatch,
  parseWriteMeta,
} from '../validation';
import type { WireBatch, WireBatchOperation, WirePatch } from '../validation';
import type { KeyValueStore } from './kv';
import type { SyncTransport } from './transport';

// ---- public types ----------------------------------------------------------------

export interface SyncClientOptions {
  transport: SyncTransport;
  store: KeyValueStore;
  /** Client clock. Used only for display metadata and optimistic placeholders, never for ordering. */
  clock?: () => Instant;
  /** Generates operation IDs for writes the client makes on its own (conflict resolutions). */
  newOperationId?: () => OperationId;
  /** Namespace for every key this client writes. Default `synclife.sync.v1:`. */
  keyPrefix?: string;
  /** Replay the queue and pull when the transport comes back online. Default true. */
  autoSyncOnReconnect?: boolean;
  /** Pull when the server signals new changes. Default true. */
  realtime?: boolean;
  /** Wipe the local cache when the server reports this user's membership was revoked. Default true. */
  clearOnRevocation?: boolean;
}

export type QueuedOperationKind = 'create' | 'update' | 'delete' | 'batch';

/** A queued write the server permanently refused during background replay (not a conflict). */
export interface RejectedOperation {
  operationId: OperationId;
  kind: QueuedOperationKind;
  eventIds: EventId[];
  error: Omit<ContractError, 'current'>;
  rejectedAt: Instant;
}

export interface SyncClient extends RepositoryAdapter {
  /** Loads the cache and, when online, syncs. Safe to call more than once. */
  start(): Promise<Result<SyncState>>;
  /** Replays queued writes in order, then pulls authoritative changes (including deletes). */
  sync(): Promise<Result<SyncState>>;
  /** Resolves when no background replay/pull is running (useful in tests and before sign-out). */
  whenIdle(): Promise<void>;
  getRejectedOperations(): RejectedOperation[];
  dismissRejected(operationId: OperationId): Promise<void>;
  /** Last transient or authentication error (for example an expired token). */
  getLastError(): ContractError | null;
  /** Best-effort server sign-out (revokes the token), then clear(). */
  signOut(): Promise<void>;
  /** Deletes every cached event, calendar, session detail and queued operation from memory and the store. */
  clear(): Promise<void>;
  /** Detaches transport listeners. */
  dispose(): void;
}

// ---- internal types ----------------------------------------------------------------

interface Meta {
  v: 1;
  userId: UserId | null;
  householdId: HouseholdId | null;
  cursor: ChangeCursor | null;
  lastSyncedAt?: Instant;
  /** Last local queue sequence number issued. */
  seq: number;
}

interface QueuedBase {
  seq: number;
  operationId: OperationId;
  /** Client clock, informational only. */
  enqueuedAt: Instant;
  attempts: number;
}

type QueuedOp = QueuedBase &
  (
    | { kind: 'create'; draft: EventDraft }
    | { kind: 'update'; id: EventId; patch: WirePatch; expectedRevision: number }
    | { kind: 'delete'; id: EventId; expectedRevision: number }
    | { kind: 'batch'; batch: WireBatch }
  );

type LocalIntent = { kind: 'update'; patch: WirePatch } | { kind: 'delete' } | { kind: 'create'; draft: EventDraft };

interface StoredConflict {
  operationId: OperationId;
  eventId: EventId;
  local: LocalIntent;
  remote: CalendarEvent;
  detectedAt: Instant;
}

const freshMeta = (): Meta => ({ v: 1, userId: null, householdId: null, cursor: null, seq: 0 });
const RECENT_LIMIT = 200;
const TIMING_KEYS = ['timing', 'start', 'end', 'startDate', 'endDate'];

const authReason = (e: ContractError): string | null =>
  e.code === 'unauthorized' ? (e.issues?.find((i) => i.path === 'auth')?.message ?? null) : null;
const isInvalidCursor = (e: ContractError): boolean => e.code === 'invalid' && !!e.issues?.some((i) => i.path === 'cursor');
const unreadable = (): Result<never> => err('unknown', 'The server sent data this app cannot read');
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function requestOf(op: QueuedOp): unknown {
  switch (op.kind) {
    case 'create':
      return { kind: 'create', draft: op.draft };
    case 'update':
      return { kind: 'update', id: op.id, patch: op.patch, expectedRevision: op.expectedRevision };
    case 'delete':
      return { kind: 'delete', id: op.id, expectedRevision: op.expectedRevision };
    case 'batch':
      return { kind: 'batch', batch: op.batch };
  }
}

function eventIdsOf(op: QueuedOp): EventId[] {
  switch (op.kind) {
    case 'create':
      return [op.draft.id];
    case 'update':
    case 'delete':
      return [op.id];
    case 'batch':
      return [...new Set(op.batch.operations.map((o) => (o.op === 'create' ? o.draft.id : o.id)))];
  }
}

function intentOf(op: Exclude<QueuedOp, { kind: 'batch' }>): LocalIntent {
  if (op.kind === 'create') return { kind: 'create', draft: op.draft };
  if (op.kind === 'update') return { kind: 'update', patch: op.patch };
  return { kind: 'delete' };
}

function mergePatch(base: WirePatch, next: WirePatch): WirePatch {
  const out: WirePatch = { ...base };
  if ('timing' in next) for (const k of TIMING_KEYS) delete out[k];
  return { ...out, ...next };
}

/** Folds a later queued operation on the same event into a conflict's local intent. */
function foldIntent(intent: LocalIntent, op: QueuedOp): LocalIntent {
  if (op.kind === 'delete') return { kind: 'delete' };
  if (op.kind !== 'update') return intent;
  if (intent.kind === 'update') return { kind: 'update', patch: mergePatch(intent.patch, op.patch) };
  if (intent.kind === 'delete') return { kind: 'update', patch: op.patch };
  const draft: Record<string, unknown> = { ...intent.draft };
  if ('timing' in op.patch) for (const k of TIMING_KEYS) delete draft[k];
  for (const [k, v] of Object.entries(op.patch)) {
    if (v === null) delete draft[k];
    else draft[k] = v;
  }
  const parsed = parseEventDraft(draft);
  return parsed.ok ? { kind: 'create', draft: parsed.value } : intent;
}

/** Turns a conflicting create's draft into a full-replacement patch against the remote event. */
function draftToPatch(draft: EventDraft, remote: CalendarEvent): WirePatch {
  const patch: WirePatch = {};
  for (const [k, v] of Object.entries(draft)) if (k !== 'id' && k !== 'calendarId') patch[k] = v;
  for (const k of CLEARABLE_KEYS) if (k in remote && !(k in draft)) patch[k] = null;
  return patch;
}

function parseSession(value: unknown): Session | null {
  if (!isPlainObject(value) || !isUuid(value.userId) || !isUuid(value.householdId)) return null;
  if (!Array.isArray(value.members) || value.members.length !== 2) return null;
  const members: Member[] = [];
  for (const m of value.members as unknown[]) {
    if (!isPlainObject(m) || !isUuid(m.userId) || m.householdId !== value.householdId) return null;
    if (typeof m.displayName !== 'string' || m.displayName.length < 1 || m.displayName.length > 100) return null;
    if (typeof m.initials !== 'string' || m.initials.length < 1 || m.initials.length > 4) return null;
    members.push({ userId: m.userId, householdId: value.householdId, displayName: m.displayName, initials: m.initials });
  }
  if (!members.some((m) => m.userId === value.userId)) return null;
  return { userId: value.userId, householdId: value.householdId, members: [members[0]!, members[1]!] };
}

function parseQueuedOp(value: unknown): QueuedOp | null {
  if (!isPlainObject(value) || !isUuid(value.operationId)) return null;
  if (typeof value.seq !== 'number' || typeof value.enqueuedAt !== 'string' || typeof value.attempts !== 'number') return null;
  const base: QueuedBase = { seq: value.seq, operationId: value.operationId, enqueuedAt: value.enqueuedAt, attempts: value.attempts };
  const rev = value.expectedRevision;
  const revOk = typeof rev === 'number' && Number.isInteger(rev) && rev >= 1;
  switch (value.kind) {
    case 'create': {
      const d = parseEventDraft(value.draft);
      return d.ok ? { ...base, kind: 'create', draft: d.value } : null;
    }
    case 'update': {
      const p = checkPatchShape(value.patch);
      return p.ok && isUuid(value.id) && revOk ? { ...base, kind: 'update', id: value.id, patch: p.value, expectedRevision: rev as number } : null;
    }
    case 'delete':
      return isUuid(value.id) && revOk ? { ...base, kind: 'delete', id: value.id, expectedRevision: rev as number } : null;
    case 'batch': {
      const b = parseWriteBatch(value.batch);
      return b.ok ? { ...base, kind: 'batch', batch: b.value } : null;
    }
    default:
      return null;
  }
}

function parseIntent(value: unknown): LocalIntent | null {
  if (!isPlainObject(value)) return null;
  if (value.kind === 'delete') return { kind: 'delete' };
  if (value.kind === 'update') {
    const p = checkPatchShape(value.patch);
    return p.ok ? { kind: 'update', patch: p.value } : null;
  }
  if (value.kind === 'create') {
    const d = parseEventDraft(value.draft);
    return d.ok ? { kind: 'create', draft: d.value } : null;
  }
  return null;
}

// ---- implementation ------------------------------------------------------------------

class SyncClientImpl implements SyncClient {
  private readonly transport: SyncTransport;
  private readonly store: KeyValueStore;
  private readonly clock: () => Instant;
  private readonly newOperationId: () => OperationId;
  private readonly prefix: string;
  private readonly autoSync: boolean;
  private readonly realtime: boolean;
  private readonly clearOnRevocation: boolean;

  private loaded: Promise<void> | null = null;
  /** Incremented by clear(): any in-flight work from an older epoch is discarded. */
  private epoch = 0;
  /** Serialised store writes (keeps persistence ordered). */
  private io: Promise<void> = Promise.resolve();

  private meta: Meta = freshMeta();
  private session: Session | null = null;
  private calendars = new Map<CalendarId, Calendar>();
  /** Last server-confirmed version of each event (tombstones redacted). */
  private server = new Map<EventId, CalendarEvent>();
  /** Optimistic versions derived from the queue. */
  private overlay = new Map<EventId, CalendarEvent>();
  private queue: QueuedOp[] = [];
  private conflicts: StoredConflict[] = [];
  private rejected: RejectedOperation[] = [];

  private busy = 0;
  /** True once this client instance has confirmed the cached identity with the server. */
  private sessionVerified = false;
  private connectionLost = false;
  private lastError: ContractError | null = null;
  private flushing: Promise<void> | null = null;
  private flushAgain = false;
  private syncing: Promise<Result<SyncState>> | null = null;
  private syncAgain = false;
  private readonly background = new Set<Promise<unknown>>();
  private readonly awaiting = new Set<OperationId>();
  private readonly outcomes = new Map<OperationId, Result<unknown>>();
  private readonly recent = new Map<OperationId, { fingerprint: string; result: Result<unknown> }>();
  private readonly changeListeners = new Set<(changes: ChangeSet) => void>();
  private readonly stateListeners = new Set<(state: SyncState) => void>();
  private lastStateJson = '';
  private readonly unsubs: Unsubscribe[] = [];
  private disposed = false;

  constructor(options: SyncClientOptions) {
    this.transport = options.transport;
    this.store = options.store;
    this.clock = options.clock ?? systemClock;
    this.newOperationId = options.newOperationId ?? randomUuid;
    this.prefix = options.keyPrefix ?? 'synclife.sync.v1:';
    this.autoSync = options.autoSyncOnReconnect ?? true;
    this.realtime = options.realtime ?? true;
    this.clearOnRevocation = options.clearOnRevocation ?? true;
    this.unsubs.push(
      this.transport.onConnectivityChange((online) => {
        if (online) {
          this.connectionLost = false;
          if (this.autoSync) this.track(this.sync());
        }
        this.emitState();
      }),
      this.transport.onServerChange(() => {
        if (this.realtime && this.session && !this.disposed) this.track(this.sync());
      }),
    );
  }

  // ---- lifecycle -------------------------------------------------------------------

  async start(): Promise<Result<SyncState>> {
    await this.ensureLoaded();
    if (!this.transport.isOnline()) return ok(this.getSyncState());
    return this.sync();
  }

  sync(): Promise<Result<SyncState>> {
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    // Single-flight: `await null` guarantees `this.syncing` is assigned before the body runs.
    const run: Promise<Result<SyncState>> = (async () => {
      await null;
      let result: Result<SyncState> = err('unknown', 'Sync did not run');
      try {
        do {
          this.syncAgain = false;
          result = await this.syncOnce();
        } while (this.syncAgain && result.ok);
      } finally {
        this.syncing = null;
        this.emitState();
      }
      // Report the state after this sync finished (not the in-progress `syncing` state).
      return result.ok ? ok(this.getSyncState()) : result;
    })();
    this.syncing = run;
    return run;
  }

  async whenIdle(): Promise<void> {
    for (;;) {
      await tick();
      const pending = [...this.background, this.flushing, this.syncing].filter((p): p is Promise<unknown> => p !== null);
      if (pending.length === 0) break;
      await Promise.allSettled(pending);
    }
    await this.io.catch(() => undefined);
  }

  async signOut(): Promise<void> {
    if (this.transport.isOnline()) await this.transport.call('signOut').catch(() => undefined);
    await this.clear();
  }

  async clear(): Promise<void> {
    this.epoch += 1;
    this.resetMemory();
    this.loaded = Promise.resolve();
    const run = this.io.then(async () => {
      for (const key of await this.store.keys(this.prefix)) await this.store.delete(key);
    });
    this.io = run.catch(() => undefined);
    await run;
    this.emitState();
  }

  dispose(): void {
    this.disposed = true;
    for (const u of this.unsubs.splice(0)) u();
  }

  // ---- RepositoryAdapter: reads ---------------------------------------------------------

  async getSession(): Promise<Result<Session>> {
    await this.ensureLoaded();
    if (this.transport.isOnline()) {
      const r = await this.refreshSession();
      if (r.ok || r.error.code !== 'offline') return r;
    }
    return this.session ? ok(clone(this.session)) : err('offline', 'You are offline and this device has no saved session');
  }

  async listCalendars(): Promise<Result<Calendar[]>> {
    const ready = await this.ready();
    if (!ready.ok) return ready;
    return ok([...this.calendars.values()].map((c) => clone(c)));
  }

  async listEvents(query: EventQuery): Promise<Result<CalendarEvent[]>> {
    const q = parseEventQuery(query);
    if (!q.ok) return q;
    const ready = await this.ready();
    if (!ready.ok) return ready;
    if (q.value.calendarIds) {
      for (const id of q.value.calendarIds) {
        if (!this.calendars.has(id)) return err('unauthorized', 'You do not have permission to read this calendar');
      }
    }
    const allowed = new Set(q.value.calendarIds ?? this.calendars.keys());
    const ids = new Set([...this.server.keys(), ...this.overlay.keys()]);
    const out: CalendarEvent[] = [];
    for (const id of ids) {
      const e = this.view(id);
      if (!e || !allowed.has(e.calendarId)) continue;
      if (e.deletedAt && !q.value.includeDeleted) continue;
      if (overlapsWindow(e, q.value.window)) out.push(clone(e));
    }
    out.sort((a, b) => Date.parse(eventSortKey(a)) - Date.parse(eventSortKey(b)) || a.id.localeCompare(b.id));
    return ok(out);
  }

  async pullChanges(cursor: ChangeCursor | null): Promise<Result<ChangeSet>> {
    await this.ensureLoaded();
    if (!isCursor(cursor)) return invalid('Cursor must be a string or null', [{ path: 'cursor', message: 'invalid_cursor' }]);
    if (!this.transport.isOnline()) return this.offline();
    if (!this.sessionVerified) {
      const s = await this.refreshSession();
      if (!s.ok) return s;
    }
    const epoch = this.epoch;
    const res = await this.call(() => this.transport.call('pullChanges', cursor));
    if (epoch !== this.epoch) return err('unknown', 'Sync was reset');
    if (!res.ok) {
      if (isInvalidCursor(res.error) && cursor !== null && cursor === this.meta.cursor) {
        this.meta.cursor = null;
        void this.write('meta', this.meta);
      }
      return this.handleFailure(res.error);
    }
    const set = this.validateChangeSet(res.value);
    if (!set.ok) return set;
    const changed: EventId[] = [];
    for (const c of set.value.calendars) this.calendars.set(c.id, c);
    if (set.value.calendars.length > 0) void this.write('calendars', [...this.calendars.values()]);
    for (const e of set.value.events) if (this.applyServerEvent(e)) changed.push(e.id);
    if (cursor === null || cursor === this.meta.cursor) this.meta.cursor = set.value.cursor;
    this.meta.lastSyncedAt = this.clock();
    void this.write('meta', this.meta);
    this.rebuildOverlay();
    this.emitChanges(changed, set.value.calendars.length > 0);
    this.emitState();
    return ok(clone(set.value));
  }

  subscribe(listener: (changes: ChangeSet) => void): Unsubscribe {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  getSyncState(): SyncState {
    const state: SyncState = {
      status: this.status(),
      pendingOperations: this.queue.length,
      conflicts: this.conflicts.map((c) => this.toRecord(c)),
    };
    if (this.meta.lastSyncedAt) state.lastSyncedAt = this.meta.lastSyncedAt;
    return state;
  }

  onSyncState(listener: (state: SyncState) => void): Unsubscribe {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  getRejectedOperations(): RejectedOperation[] {
    return clone(this.rejected);
  }

  async dismissRejected(operationId: OperationId): Promise<void> {
    await this.ensureLoaded();
    this.rejected = this.rejected.filter((r) => r.operationId !== operationId);
    await this.write('rejected', this.rejected);
  }

  getLastError(): ContractError | null {
    return this.lastError ? clone(this.lastError) : null;
  }

  // ---- RepositoryAdapter: writes ---------------------------------------------------------

  async createEvent(draft: EventDraft, meta: WriteMeta): Promise<Result<CalendarEvent>> {
    const m = parseWriteMeta(meta);
    if (!m.ok) return m;
    const d = parseEventDraft(draft);
    if (!d.ok) return d;
    const ready = await this.ready();
    if (!ready.ok) return ready;
    const dup = this.duplicate(m.value.operationId, { kind: 'create', draft: d.value });
    if (dup) return (await dup) as Result<CalendarEvent>;
    const perm = this.checkWrite(d.value.calendarId);
    if (!perm.ok) return perm;
    const existing = this.view(d.value.id);
    if (existing) return err('conflict', 'An event with this ID already exists', { current: clone(existing) });
    const local = materializeCreate(d.value, this.ctx());
    if (!local.ok) return local;
    return this.submit({ ...this.base(m.value.operationId), kind: 'create', draft: d.value }) as Promise<Result<CalendarEvent>>;
  }

  async updateEvent(id: EventId, patch: EventPatch, meta: RevisionedWriteMeta): Promise<Result<CalendarEvent>> {
    const i = parseEventId(id);
    if (!i.ok) return i;
    const m = parseRevisionedMeta(meta);
    if (!m.ok) return m;
    const p = checkPatchShape(patch);
    if (!p.ok) return p;
    const ready = await this.ready();
    if (!ready.ok) return ready;
    const request = { kind: 'update', id: i.value, patch: p.value, expectedRevision: m.value.expectedRevision };
    const dup = this.duplicate(m.value.operationId, request);
    if (dup) return (await dup) as Result<CalendarEvent>;
    const current = this.view(i.value);
    if (!current) return err('not_found', 'Event not found');
    const perm = this.checkWrite(current.calendarId);
    if (!perm.ok) return perm;
    if (current.revision !== m.value.expectedRevision) return err('conflict', 'This event has changed since you opened it', { current: clone(current) });
    const local = materializeUpdate(current, p.value, this.ctx());
    if (!local.ok) return local;
    return this.submit({ ...this.base(m.value.operationId), kind: 'update', id: i.value, patch: p.value, expectedRevision: m.value.expectedRevision }) as Promise<
      Result<CalendarEvent>
    >;
  }

  async deleteEvent(id: EventId, meta: RevisionedWriteMeta): Promise<Result<CalendarEvent>> {
    const i = parseEventId(id);
    if (!i.ok) return i;
    const m = parseRevisionedMeta(meta);
    if (!m.ok) return m;
    const ready = await this.ready();
    if (!ready.ok) return ready;
    const dup = this.duplicate(m.value.operationId, { kind: 'delete', id: i.value, expectedRevision: m.value.expectedRevision });
    if (dup) return (await dup) as Result<CalendarEvent>;
    const current = this.view(i.value);
    if (!current) return err('not_found', 'Event not found');
    const perm = this.checkWrite(current.calendarId);
    if (!perm.ok) return perm;
    if (current.deletedAt) return ok(clone(current));
    if (current.revision !== m.value.expectedRevision) return err('conflict', 'This event has changed since you opened it', { current: clone(current) });
    return this.submit({ ...this.base(m.value.operationId), kind: 'delete', id: i.value, expectedRevision: m.value.expectedRevision }) as Promise<
      Result<CalendarEvent>
    >;
  }

  async applyBatch(batch: WriteBatch, meta: WriteMeta): Promise<Result<BatchResult>> {
    const m = parseWriteMeta(meta);
    if (!m.ok) return m;
    const b = parseWriteBatch(batch);
    if (!b.ok) return b;
    const ready = await this.ready();
    if (!ready.ok) return ready;
    const dup = this.duplicate(m.value.operationId, { kind: 'batch', batch: b.value });
    if (dup) return (await dup) as Result<BatchResult>;
    // Local dry run against the visible state: permissions, revisions and validity, all or nothing.
    const staged = new Map<EventId, CalendarEvent>();
    const get = (eid: EventId) => staged.get(eid) ?? this.view(eid);
    for (let idx = 0; idx < b.value.operations.length; idx++) {
      const op = b.value.operations[idx]!;
      const r = this.simulate(op, get, true);
      if (!r.ok) {
        const e = r.error;
        return { ok: false, error: { ...e, message: `Batch operation ${idx + 1} failed: ${e.message}`, issues: [{ path: `operations.${idx}`, message: e.message }, ...(e.issues ?? [])] } };
      }
      staged.set(r.value.id, r.value);
    }
    return this.submit({ ...this.base(m.value.operationId), kind: 'batch', batch: b.value }) as Promise<Result<BatchResult>>;
  }

  async resolveConflict(operationId: OperationId, resolution: ConflictResolution): Promise<Result<CalendarEvent>> {
    await this.ensureLoaded();
    const conflict = this.conflicts.find((c) => c.operationId === operationId);
    if (!conflict) return err('not_found', 'No unresolved conflict with this operation ID');
    if (!isPlainObject(resolution)) return invalid('Resolution must be an object');
    const remote = conflict.remote;
    const removeRecord = async () => {
      this.conflicts = this.conflicts.filter((c) => c !== conflict);
      await this.write('conflicts', this.conflicts);
    };

    if ('choose' in resolution && resolution.choose === 'remote' && Object.keys(resolution).length === 1) {
      await removeRecord();
      this.emitChanges([conflict.eventId]);
      this.emitState();
      const visible = this.view(conflict.eventId);
      return ok(clone(visible ?? remote));
    }

    let op: QueuedOp;
    const base = this.base(this.newOperationId());
    if ('merged' in resolution && Object.keys(resolution).length === 1) {
      const p = checkPatchShape(resolution.merged);
      if (!p.ok) return p;
      op = { ...base, kind: 'update', id: conflict.eventId, patch: p.value, expectedRevision: remote.revision };
    } else if ('choose' in resolution && resolution.choose === 'local' && Object.keys(resolution).length === 1) {
      const local = conflict.local;
      if (local.kind === 'delete') {
        if (remote.deletedAt) {
          // Both sides want it deleted: nothing to write.
          await removeRecord();
          this.emitState();
          return ok(clone(remote));
        }
        op = { ...base, kind: 'delete', id: conflict.eventId, expectedRevision: remote.revision };
      } else if (local.kind === 'update') {
        op = { ...base, kind: 'update', id: conflict.eventId, patch: local.patch, expectedRevision: remote.revision };
      } else {
        if (local.draft.calendarId !== remote.calendarId) return invalid('The conflicting event is in a different calendar; choose remote or merge');
        op = { ...base, kind: 'update', id: conflict.eventId, patch: draftToPatch(local.draft, remote), expectedRevision: remote.revision };
      }
    } else {
      return invalid('Resolution must be { choose: "local" }, { choose: "remote" } or { merged: patch }');
    }

    const ready = await this.ready();
    if (!ready.ok) return ready;
    const perm = this.checkWrite(remote.calendarId);
    if (!perm.ok) return perm;
    if (op.kind === 'update') {
      const check = materializeUpdate(remote, op.patch, this.ctx());
      if (!check.ok) return check;
    }
    await removeRecord();
    return this.submit(op) as Promise<Result<CalendarEvent>>;
  }

  // ---- queue ------------------------------------------------------------------------------

  private base(operationId: OperationId): QueuedBase {
    return { seq: this.meta.seq + 1, operationId, enqueuedAt: this.clock(), attempts: 0 };
  }

  private async submit(op: QueuedOp): Promise<Result<unknown>> {
    op.seq = this.meta.seq + 1; // assigned at enqueue time so the order is exactly the call order
    this.meta.seq = op.seq;
    this.queue.push(op);
    this.rebuildOverlay();
    try {
      await Promise.all([this.write('queue', this.queue), this.write('meta', this.meta)]);
    } catch {
      this.queue = this.queue.filter((q) => q !== op);
      this.rebuildOverlay();
      return err('unknown', 'Could not save the change on this device');
    }
    this.emitChanges(eventIdsOf(op));
    this.emitState();
    this.awaiting.add(op.operationId);
    try {
      await this.flush();
    } finally {
      this.awaiting.delete(op.operationId);
    }
    const outcome = this.outcomes.get(op.operationId);
    this.outcomes.delete(op.operationId);
    return outcome ?? this.optimisticResult(op);
  }

  private optimisticResult(op: QueuedOp): Result<unknown> {
    const ids = op.kind === 'batch' ? op.batch.operations.map((o) => (o.op === 'create' ? o.draft.id : o.id)) : eventIdsOf(op);
    const events = ids.map((id) => this.view(id));
    if (events.some((e) => !e)) return err('unknown', 'The change was discarded');
    const list = events.map((e) => clone(e!));
    return op.kind === 'batch' ? ok({ batchId: op.batch.batchId, events: list }) : ok(list[0]);
  }

  /**
   * Local idempotency for repeated calls with the same operation ID (double clicks,
   * UI retries): the same request gets the original outcome; a different request is
   * refused. Synchronous unless it has to wait for the in-flight original, so the
   * check and the enqueue that follows cannot interleave with another call.
   */
  private duplicate(operationId: OperationId, request: unknown): Result<unknown> | Promise<Result<unknown>> | null {
    const fingerprint = stableStringify(request);
    const reused = () => invalid('This operation ID was already used for a different request', [{ path: 'operationId', message: 'Reused' }]);
    const conflict = this.conflicts.find((c) => c.operationId === operationId);
    if (conflict) return err('conflict', 'This change is waiting for you to resolve a conflict', { current: clone(conflict.remote) });
    const recent = this.recent.get(operationId);
    if (recent) return recent.fingerprint === fingerprint ? clone(recent.result) : reused();
    const queued = this.queue.find((q) => q.operationId === operationId);
    if (!queued) return null;
    if (stableStringify(requestOf(queued)) !== fingerprint) return reused();
    // The original is still queued or in flight: wait for it and share its outcome.
    return this.flush().then(() => {
      const settled = this.recent.get(operationId);
      if (settled) return clone(settled.result);
      const still = this.queue.find((q) => q.operationId === operationId);
      return still ? this.optimisticResult(still) : err('unknown', 'The original change was discarded');
    });
  }

  private flush(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushing;
    }
    const run: Promise<void> = (async () => {
      await null;
      try {
        do {
          this.flushAgain = false;
          await this.flushLoop();
        } while (this.flushAgain && this.transport.isOnline() && !this.connectionLost);
      } finally {
        this.flushing = null;
        this.emitState();
      }
    })();
    this.flushing = run;
    return run;
  }

  /** Sends queued operations strictly in order. Stops (keeping the operation) on offline, server or auth errors. */
  private async flushLoop(): Promise<void> {
    if (this.queue.length > 0 && !this.sessionVerified && this.transport.isOnline()) {
      // Never send queued operations before confirming they belong to the signed-in identity.
      const s = await this.refreshSession();
      if (!s.ok) return;
    }
    const epoch = this.epoch;
    while (this.sessionVerified && this.queue.length > 0 && epoch === this.epoch && !this.disposed) {
      if (!this.transport.isOnline()) {
        this.emitState();
        return;
      }
      const op = this.queue[0]!;
      const res = await this.call(() => this.send(op));
      if (epoch !== this.epoch) return;
      if (this.queue[0] !== op) continue;
      if (res.ok) {
        if (this.acknowledge(op, res.value)) continue;
        this.lastError = { code: 'unknown', message: 'The server sent data this app cannot read' };
        return;
      }
      const e = res.error;
      if (e.code === 'offline' || e.code === 'unknown' || authReason(e)) {
        op.attempts += 1;
        void this.write('queue', this.queue);
        await this.handleFailure(e);
        return;
      }
      if (e.code === 'conflict') this.recordConflict(op, e);
      else this.rejectOp(op, e);
    }
  }

  private send(op: QueuedOp): Promise<Result<unknown>> {
    const meta = { operationId: op.operationId };
    switch (op.kind) {
      case 'create':
        return this.transport.call('createEvent', op.draft, meta);
      case 'update':
        return this.transport.call('updateEvent', op.id, op.patch, { ...meta, expectedRevision: op.expectedRevision });
      case 'delete':
        return this.transport.call('deleteEvent', op.id, { ...meta, expectedRevision: op.expectedRevision });
      case 'batch':
        return this.transport.call('applyBatch', op.batch, meta);
    }
  }

  private acknowledge(op: QueuedOp, value: unknown): boolean {
    let result: CalendarEvent | BatchResult;
    let events: CalendarEvent[];
    if (op.kind === 'batch') {
      if (!isPlainObject(value) || value.batchId !== op.batch.batchId || !Array.isArray(value.events)) return false;
      events = [];
      for (const raw of value.events as unknown[]) {
        const e = this.validateEvent(raw);
        if (!e) return false;
        events.push(e);
      }
      result = { batchId: op.batch.batchId, events };
    } else {
      const e = this.validateEvent(value);
      if (!e || e.id !== eventIdsOf(op)[0]) return false;
      events = [e];
      result = e;
    }
    for (const e of events) this.applyServerEvent(e);
    this.queue.shift();
    void this.write('queue', this.queue);
    this.rebuildOverlay();
    const outcome: Result<unknown> = ok(result);
    this.remember(op, outcome);
    if (this.awaiting.has(op.operationId)) this.outcomes.set(op.operationId, outcome);
    this.emitChanges(events.map((e) => e.id));
    this.emitState();
    return true;
  }

  private recordConflict(op: QueuedOp, e: ContractError): void {
    if (op.kind === 'batch') {
      this.rejectOp(op, e);
      return;
    }
    const eventId = eventIdsOf(op)[0]!;
    const current = this.validateEvent(e.current);
    if (!current || current.id !== eventId) {
      this.rejectOp(op, e);
      return;
    }
    this.applyServerEvent(current);
    let local = intentOf(op);
    const followers = this.queue.slice(1).filter((q) => q.kind !== 'batch' && eventIdsOf(q)[0] === eventId);
    for (const f of followers) local = foldIntent(local, f);
    this.queue = this.queue.filter((q) => q !== op && !followers.includes(q));
    this.conflicts.push({ operationId: op.operationId, eventId, local, remote: current, detectedAt: this.clock() });
    void this.write('queue', this.queue);
    void this.write('conflicts', this.conflicts);
    this.rebuildOverlay();
    const outcome: Result<unknown> = err('conflict', e.message, { current: clone(current) });
    for (const o of [op, ...followers]) {
      this.remember(o, outcome);
      if (this.awaiting.has(o.operationId)) this.outcomes.set(o.operationId, outcome);
    }
    this.emitChanges([eventId]);
    this.emitState();
  }

  private rejectOp(op: QueuedOp, e: ContractError): void {
    this.queue = this.queue.filter((q) => q !== op);
    void this.write('queue', this.queue);
    this.rebuildOverlay();
    this.remember(op, { ok: false, error: e });
    if (this.awaiting.has(op.operationId)) {
      this.outcomes.set(op.operationId, { ok: false, error: e });
    } else {
      const error: Omit<ContractError, 'current'> = { code: e.code, message: e.message };
      if (e.issues) error.issues = e.issues;
      this.rejected.push({ operationId: op.operationId, kind: op.kind, eventIds: eventIdsOf(op), error, rejectedAt: this.clock() });
      void this.write('rejected', this.rejected);
    }
    this.emitChanges(eventIdsOf(op));
    this.emitState();
  }

  private remember(op: QueuedOp, result: Result<unknown>): void {
    this.recent.set(op.operationId, { fingerprint: stableStringify(requestOf(op)), result: clone(result) });
    if (this.recent.size > RECENT_LIMIT) this.recent.delete(this.recent.keys().next().value as OperationId);
  }

  // ---- state ------------------------------------------------------------------------------

  private view(id: EventId): CalendarEvent | undefined {
    return this.overlay.get(id) ?? this.server.get(id);
  }

  private ctx(now: Instant = this.clock()): WriteContext {
    return { householdId: this.session?.householdId ?? this.meta.householdId ?? '', userId: this.session?.userId ?? this.meta.userId ?? '', now };
  }

  /** Mirrors the server rules for a responsive UI. Not a security boundary: the server re-checks. */
  private checkWrite(calendarId: CalendarId): Result<null> {
    const cal = this.calendars.get(calendarId);
    if (!cal) return err('unauthorized', 'You do not have permission to change this calendar');
    if (cal.kind === 'work' && cal.ownerId !== this.session?.userId) return err('unauthorized', 'Only the owner can change this work calendar');
    return ok(null);
  }

  private simulate(op: WireBatchOperation, get: (id: EventId) => CalendarEvent | undefined, strict: boolean, now?: Instant): Result<CalendarEvent> {
    const ctx = this.ctx(now);
    if (op.op === 'create') {
      if (strict) {
        const perm = this.checkWrite(op.draft.calendarId);
        if (!perm.ok) return perm;
      }
      const existing = get(op.draft.id);
      if (existing) return err('conflict', 'An event with this ID already exists', { current: clone(existing) });
      return materializeCreate(op.draft, ctx);
    }
    const current = get(op.id);
    if (!current) return err('not_found', 'Event not found');
    if (strict) {
      const perm = this.checkWrite(current.calendarId);
      if (!perm.ok) return perm;
    }
    if (op.op === 'delete' && current.deletedAt) return ok(current);
    if (strict && current.revision !== op.expectedRevision) return err('conflict', 'This event has changed since you opened it', { current: clone(current) });
    return op.op === 'update' ? materializeUpdate(current, op.patch, ctx) : ok(materializeDelete(current, ctx));
  }

  /** Visible state = server snapshot with the pending queue folded on top (optimistic, lenient on revisions). */
  private rebuildOverlay(): void {
    const overlay = new Map<EventId, CalendarEvent>();
    if (this.session || this.meta.userId) {
      const get = (id: EventId) => overlay.get(id) ?? this.server.get(id);
      for (const op of this.queue) {
        const ops: WireBatchOperation[] =
          op.kind === 'batch'
            ? op.batch.operations
            : op.kind === 'create'
              ? [{ op: 'create', draft: op.draft }]
              : op.kind === 'update'
                ? [{ op: 'update', id: op.id, patch: op.patch, expectedRevision: op.expectedRevision }]
                : [{ op: 'delete', id: op.id, expectedRevision: op.expectedRevision }];
        const staged = new Map<EventId, CalendarEvent>();
        const stagedGet = (id: EventId) => staged.get(id) ?? get(id);
        let applied = true;
        for (const o of ops) {
          const r = this.simulate(o, stagedGet, false, op.enqueuedAt);
          if (!r.ok) {
            applied = false;
            break;
          }
          staged.set(r.value.id, r.value);
        }
        if (applied) for (const [id, e] of staged) overlay.set(id, e);
      }
    }
    this.overlay = overlay;
  }

  /** Applies an authoritative event if it is at least as new as what we hold. Returns true if stored. */
  private applyServerEvent(event: CalendarEvent): boolean {
    const existing = this.server.get(event.id);
    if (existing && existing.revision > event.revision) return false;
    const stored = redactTombstone(event);
    this.server.set(event.id, stored);
    void this.write(`event:${event.id}`, stored);
    return true;
  }

  private validateEvent(value: unknown): CalendarEvent | null {
    const r = parseCalendarEvent(value);
    if (!r.ok) return null;
    const householdId = this.session?.householdId ?? this.meta.householdId;
    return r.value.householdId === householdId ? r.value : null;
  }

  private validateChangeSet(value: unknown): Result<ChangeSet> {
    if (!isPlainObject(value) || typeof value.cursor !== 'string' || !Array.isArray(value.events) || !Array.isArray(value.calendars)) return unreadable();
    const events: CalendarEvent[] = [];
    for (const raw of value.events as unknown[]) {
      const e = this.validateEvent(raw);
      if (!e) return unreadable();
      events.push(e);
    }
    const calendars: Calendar[] = [];
    for (const raw of value.calendars as unknown[]) {
      const c = parseCalendar(raw);
      if (!c.ok || c.value.householdId !== this.session?.householdId) return unreadable();
      calendars.push(c.value);
    }
    return ok({ cursor: value.cursor, events, calendars });
  }

  private toRecord(c: StoredConflict): ConflictRecord {
    const local: ConflictRecord['local'] =
      c.local.kind === 'update' ? { kind: 'update', patch: decodePatch(c.local.patch) } : c.local.kind === 'create' ? { kind: 'create', draft: clone(c.local.draft) } : { kind: 'delete' };
    return { operationId: c.operationId, eventId: c.eventId, local, remote: clone(c.remote), detectedAt: c.detectedAt };
  }

  private status(): ConnectionStatus {
    if (!this.transport.isOnline() || this.connectionLost) return 'offline';
    return this.busy > 0 || this.flushing !== null || this.syncing !== null ? 'syncing' : 'online';
  }

  private emitState(): void {
    const state = this.getSyncState();
    const json = JSON.stringify(state);
    if (json === this.lastStateJson) return;
    this.lastStateJson = json;
    for (const l of [...this.stateListeners]) {
      try {
        l(clone(state));
      } catch {
        // A failing listener must not break sync.
      }
    }
  }

  private emitChanges(ids: EventId[], calendarsChanged = false): void {
    if (this.changeListeners.size === 0 || (ids.length === 0 && !calendarsChanged)) return;
    const events = [...new Set(ids)].map((id) => this.view(id)).filter((e): e is CalendarEvent => !!e);
    const set: ChangeSet = { cursor: this.meta.cursor ?? '', events, calendars: calendarsChanged ? [...this.calendars.values()] : [] };
    for (const l of [...this.changeListeners]) {
      try {
        l(clone(set));
      } catch {
        // A failing listener must not break sync.
      }
    }
  }

  private track(p: Promise<unknown>): void {
    const tracked = p.catch(() => undefined).finally(() => this.background.delete(tracked));
    this.background.add(tracked);
  }

  /** Wraps a transport call so status shows `syncing` while it is in flight. */
  private async call<T>(fn: () => Promise<Result<T>>): Promise<Result<T>> {
    this.busy += 1;
    this.emitState();
    try {
      const r = await fn();
      if (r.ok) {
        this.connectionLost = false;
        this.lastError = null;
      }
      return r;
    } finally {
      this.busy -= 1;
      this.emitState();
    }
  }

  private offline(): Result<never> {
    this.emitState();
    return err('offline', 'You are offline');
  }

  private async handleFailure(e: ContractError): Promise<Result<never>> {
    if (e.code === 'offline') this.connectionLost = true;
    else this.lastError = e;
    if (authReason(e) === 'membership_revoked' && this.clearOnRevocation) await this.clear();
    this.emitState();
    return { ok: false, error: e };
  }

  // ---- session and bootstrap ----------------------------------------------------------------

  private async ready(): Promise<Result<null>> {
    await this.ensureLoaded();
    if (this.session && this.meta.cursor !== null && (this.sessionVerified || !this.transport.isOnline())) return ok(null);
    if (this.transport.isOnline()) {
      const r = await this.sync();
      if (!r.ok && !this.session) return r;
    }
    return this.session ? ok(null) : err('offline', 'You are offline and this device has no saved data');
  }

  private async syncOnce(): Promise<Result<SyncState>> {
    await this.ensureLoaded();
    if (!this.transport.isOnline()) return this.offline();
    const s = await this.refreshSession();
    if (!s.ok) return s;
    await this.flush();
    let p = await this.pullChanges(this.meta.cursor);
    if (!p.ok && isInvalidCursor(p.error)) p = await this.pullChanges(null);
    if (!p.ok) return p;
    await this.io; // the cache is durable before sync() reports success
    return ok(this.getSyncState());
  }

  private async refreshSession(): Promise<Result<Session>> {
    if (!this.transport.isOnline()) return this.offline();
    const epoch = this.epoch;
    const res = await this.call(() => this.transport.call('getSession'));
    if (epoch !== this.epoch) return err('unknown', 'Sync was reset');
    if (!res.ok) return this.handleFailure(res.error);
    const s = parseSession(res.value);
    if (!s) return unreadable();
    if ((this.meta.userId && this.meta.userId !== s.userId) || (this.meta.householdId && this.meta.householdId !== s.householdId)) {
      // Different account or household on this device: never mix caches or replay another identity's queue.
      await this.clear();
    }
    this.session = s;
    this.sessionVerified = true;
    this.meta.userId = s.userId;
    this.meta.householdId = s.householdId;
    void this.write('session', s);
    void this.write('meta', this.meta);
    this.rebuildOverlay();
    this.emitState();
    return ok(clone(s));
  }

  // ---- persistence --------------------------------------------------------------------------

  private ensureLoaded(): Promise<void> {
    this.loaded ??= this.load();
    return this.loaded;
  }

  private async readJson(key: string): Promise<unknown> {
    const raw = await this.store.get(this.prefix + key);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }

  /** Loads and re-validates the persisted cache (it is a trust boundary too). */
  private async load(): Promise<void> {
    const epoch = this.epoch;
    const rawMeta = await this.readJson('meta');
    if (rawMeta === undefined) return;
    if (
      !isPlainObject(rawMeta) ||
      rawMeta.v !== 1 ||
      !(rawMeta.userId === null || isUuid(rawMeta.userId)) ||
      !(rawMeta.householdId === null || isUuid(rawMeta.householdId)) ||
      !isCursor(rawMeta.cursor) ||
      typeof rawMeta.seq !== 'number'
    ) {
      // Unreadable metadata: start from scratch rather than guess.
      for (const key of await this.store.keys(this.prefix)) await this.store.delete(key);
      return;
    }
    const meta: Meta = { v: 1, userId: rawMeta.userId, householdId: rawMeta.householdId, cursor: rawMeta.cursor, seq: rawMeta.seq };
    if (typeof rawMeta.lastSyncedAt === 'string') meta.lastSyncedAt = rawMeta.lastSyncedAt;
    let corrupt = false;

    const session = parseSession(await this.readJson('session'));
    const validSession = session && session.userId === meta.userId && session.householdId === meta.householdId ? session : null;

    const calendars = new Map<CalendarId, Calendar>();
    const rawCalendars = await this.readJson('calendars');
    if (Array.isArray(rawCalendars)) {
      for (const raw of rawCalendars as unknown[]) {
        const c = parseCalendar(raw);
        if (c.ok && c.value.householdId === meta.householdId) calendars.set(c.value.id, c.value);
        else corrupt = true;
      }
    } else if (rawCalendars !== undefined) corrupt = true;

    const server = new Map<EventId, CalendarEvent>();
    for (const key of await this.store.keys(`${this.prefix}event:`)) {
      const raw = await this.readJson(key.slice(this.prefix.length));
      const e = parseCalendarEvent(raw);
      if (e.ok && e.value.householdId === meta.householdId && key === `${this.prefix}event:${e.value.id}`) server.set(e.value.id, e.value);
      else {
        corrupt = true;
        await this.store.delete(key);
      }
    }

    const queue: QueuedOp[] = [];
    const rejected: RejectedOperation[] = [];
    const rawQueue = await this.readJson('queue');
    if (Array.isArray(rawQueue)) {
      for (const raw of rawQueue as unknown[]) {
        const op = parseQueuedOp(raw);
        if (op) queue.push(op);
        else {
          const opId = isPlainObject(raw) && isUuid(raw.operationId) ? raw.operationId : '00000000-0000-4000-8000-000000000000';
          rejected.push({ operationId: opId, kind: 'create', eventIds: [], error: { code: 'invalid', message: 'A saved change on this device was unreadable and was not sent' }, rejectedAt: this.clock() });
        }
      }
    }

    const conflicts: StoredConflict[] = [];
    const rawConflicts = await this.readJson('conflicts');
    if (Array.isArray(rawConflicts)) {
      for (const raw of rawConflicts as unknown[]) {
        if (!isPlainObject(raw) || !isUuid(raw.operationId) || !isUuid(raw.eventId) || typeof raw.detectedAt !== 'string') continue;
        const remote = parseCalendarEvent(raw.remote);
        const local = parseIntent(raw.local);
        if (remote.ok && local && remote.value.householdId === meta.householdId) {
          conflicts.push({ operationId: raw.operationId, eventId: raw.eventId, local, remote: remote.value, detectedAt: raw.detectedAt });
        }
      }
    }

    const rawRejected = await this.readJson('rejected');
    if (Array.isArray(rawRejected)) {
      for (const raw of rawRejected as unknown[]) {
        if (isPlainObject(raw) && isUuid(raw.operationId) && Array.isArray(raw.eventIds) && isPlainObject(raw.error) && typeof raw.rejectedAt === 'string') {
          rejected.push(raw as unknown as RejectedOperation);
        }
      }
    }

    if (epoch !== this.epoch) return;
    if (corrupt) meta.cursor = null; // force a full re-pull of authoritative state
    this.meta = meta;
    this.session = validSession;
    this.calendars = calendars;
    this.server = server;
    this.queue = queue.sort((a, b) => a.seq - b.seq);
    this.conflicts = conflicts;
    this.rejected = rejected;
    if (corrupt) void this.write('meta', this.meta);
    this.rebuildOverlay();
    this.emitState();
  }

  private write(key: string, value: unknown): Promise<void> {
    const epoch = this.epoch;
    const full = this.prefix + key;
    const json = JSON.stringify(value);
    const run = this.io.then(async () => {
      if (epoch !== this.epoch) return;
      await this.store.set(full, json);
    });
    this.io = run.catch(() => undefined);
    return run;
  }

  private resetMemory(): void {
    this.meta = freshMeta();
    this.session = null;
    this.calendars = new Map();
    this.server = new Map();
    this.overlay = new Map();
    this.queue = [];
    this.conflicts = [];
    this.rejected = [];
    this.recent.clear();
    this.outcomes.clear();
    this.connectionLost = false;
    this.sessionVerified = false;
    this.lastError = null;
  }
}

/** Creates a client-side RepositoryAdapter with a persistent cache and durable queue. */
export function createSyncClient(options: SyncClientOptions): SyncClient {
  return new SyncClientImpl(options);
}
