// Minimal in-memory RepositoryAdapter for Stream D tests only. It mirrors the
// observable contract the rota adapter relies on: session, calendars, windowed
// listing (with tombstones), atomic revision-checked batches, idempotent replays by
// operationId and owner-only writes to work calendars. It is NOT the sync stream's
// implementation and makes no claims about it.
import { err, ok, parseEventDraft } from '@synclife/contracts';
import type {
  BatchResult,
  Calendar,
  CalendarEvent,
  ChangeSet,
  EventDraft,
  EventPatch,
  EventQuery,
  RepositoryAdapter,
  Result,
  RevisionedWriteMeta,
  Session,
  SyncState,
  UserId,
  WriteBatch,
  WriteMeta,
} from '@synclife/contracts';
import { CALENDARS, IDS, MEMBERS } from '@synclife/contracts/fixtures';

export interface FakeRepo extends RepositoryAdapter {
  events: Map<string, CalendarEvent>;
  batches: WriteBatch[];
  /** Number of applyBatch calls that reached the store (including rejected ones). */
  applyCalls: number;
  setUser(userId: UserId): void;
  /** Simulates an edit made elsewhere (bumps the revision). */
  touch(id: string, patch?: Partial<CalendarEvent>): void;
}

const NOW = '2026-12-01T10:30:00Z';

export function createFakeRepo(options: { userId?: UserId; events?: CalendarEvent[]; calendars?: Calendar[] } = {}): FakeRepo {
  let userId: UserId = options.userId ?? IDS.sam;
  const calendars = options.calendars ?? CALENDARS;
  const events = new Map<string, CalendarEvent>((options.events ?? []).map((e) => [e.id, structuredClone(e)]));
  const replays = new Map<string, Result<BatchResult>>();
  const batches: WriteBatch[] = [];

  const canWrite = (calendarId: string) => {
    const cal = calendars.find((c) => c.id === calendarId);
    if (!cal || cal.householdId !== IDS.household) return false;
    return cal.kind === 'family' || cal.ownerId === userId;
  };

  const materialise = (draft: EventDraft): CalendarEvent =>
    ({ ...draft, householdId: IDS.household, revision: 1, createdBy: userId, updatedBy: userId, createdAt: NOW, updatedAt: NOW }) as CalendarEvent;

  const repo: FakeRepo = {
    events,
    batches,
    applyCalls: 0,
    setUser(id) {
      userId = id;
    },
    touch(id, patch = {}) {
      const e = events.get(id);
      if (!e) throw new Error('no such event');
      events.set(id, { ...e, ...patch, revision: e.revision + 1, updatedAt: NOW } as CalendarEvent);
    },
    async getSession(): Promise<Result<Session>> {
      if (userId === IDS.outsider) return ok({ userId, householdId: IDS.otherHousehold, members: MEMBERS });
      return ok({ userId, householdId: IDS.household, members: MEMBERS });
    },
    async listCalendars() {
      if (userId === IDS.outsider) return ok([]);
      return ok(structuredClone(calendars));
    },
    async listEvents(q: EventQuery) {
      const s = Date.parse(q.window.start);
      const e = Date.parse(q.window.end);
      const out = [...events.values()].filter((ev) => {
        if (!q.includeDeleted && ev.deletedAt) return false;
        if (q.calendarIds && !q.calendarIds.includes(ev.calendarId)) return false;
        const [a, b] = ev.timing === 'timed' ? [Date.parse(ev.start), Date.parse(ev.end)] : [Date.parse(`${ev.startDate}T00:00:00Z`), Date.parse(`${ev.endDate}T00:00:00Z`)];
        return a < e && b > s;
      });
      return ok(structuredClone(out));
    },
    async createEvent(draft: EventDraft, meta: WriteMeta) {
      const r = await repo.applyBatch({ batchId: meta.operationId, operations: [{ op: 'create', draft }] }, meta);
      return r.ok ? ok(r.value.events[0]!) : r;
    },
    async updateEvent(id: string, patch: EventPatch, meta: RevisionedWriteMeta) {
      const r = await repo.applyBatch({ batchId: meta.operationId, operations: [{ op: 'update', id, patch, expectedRevision: meta.expectedRevision }] }, meta);
      return r.ok ? ok(r.value.events[0]!) : r;
    },
    async deleteEvent(id: string, meta: RevisionedWriteMeta) {
      const r = await repo.applyBatch({ batchId: meta.operationId, operations: [{ op: 'delete', id, expectedRevision: meta.expectedRevision }] }, meta);
      return r.ok ? ok(r.value.events[0]!) : r;
    },
    async applyBatch(batch: WriteBatch, meta: WriteMeta) {
      repo.applyCalls++;
      const replay = replays.get(meta.operationId);
      if (replay) return structuredClone(replay);
      // Validate everything first against a scratch copy: all or nothing.
      const scratch = new Map(events);
      const results: CalendarEvent[] = [];
      for (const op of batch.operations) {
        if (op.op === 'create') {
          const parsed = parseEventDraft(op.draft);
          if (!parsed.ok) return parsed;
          if (!canWrite(op.draft.calendarId)) return err('unauthorized', 'Not allowed');
          if (scratch.has(op.draft.id)) return err('conflict', 'Event already exists', { current: scratch.get(op.draft.id) });
          const created = materialise(parsed.value);
          scratch.set(created.id, created);
          results.push(created);
        } else {
          const current = scratch.get(op.id);
          if (!current) return err('not_found', 'No such event');
          if (!canWrite(current.calendarId)) return err('unauthorized', 'Not allowed');
          if (current.revision !== op.expectedRevision || current.deletedAt) return err('conflict', 'Revision mismatch', { current });
          const next = (op.op === 'update'
            ? { ...current, ...op.patch, revision: current.revision + 1, updatedBy: userId, updatedAt: NOW }
            : { ...current, deletedAt: NOW, revision: current.revision + 1, updatedBy: userId, updatedAt: NOW }) as CalendarEvent;
          scratch.set(op.id, next);
          results.push(next);
        }
      }
      for (const [k, v] of scratch) events.set(k, v);
      batches.push(structuredClone(batch));
      const result = ok({ batchId: batch.batchId, events: structuredClone(results) });
      replays.set(meta.operationId, result);
      return result;
    },
    async pullChanges(): Promise<Result<ChangeSet>> {
      return ok({ cursor: '0', events: [...events.values()], calendars });
    },
    subscribe() {
      return () => undefined;
    },
    getSyncState(): SyncState {
      return { status: 'online', pendingOperations: 0, conflicts: [] };
    },
    onSyncState() {
      return () => undefined;
    },
    async resolveConflict() {
      return err('unknown', 'Not implemented in the fake');
    },
  };
  return repo;
}
