// In-memory SyncStore (browser-safe). Rows are copied on the way in and out, like
// a database, and transactions keep an undo log so a failed operation leaves no trace.
import type { CalendarEvent, CalendarId, EventId, HouseholdId, Instant, UserId } from '@synclife/contracts';
import { clone } from '../util';
import type { CalendarRecord, EventRecord, HouseholdRow, InviteRow, MemberRow, OperationLogRow, PurgedEventRow, RefreshTokenRow, SessionFamilyRow, SessionRow, SyncStore, UserRow } from './store';

class Table<V> {
  readonly rows = new Map<string, V>();
  constructor(private readonly undo: () => ((fn: () => void) => void) | null) {}
  get(key: string): V | undefined {
    const v = this.rows.get(key);
    return v === undefined ? undefined : clone(v);
  }
  set(key: string, value: V): void {
    this.record(key);
    this.rows.set(key, clone(value));
  }
  delete(key: string): void {
    this.record(key);
    this.rows.delete(key);
  }
  values(): V[] {
    return [...this.rows.values()].map((v) => clone(v));
  }
  /** Raw iteration without copying (read-only use inside the store). */
  raw(): IterableIterator<V> {
    return this.rows.values();
  }
  private record(key: string): void {
    const log = this.undo();
    if (!log) return;
    const had = this.rows.has(key);
    const prev = this.rows.get(key);
    log(() => {
      if (had) this.rows.set(key, prev as V);
      else this.rows.delete(key);
    });
  }
}

export interface MemoryStore extends SyncStore {
  /** Total rows per table (tests). */
  readonly sizes: () => Record<string, number>;
}

export function createMemoryStore(): MemoryStore {
  let undoLog: (() => void)[] | null = null;
  const undo = () => (undoLog ? (fn: () => void) => undoLog!.push(fn) : null);
  const users = new Table<UserRow>(undo);
  const emails = new Table<UserId>(undo);
  const sessions = new Table<SessionRow>(undo);
  const households = new Table<HouseholdRow>(undo);
  const members = new Table<MemberRow>(undo);
  const calendars = new Table<CalendarRecord>(undo);
  const events = new Table<EventRecord>(undo);
  const invites = new Table<InviteRow>(undo);
  const ops = new Table<OperationLogRow>(undo);
  const families = new Table<SessionFamilyRow>(undo);
  const refreshTokens = new Table<RefreshTokenRow>(undo);
  const purged = new Table<PurgedEventRow>(undo);

  const memberKey = (h: HouseholdId, u: UserId) => `${h}:${u}`;

  return {
    transaction<T>(fn: () => T): T {
      if (undoLog) return fn();
      undoLog = [];
      try {
        const result = fn();
        undoLog = null;
        return result;
      } catch (e) {
        const log: (() => void)[] = undoLog ?? [];
        undoLog = null;
        for (let i = log.length - 1; i >= 0; i--) log[i]!();
        throw e;
      }
    },

    getUser: (id) => users.get(id),
    getUserByEmail(email) {
      const id = emails.get(email);
      return id === undefined ? undefined : users.get(id);
    },
    insertUser(row) {
      if (users.rows.has(row.id)) throw new Error('UNIQUE constraint failed: users.id');
      if (row.email !== null && emails.rows.has(row.email)) throw new Error('UNIQUE constraint failed: users.email');
      users.set(row.id, row);
      if (row.email !== null) emails.set(row.email, row.id);
    },
    updateUser(row) {
      const prev = users.get(row.id);
      if (!prev) return;
      if (prev.email !== row.email) {
        if (row.email !== null && emails.rows.has(row.email)) throw new Error('UNIQUE constraint failed: users.email');
        if (prev.email !== null) emails.delete(prev.email);
        if (row.email !== null) emails.set(row.email, row.id);
      }
      users.set(row.id, row);
    },

    insertSession(row) {
      if (sessions.rows.has(row.tokenHash)) throw new Error('UNIQUE constraint failed: sessions.token_hash');
      sessions.set(row.tokenHash, row);
    },
    getSession: (hash) => sessions.get(hash),
    updateSession: (row) => sessions.set(row.tokenHash, row),
    revokeUserSessions(userId, at) {
      for (const s of sessions.values()) if (s.userId === userId && s.revokedAt === null) sessions.set(s.tokenHash, { ...s, revokedAt: at });
    },
    purgeSessions(before) {
      let n = 0;
      for (const s of sessions.values()) {
        if (s.expiresAt < before || (s.revokedAt !== null && s.revokedAt < before)) {
          sessions.delete(s.tokenHash);
          n++;
        }
      }
      return n;
    },

    insertFamily(row) {
      if (families.rows.has(row.id)) throw new Error('UNIQUE constraint failed: session_families.id');
      families.set(row.id, row);
    },
    getFamily: (id) => families.get(id),
    updateFamily: (row) => families.set(row.id, row),
    listFamiliesOfUser: (userId) => [...families.raw()].filter((f) => f.userId === userId).map((f) => clone(f)),
    revokeFamilySessions(familyId, at) {
      for (const s of sessions.values()) if (s.familyId === familyId && s.revokedAt === null) sessions.set(s.tokenHash, { ...s, revokedAt: at });
    },
    insertRefreshToken(row) {
      if (refreshTokens.rows.has(row.tokenHash)) throw new Error('UNIQUE constraint failed: refresh_tokens.token_hash');
      if (!families.rows.has(row.familyId)) throw new Error('FOREIGN KEY constraint failed: refresh_tokens.family_id');
      refreshTokens.set(row.tokenHash, row);
    },
    getRefreshToken: (hash) => refreshTokens.get(hash),
    updateRefreshToken: (row) => refreshTokens.set(row.tokenHash, row),
    purgeFamilies(before) {
      let n = 0;
      for (const f of families.values()) {
        const ended = f.absoluteExpiresAt < before || f.idleExpiresAt < before || (f.revokedAt !== null && f.revokedAt < before);
        if (!ended) continue;
        for (const t of refreshTokens.values()) if (t.familyId === f.id) refreshTokens.delete(t.tokenHash);
        for (const sess of sessions.values()) if (sess.familyId === f.id) sessions.set(sess.tokenHash, { ...sess, familyId: null });
        families.delete(f.id);
        n++;
      }
      return n;
    },

    getHousehold: (id) => households.get(id),
    insertHousehold(row) {
      if (households.rows.has(row.id)) throw new Error('UNIQUE constraint failed: households.id');
      households.set(row.id, row);
    },
    updateHousehold: (row) => households.set(row.id, row),
    listMembers: (householdId) =>
      [...members.raw()]
        .filter((m) => m.householdId === householdId)
        .sort((a, b) => (a.joinedAt < b.joinedAt ? -1 : a.joinedAt > b.joinedAt ? 1 : 0))
        .map((m) => clone(m)),
    listMembershipsOfUser: (userId) => [...members.raw()].filter((m) => m.userId === userId).map((m) => clone(m)),
    insertMember(row) {
      const key = memberKey(row.householdId, row.userId);
      if (members.rows.has(key)) throw new Error('UNIQUE constraint failed: members');
      if (row.revokedAt === null && [...members.raw()].some((m) => m.userId === row.userId && m.revokedAt === null)) {
        throw new Error('UNIQUE constraint failed: members.one_active');
      }
      members.set(key, row);
    },
    updateMember: (row) => members.set(memberKey(row.householdId, row.userId), row),

    getCalendar: (id) => calendars.get(id),
    listCalendars: (householdId) => [...calendars.raw()].filter((c) => c.calendar.householdId === householdId).map((c) => clone(c)),
    putCalendar: (record) => calendars.set(record.calendar.id, record),

    getEvent: (id) => events.get(id),
    putEvent: (record) => events.set(record.event.id, record),
    listEvents(householdId, filter) {
      const allowed = filter.calendarIds ? new Set<CalendarId>(filter.calendarIds) : null;
      return [...events.raw()]
        .filter((r) => r.event.householdId === householdId && (!allowed || allowed.has(r.event.calendarId)) && (filter.includeDeleted || !r.event.deletedAt))
        .sort((a, b) => a.seq - b.seq)
        .map((r) => clone(r.event));
    },
    eventsSince: (householdId, since, limit) =>
      [...events.raw()]
        .filter((r) => r.event.householdId === householdId && r.seq > since)
        .sort((a, b) => a.seq - b.seq)
        .slice(0, limit)
        .map((r) => clone(r)),
    calendarsSince: (householdId, since, limit) =>
      [...calendars.raw()]
        .filter((r) => r.calendar.householdId === householdId && r.seq > since)
        .sort((a, b) => a.seq - b.seq)
        .slice(0, limit)
        .map((r) => clone(r)),
    countEvents: (householdId) => [...events.raw()].filter((r) => !householdId || r.event.householdId === householdId).length,
    purgeTombstones(before) {
      const expired = (e: CalendarEvent) => Boolean(e.deletedAt && e.deletedAt < before);
      // Series still named by an event that stays (live or a newer tombstone) are kept.
      const named = new Set<EventId>();
      for (const r of events.values()) if (r.event.recurrenceOf && !expired(r.event)) named.add(r.event.recurrenceOf.seriesId);
      const out: { id: EventId; householdId: HouseholdId; seq: number }[] = [];
      for (const r of [...events.values()]) {
        if (expired(r.event) && !named.has(r.event.id)) {
          out.push({ id: r.event.id, householdId: r.event.householdId, seq: r.seq });
          events.delete(r.event.id);
        }
      }
      return out;
    },
    insertPurgedEvent(row) {
      purged.set(row.id, row);
    },
    getPurgedEvent: (id) => purged.get(id),

    getInvite: (hash) => invites.get(hash),
    insertInvite(row) {
      if (invites.rows.has(row.codeHash)) throw new Error('UNIQUE constraint failed: invites.code_hash');
      invites.set(row.codeHash, row);
    },
    updateInvite: (row) => invites.set(row.codeHash, row),
    listInvites: (householdId) => [...invites.raw()].filter((i) => i.householdId === householdId).map((i) => clone(i)),

    getOperation: (userId, operationId) => ops.get(`${userId}:${operationId}`),
    insertOperation(row) {
      const key = `${row.userId}:${row.operationId}`;
      if (ops.rows.has(key)) throw new Error('UNIQUE constraint failed: operation_log');
      ops.set(key, row);
    },
    countOperations: () => ops.rows.size,
    purgeOperations(before: Instant) {
      let n = 0;
      for (const o of ops.values()) {
        if (o.createdAt < before) {
          ops.delete(`${o.userId}:${o.operationId}`);
          n++;
        }
      }
      return n;
    },

    sizes: () => ({
      users: users.rows.size,
      sessions: sessions.rows.size,
      households: households.rows.size,
      members: members.rows.size,
      calendars: calendars.rows.size,
      events: events.rows.size,
      invites: invites.rows.size,
      operations: ops.rows.size,
      families: families.rows.size,
      refreshTokens: refreshTokens.rows.size,
      purgedEvents: purged.rows.size,
    }),
  };
}

