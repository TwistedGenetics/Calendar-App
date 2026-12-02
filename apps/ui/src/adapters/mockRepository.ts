// In-memory mock of the contract RepositoryAdapter (@synclife/contracts v0.1) for
// the UI prototype. It has the same OBSERVABLE behaviour the real adapter
// (packages/sync, Stream C) must have, so the UI can be built and tested against
// it. Nothing here is a security boundary: the real server re-validates.
//
//   MockServer             the authoritative store: household membership from the
//                          acting identity (never caller-supplied roles), the
//                          AUTHZ_MATRIX, optimistic concurrency, operation-ID
//                          idempotency, atomic batches, tombstones, change feed.
//   createMockRepository   one signed-in client: RepositoryAdapter + a local cache,
//                          offline queue with in-order replay, recorded conflicts
//                          (never resolved silently), sync state, subscriptions.
//
// Both sides use the same pure evaluateOperation(), so client-side checks while
// offline follow exactly the rules the server applies on replay.
import { err, instantSchema, ok, parseCalendar, parseCalendarEvent, parseEventDraft, uuidSchema } from '@synclife/contracts';
import type {
  BatchOperation,
  BatchResult,
  Calendar,
  CalendarEvent,
  ChangeCursor,
  ChangeSet,
  ConflictRecord,
  ConflictResolution,
  ConnectionStatus,
  ContractError,
  EventDraft,
  EventPatch,
  EventQuery,
  HexColor,
  Household,
  Instant,
  Member,
  RepositoryAdapter,
  Result,
  RevisionedWriteMeta,
  Session,
  SyncState,
  Unsubscribe,
  WriteBatch,
  WriteMeta,
} from '@synclife/contracts';
import { randomUuid } from '../domain/ids';
import { addLocalDays, localDaysBetween, startOfLocalDay, toInstant } from '../domain/zoned';

// ------------------------------------------------------------------ shared rules

/** Proposed contract extension (docs/contract-proposals/ui-001-calendar-updates.md). */
export interface CalendarPatch {
  name?: string;
  color?: HexColor;
}
export interface CalendarUpdates {
  updateCalendar(id: string, patch: CalendarPatch, meta: RevisionedWriteMeta): Promise<Result<Calendar>>;
}
export function supportsCalendarUpdates(repo: RepositoryAdapter): repo is RepositoryAdapter & CalendarUpdates {
  return typeof (repo as Partial<CalendarUpdates>).updateCalendar === 'function';
}

const SERVER_FIELDS = ['householdId', 'revision', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt', 'deletedAt'] as const;

export function stripServerFields(e: CalendarEvent): EventDraft {
  const copy: Record<string, unknown> = { ...e };
  for (const k of SERVER_FIELDS) delete copy[k];
  return copy as EventDraft;
}

export function canReadCalendar(cal: Calendar, householdId: string | undefined): boolean {
  return householdId !== undefined && cal.householdId === householdId;
}

/** AUTHZ_MATRIX: owner-only writes to a work calendar, both partners write Family, outsiders nothing. */
export function canWriteCalendar(actor: string, cal: Calendar, householdId: string | undefined): boolean {
  return canReadCalendar(cal, householdId) && (cal.kind === 'family' || cal.ownerId === actor);
}

const TIMING_FIELDS = ['start', 'end', 'startDate', 'endDate'] as const;

/** Applies a patch to an existing event and validates the result as a draft. A key present with value undefined clears an optional field. */
export function applyPatch(existing: CalendarEvent, patch: EventPatch): Result<EventDraft> {
  if (!patch || typeof patch !== 'object') return err('invalid', 'Patch must be an object');
  if ('id' in patch || 'calendarId' in patch) {
    return err('invalid', 'An event keeps its id and calendar. Delete it and create a new one to move it.', {
      issues: [{ path: 'calendarId', message: 'Cannot be changed by an update' }],
    });
  }
  const base: Record<string, unknown> = { ...stripServerFields(existing) };
  if (patch.timing && patch.timing !== existing.timing) for (const k of TIMING_FIELDS) delete base[k];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return parseEventDraft(base);
}

export interface EvalContext {
  actor: string;
  householdId: string | undefined;
  calendar: (id: string) => Calendar | undefined;
  read: (id: string) => CalendarEvent | undefined;
  now: Instant;
}

const deny = (message: string) => err('unauthorized', message);

/** Pure evaluation of one write. Returns the resulting event (tombstone for deletes) or a typed error. */
export function evaluateOperation(op: BatchOperation, ctx: EvalContext): Result<CalendarEvent> {
  if (ctx.householdId === undefined) return deny('You are not a member of a household.');
  if (op.op === 'create') {
    const parsed = parseEventDraft(op.draft);
    if (!parsed.ok) return parsed;
    const draft = parsed.value;
    const cal = ctx.calendar(draft.calendarId);
    if (!cal || !canWriteCalendar(ctx.actor, cal, ctx.householdId)) return deny('You can’t add events to this calendar.');
    const existing = ctx.read(draft.id);
    if (existing) return err('conflict', 'An event with this ID already exists.', { current: existing });
    return ok({
      ...draft,
      householdId: cal.householdId,
      revision: 1,
      createdBy: ctx.actor,
      updatedBy: ctx.actor,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    } as CalendarEvent);
  }
  const existing = ctx.read(op.id);
  if (!existing) return err('not_found', 'This event doesn’t exist.');
  const cal = ctx.calendar(existing.calendarId);
  if (!cal || !canReadCalendar(cal, ctx.householdId)) return deny('You don’t have access to this calendar.');
  if (!canWriteCalendar(ctx.actor, cal, ctx.householdId)) return deny('You can’t change events in this calendar.');
  if (!Number.isInteger(op.expectedRevision) || op.expectedRevision < 1) {
    return err('invalid', 'expectedRevision must be a positive integer', { issues: [{ path: 'expectedRevision', message: 'Expected an integer >= 1' }] });
  }
  if (existing.revision !== op.expectedRevision) return err('conflict', 'This event was changed since you last saw it.', { current: existing });
  if (existing.deletedAt) return err('not_found', 'This event was deleted.');
  if (op.op === 'delete') {
    return ok({ ...existing, revision: existing.revision + 1, updatedBy: ctx.actor, updatedAt: ctx.now, deletedAt: ctx.now });
  }
  // Contract v0.2 added `restore`; the UI mock does not implement it yet (Stream A, sprint 2).
  if (op.op === 'restore') return err('invalid', 'Restore is not supported by the UI mock repository yet.');
  const merged = applyPatch(existing, op.patch);
  if (!merged.ok) return merged;
  return ok({
    ...merged.value,
    householdId: existing.householdId,
    revision: existing.revision + 1,
    createdBy: existing.createdBy,
    updatedBy: ctx.actor,
    createdAt: existing.createdAt,
    updatedAt: ctx.now,
  } as CalendarEvent);
}

/** [start, end) in epoch ms that an event (or series) may touch. */
function eventSpan(e: CalendarEvent): [number, number] {
  const start = e.timing === 'timed' ? Date.parse(e.start) : Date.parse(startOfLocalDay(e.startDate, e.zone));
  if (e.recurrence) {
    if (!e.recurrence.until) return [start, Number.POSITIVE_INFINITY];
    const spanDays = e.timing === 'all-day' ? localDaysBetween(e.startDate, e.endDate) : 1;
    return [start, Date.parse(startOfLocalDay(addLocalDays(e.recurrence.until, spanDays + 1), e.zone))];
  }
  const end = e.timing === 'timed' ? Date.parse(e.end) : Date.parse(startOfLocalDay(e.endDate, e.zone));
  return [start, end];
}

export function matchesQuery(e: CalendarEvent, query: EventQuery): boolean {
  if (e.deletedAt && !query.includeDeleted) return false;
  if (query.calendarIds && !query.calendarIds.includes(e.calendarId)) return false;
  const [s, en] = eventSpan(e);
  const ws = Date.parse(query.window.start);
  const we = Date.parse(query.window.end);
  return s === en ? s >= ws && s < we : s < we && en > ws;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

function withIssuePrefix(error: ContractError, index: number): Result<never> {
  const issues = (error.issues ?? [{ path: '', message: error.message }]).map((i) => ({
    path: `operations.${index}${i.path ? `.${i.path}` : ''}`,
    message: i.message,
  }));
  return { ok: false, error: { ...error, message: `Operation ${index + 1}: ${error.message}`, issues } };
}

const invalidMeta = (path: string, message: string) => err('invalid', message, { issues: [{ path, message }] });

// ------------------------------------------------------------------ server

export interface MockWorld {
  households: Household[];
  members: Member[];
  calendars: Calendar[];
  events: CalendarEvent[];
}

export interface MockServerOptions {
  /** Server clock (injectable for deterministic tests). */
  now?: () => Instant;
}

interface LogEntry {
  seq: number;
  kind: 'event' | 'calendar';
  id: string;
}

const CURSOR = /^mock:(\d+)$/;

export class MockServer {
  private readonly households = new Map<string, Household>();
  private readonly members = new Map<string, Member>();
  private readonly calendars = new Map<string, Calendar>();
  private readonly events = new Map<string, CalendarEvent>();
  private readonly log: LogEntry[] = [];
  private readonly ops = new Map<string, { actor: string; fingerprint: string; result: Result<unknown> }>();
  private readonly listeners = new Set<() => void>();
  readonly now: () => Instant;

  constructor(world: MockWorld, options: MockServerOptions = {}) {
    this.now = options.now ?? (() => toInstant(Date.now()));
    for (const h of world.households) this.households.set(h.id, deepFreeze(structuredClone(h)));
    for (const m of world.members) this.members.set(m.userId, deepFreeze(structuredClone(m)));
    for (const c of world.calendars) {
      const parsed = parseCalendar(c);
      if (!parsed.ok) throw new Error(`MockServer: invalid calendar ${c.id}: ${parsed.error.issues?.[0]?.message}`);
      this.calendars.set(c.id, deepFreeze(structuredClone(c)));
      this.append('calendar', c.id);
    }
    for (const e of world.events) {
      const parsed = parseCalendarEvent(e);
      if (!parsed.ok) throw new Error(`MockServer: invalid event ${e.id}: ${parsed.error.issues?.[0]?.message}`);
      this.events.set(e.id, deepFreeze(structuredClone(e)));
      this.append('event', e.id);
    }
  }

  private append(kind: LogEntry['kind'], id: string) {
    this.log.push({ seq: this.log.length + 1, kind, id });
  }

  private emit() {
    for (const l of [...this.listeners]) l();
  }

  onChange(listener: () => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Membership is resolved from the authenticated identity only. */
  householdOf(userId: string): Household | undefined {
    for (const h of this.households.values()) if (h.memberIds.includes(userId)) return h;
    return undefined;
  }

  private context(actor: string, read: (id: string) => CalendarEvent | undefined): EvalContext {
    return { actor, householdId: this.householdOf(actor)?.id, calendar: (id) => this.calendars.get(id), read, now: this.now() };
  }

  private once<T>(actor: string, operationId: string, fingerprint: string, run: () => Result<T>): Result<T> {
    if (!uuidSchema.safeParse(operationId).success) return invalidMeta('operationId', 'operationId must be a UUID');
    const prior = this.ops.get(operationId);
    if (prior) {
      if (prior.actor !== actor || prior.fingerprint !== fingerprint) {
        return invalidMeta('operationId', 'This operation ID was already used for a different change.');
      }
      return prior.result as Result<T>;
    }
    const result = run();
    if (result.ok) this.ops.set(operationId, { actor, fingerprint, result });
    return result;
  }

  /** Atomic: every operation is evaluated against staged state; nothing is stored unless all succeed. */
  private execute(actor: string, operations: BatchOperation[], inBatch: boolean): Result<CalendarEvent[]> {
    const staged = new Map<string, CalendarEvent>();
    const ctx = this.context(actor, (id) => staged.get(id) ?? this.events.get(id));
    const out: CalendarEvent[] = [];
    for (let i = 0; i < operations.length; i++) {
      const r = evaluateOperation(operations[i]!, ctx);
      if (!r.ok) return inBatch ? withIssuePrefix(r.error, i) : r;
      staged.set(r.value.id, r.value);
      out.push(r.value);
    }
    for (const e of staged.values()) {
      this.events.set(e.id, deepFreeze(e));
      this.append('event', e.id);
    }
    this.emit();
    return ok(out);
  }

  session(actor: string): Result<Session> {
    const h = this.householdOf(actor);
    if (!h) return deny('You are not a member of a household.');
    const members = h.memberIds.map((id) => this.members.get(id));
    if (!members[0] || !members[1]) return err('unknown', 'Household members are missing.');
    return ok({ userId: actor, householdId: h.id, members: [members[0], members[1]] });
  }

  listCalendars(actor: string): Result<Calendar[]> {
    const h = this.householdOf(actor);
    if (!h) return deny('You are not a member of a household.');
    return ok([...this.calendars.values()].filter((c) => canReadCalendar(c, h.id)));
  }

  getEvent(actor: string, id: string): Result<CalendarEvent> {
    const h = this.householdOf(actor);
    const e = this.events.get(id);
    if (!e) return err('not_found', 'This event doesn’t exist.');
    const cal = this.calendars.get(e.calendarId);
    if (!cal || !canReadCalendar(cal, h?.id)) return deny('You don’t have access to this calendar.');
    return ok(e);
  }

  listEvents(actor: string, query: EventQuery): Result<CalendarEvent[]> {
    const h = this.householdOf(actor);
    if (!h) return deny('You are not a member of a household.');
    if (!instantSchema.safeParse(query.window?.start).success || !instantSchema.safeParse(query.window?.end).success) {
      return invalidMeta('window', 'window.start and window.end must be UTC instants');
    }
    for (const id of query.calendarIds ?? []) {
      const cal = this.calendars.get(id);
      if (!cal || !canReadCalendar(cal, h.id)) return deny('You don’t have access to one of these calendars.');
    }
    const readable = (e: CalendarEvent) => {
      const cal = this.calendars.get(e.calendarId);
      return !!cal && canReadCalendar(cal, h.id);
    };
    return ok([...this.events.values()].filter((e) => readable(e) && matchesQuery(e, query)));
  }

  /** Change feed: every event (including tombstones) and calendar changed after `cursor`; null = everything. */
  changesSince(actor: string, cursor: ChangeCursor | null): Result<ChangeSet> {
    const h = this.householdOf(actor);
    if (!h) return deny('You are not a member of a household.');
    let from = 0;
    if (cursor !== null) {
      const m = CURSOR.exec(cursor);
      if (!m || Number(m[1]) > this.log.length) return invalidMeta('cursor', 'Unknown change cursor.');
      from = Number(m[1]);
    }
    const eventIds = new Set<string>();
    const calendarIds = new Set<string>();
    for (const entry of this.log.slice(from)) (entry.kind === 'event' ? eventIds : calendarIds).add(entry.id);
    const calendars = [...calendarIds].map((id) => this.calendars.get(id)!).filter((c) => canReadCalendar(c, h.id));
    const events = [...eventIds]
      .map((id) => this.events.get(id)!)
      .filter((e) => {
        const cal = this.calendars.get(e.calendarId);
        return !!cal && canReadCalendar(cal, h.id);
      });
    return ok({ cursor: `mock:${this.log.length}`, events, calendars });
  }

  createEvent(actor: string, draft: EventDraft, meta: WriteMeta): Result<CalendarEvent> {
    return this.once(actor, meta.operationId, JSON.stringify(['create', draft]), () => {
      const r = this.execute(actor, [{ op: 'create', draft }], false);
      return r.ok ? ok(r.value[0]!) : r;
    });
  }

  updateEvent(actor: string, id: string, patch: EventPatch, meta: RevisionedWriteMeta): Result<CalendarEvent> {
    return this.once(actor, meta.operationId, JSON.stringify(['update', id, patch, meta.expectedRevision]), () => {
      const r = this.execute(actor, [{ op: 'update', id, patch, expectedRevision: meta.expectedRevision }], false);
      return r.ok ? ok(r.value[0]!) : r;
    });
  }

  deleteEvent(actor: string, id: string, meta: RevisionedWriteMeta): Result<CalendarEvent> {
    return this.once(actor, meta.operationId, JSON.stringify(['delete', id, meta.expectedRevision]), () => {
      const r = this.execute(actor, [{ op: 'delete', id, expectedRevision: meta.expectedRevision }], false);
      return r.ok ? ok(r.value[0]!) : r;
    });
  }

  applyBatch(actor: string, batch: WriteBatch, meta: WriteMeta): Result<BatchResult> {
    return this.once(actor, meta.operationId, JSON.stringify(['batch', batch]), () => {
      if (!uuidSchema.safeParse(batch?.batchId).success) return invalidMeta('batchId', 'batchId must be a UUID');
      if (!Array.isArray(batch.operations) || batch.operations.length === 0 || batch.operations.length > 1000) {
        return invalidMeta('operations', 'A batch needs between 1 and 1000 operations');
      }
      const r = this.execute(actor, batch.operations, true);
      return r.ok ? ok({ batchId: batch.batchId, events: r.value }) : r;
    });
  }

  /** Proposed extension (ui-001): rename/recolour; owner-only for work calendars, either partner for Family. */
  updateCalendar(actor: string, id: string, patch: CalendarPatch, meta: RevisionedWriteMeta): Result<Calendar> {
    return this.once(actor, meta.operationId, JSON.stringify(['calendar', id, patch, meta.expectedRevision]), () => {
      const h = this.householdOf(actor);
      const cal = this.calendars.get(id);
      if (!cal || !canReadCalendar(cal, h?.id)) return deny('You don’t have access to this calendar.');
      if (!canWriteCalendar(actor, cal, h?.id)) return deny('Only the owner can change a work calendar.');
      const unknown = Object.keys(patch ?? {}).filter((k) => k !== 'name' && k !== 'color');
      if (unknown.length) return invalidMeta(unknown[0]!, `Unrecognised field: ${unknown[0]}`);
      if (cal.revision !== meta.expectedRevision) return err('conflict', 'This calendar was changed since you last saw it.', { current: cal });
      const next = parseCalendar({ ...cal, ...patch, revision: cal.revision + 1, updatedAt: this.now() });
      if (!next.ok) return next;
      this.calendars.set(id, deepFreeze(next.value));
      this.append('calendar', id);
      this.emit();
      return ok(next.value);
    });
  }
}

// ------------------------------------------------------------------ client adapter

export interface MockRepository extends RepositoryAdapter, CalendarUpdates {
  readonly userId: string;
  /** Prototype control: go offline (writes queue) or back online (queue replays in order). */
  setOnline(online: boolean): Promise<void>;
  isOnline(): boolean;
  /** Detach from the server and drop listeners. */
  dispose(): void;
}

export interface MockRepositoryOptions {
  newId?: () => string;
}

interface Queued {
  operationId: string;
  op: BatchOperation;
  optimistic: CalendarEvent;
}

function localIntent(op: BatchOperation): ConflictRecord['local'] {
  if (op.op === 'create') return { kind: 'create', draft: op.draft };
  if (op.op === 'update') return { kind: 'update', patch: op.patch };
  return { kind: 'delete' };
}

export function createMockRepository(server: MockServer, userId: string, options: MockRepositoryOptions = {}): MockRepository {
  const newId = options.newId ?? randomUuid;
  let cache = new Map<string, CalendarEvent>();
  let calCache = new Map<string, Calendar>();
  let session: Session | null = null;
  let cursor: ChangeCursor | null = null;
  let online = true;
  let replaying = false;
  let disposed = false;
  let status: ConnectionStatus = 'online';
  let lastSyncedAt: Instant | undefined;
  const queue: Queued[] = [];
  let conflicts: ConflictRecord[] = [];
  const subscribers = new Set<(changes: ChangeSet) => void>();
  const stateListeners = new Set<(state: SyncState) => void>();

  const syncState = (): SyncState => ({
    status,
    pendingOperations: queue.length,
    conflicts: [...conflicts],
    ...(lastSyncedAt ? { lastSyncedAt } : {}),
  });
  const emitState = () => {
    const s = syncState();
    for (const l of [...stateListeners]) l(s);
  };
  const deliver = (events: CalendarEvent[], calendars: Calendar[]) => {
    if (events.length === 0 && calendars.length === 0) return;
    const changes: ChangeSet = { cursor: cursor ?? 'mock:0', events, calendars };
    for (const l of [...subscribers]) l(changes);
  };
  const recordConflict = (operationId: string, op: BatchOperation, remote: CalendarEvent) => {
    const eventId = op.op === 'create' ? op.draft.id : op.id;
    conflicts = [...conflicts.filter((c) => c.operationId !== operationId), { operationId, eventId, local: localIntent(op), remote, detectedAt: server.now() }];
    emitState();
  };

  const snapshot = server.changesSince(userId, null);
  if (snapshot.ok) {
    cursor = snapshot.value.cursor;
    cache = new Map(snapshot.value.events.map((e) => [e.id, e]));
    calCache = new Map(snapshot.value.calendars.map((c) => [c.id, c]));
    lastSyncedAt = server.now();
  }
  const initialSession = server.session(userId);
  if (initialSession.ok) session = initialSession.value;

  const pullIntoCache = () => {
    const r = server.changesSince(userId, cursor);
    if (!r.ok) return;
    cursor = r.value.cursor;
    for (const e of r.value.events) cache.set(e.id, e);
    for (const c of r.value.calendars) calCache.set(c.id, c);
    lastSyncedAt = server.now();
    deliver(r.value.events, r.value.calendars);
  };
  const offServer = server.onChange(() => {
    if (online && !replaying && !disposed) pullIntoCache();
  });

  /** After reconnecting: compare the whole cache with the server and deliver every difference. */
  const resync = () => {
    const r = server.changesSince(userId, null);
    if (!r.ok) return;
    const now = server.now();
    const remote = new Map(r.value.events.map((e) => [e.id, e]));
    const changed: CalendarEvent[] = [];
    for (const [id, local] of cache) {
      const authoritative = remote.get(id);
      // An optimistic create the server rejected never existed: retract it with a tombstone.
      if (!authoritative) changed.push({ ...local, revision: local.revision + 1, updatedAt: now, deletedAt: now });
      else if (JSON.stringify(authoritative) !== JSON.stringify(local)) changed.push(authoritative);
    }
    for (const [id, e] of remote) if (!cache.has(id)) changed.push(e);
    const calendars = r.value.calendars.filter((c) => JSON.stringify(c) !== JSON.stringify(calCache.get(c.id)));
    cache = remote;
    calCache = new Map(r.value.calendars.map((c) => [c.id, c]));
    cursor = r.value.cursor;
    lastSyncedAt = now;
    deliver(changed, calendars);
  };

  const sendToServer = (operationId: string, op: BatchOperation): Result<CalendarEvent> => {
    if (op.op === 'create') return server.createEvent(userId, op.draft, { operationId });
    if (op.op === 'update') return server.updateEvent(userId, op.id, op.patch, { operationId, expectedRevision: op.expectedRevision });
    return server.deleteEvent(userId, op.id, { operationId, expectedRevision: op.expectedRevision });
  };

  const write = (operationId: string, op: BatchOperation): Result<CalendarEvent> => {
    if (online) {
      const r = sendToServer(operationId, op);
      if (!r.ok && r.error.code === 'conflict' && r.error.current) recordConflict(operationId, op, r.error.current as CalendarEvent);
      if (r.ok) cache.set(r.value.id, r.value);
      return r;
    }
    // Offline: check locally with the same rules, apply optimistically, queue for replay.
    const prior = queue.find((q) => q.operationId === operationId);
    if (prior) return ok(prior.optimistic);
    if (!uuidSchema.safeParse(operationId).success) return invalidMeta('operationId', 'operationId must be a UUID');
    const r = evaluateOperation(op, {
      actor: userId,
      householdId: session?.householdId,
      calendar: (id) => calCache.get(id),
      read: (id) => cache.get(id),
      now: server.now(),
    });
    if (!r.ok) return r;
    queue.push({ operationId, op, optimistic: r.value });
    cache.set(r.value.id, r.value);
    deliver([r.value], []);
    emitState();
    return r;
  };

  const run = <T>(fn: () => Result<T>): Promise<Result<T>> => {
    try {
      if (disposed) return Promise.resolve(err('unknown', 'This session has ended.'));
      return Promise.resolve(fn());
    } catch (e) {
      return Promise.resolve(err('unknown', e instanceof Error ? e.message : 'Unexpected error'));
    }
  };
  const offline = () => err('offline', 'You’re offline. Nothing was changed; try again when you’re back online.');

  return {
    userId,
    getSession: () => run(() => (online ? server.session(userId) : session ? ok(session) : offline())),
    listCalendars: () => run(() => (online ? server.listCalendars(userId) : session ? ok([...calCache.values()]) : offline())),
    listEvents: (query) =>
      run(() => (online ? server.listEvents(userId, query) : ok([...cache.values()].filter((e) => matchesQuery(e, query))))),
    createEvent: (draft, meta) => run(() => write(meta.operationId, { op: 'create', draft })),
    updateEvent: (id, patch, meta) => run(() => write(meta.operationId, { op: 'update', id, patch, expectedRevision: meta.expectedRevision })),
    deleteEvent: (id, meta) => run(() => write(meta.operationId, { op: 'delete', id, expectedRevision: meta.expectedRevision })),
    applyBatch: (batch, meta) =>
      run(() => {
        if (!online) return err('offline', 'You’re offline. Imports and other multi-step changes need a connection; nothing was changed.');
        const r = server.applyBatch(userId, batch, meta);
        if (r.ok) for (const e of r.value.events) cache.set(e.id, e);
        return r;
      }),
    pullChanges: (from) => run(() => (online ? server.changesSince(userId, from) : offline())),
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    getSyncState: syncState,
    onSyncState(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    resolveConflict: (operationId, resolution: ConflictResolution) =>
      run(() => {
        const c = conflicts.find((x) => x.operationId === operationId);
        if (!c) return err('not_found', 'This conflict has already been resolved.');
        if (!online) return offline();
        const latest = server.getEvent(userId, c.eventId);
        if (!latest.ok) return latest;
        let result: Result<CalendarEvent>;
        if ('choose' in resolution && resolution.choose === 'remote') {
          result = latest;
        } else {
          const meta = { operationId: newId(), expectedRevision: latest.value.revision };
          if ('merged' in resolution) result = server.updateEvent(userId, c.eventId, resolution.merged, meta);
          else if (c.local.kind === 'update') result = server.updateEvent(userId, c.eventId, c.local.patch, meta);
          else if (c.local.kind === 'delete') result = server.deleteEvent(userId, c.eventId, meta);
          else {
            const { id: _id, calendarId: _cal, ...fields } = c.local.draft;
            result = server.updateEvent(userId, c.eventId, fields as EventPatch, meta);
          }
        }
        if (!result.ok) {
          const current = result.error.code === 'conflict' ? (result.error.current as CalendarEvent | undefined) : undefined;
          if (current) {
            // Changed again meanwhile: keep the conflict open against the newer version.
            conflicts = conflicts.map((x) => (x.operationId === operationId ? { ...x, remote: current } : x));
            emitState();
          }
          return result;
        }
        cache.set(result.value.id, result.value);
        conflicts = conflicts.filter((x) => x.operationId !== operationId);
        emitState();
        return result;
      }),
    updateCalendar: (id, patch, meta) =>
      run(() => {
        if (!online) return offline();
        const r = server.updateCalendar(userId, id, patch, meta);
        if (r.ok) calCache.set(r.value.id, r.value);
        return r;
      }),
    async setOnline(next: boolean) {
      if (disposed || next === online) return;
      if (!next) {
        online = false;
        status = 'offline';
        emitState();
        return;
      }
      online = true;
      status = 'syncing';
      emitState();
      replaying = true;
      try {
        for (const q of queue.splice(0)) {
          const r = sendToServer(q.operationId, q.op);
          if (!r.ok && r.error.code === 'conflict' && r.error.current) recordConflict(q.operationId, q.op, r.error.current as CalendarEvent);
        }
      } finally {
        replaying = false;
      }
      resync();
      status = 'online';
      emitState();
    },
    isOnline: () => online,
    dispose() {
      disposed = true;
      offServer();
      subscribers.clear();
      stateListeners.clear();
    },
  };
}
