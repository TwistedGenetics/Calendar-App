// Authoritative in-process backend simulation. It plays the role of the hosted
// database + server operations (provisionally Supabase/Postgres, see backend/),
// with the same rules as the RLS policies in backend/migrations:
//  - identity comes only from the access token; requests never carry roles or user IDs
//  - membership and calendar ownership are looked up server-side (AUTHZ_MATRIX)
//  - drafts are parsed with the contract's strict validators; server-managed fields are set here
//  - optimistic concurrency on every update/delete (no silent last-write-wins)
//  - per-user operation-ID log makes retries idempotent
//  - per-household monotonic change sequence (the cursor) orders the feed; clocks never do
//  - batches are atomic (all or nothing)
// Browser-safe (no Node built-ins), so the UI can use it as its local mock backend.
import { err, hexColorSchema, ok, parseCalendar, parseCalendarEvent, parseEventDraft } from '@synclife/contracts';
import type {
  BatchResult,
  Calendar,
  CalendarEvent,
  CalendarId,
  ChangeSet,
  ContractError,
  EventDraft,
  EventId,
  HouseholdId,
  Instant,
  Member,
  RecurrenceLink,
  Result,
  Session,
  UserId,
} from '@synclife/contracts';
import { materializeCreate, materializeDelete, materializeUpdate, overlapsWindow } from '../events';
import { clone, isPlainObject, randomSecret, randomUuid, stableStringify, systemClock } from '../util';
import {
  checkPatchShape,
  invalid,
  isCursor,
  parseEventId,
  parseEventQuery,
  parseRevisionedMeta,
  parseWriteBatch,
  parseWriteMeta,
} from '../validation';
import type { WirePatch } from '../validation';
import type {
  AccessToken,
  AccountInfo,
  AuthFailureReason,
  BackendSeed,
  CalendarSetup,
  HouseholdStatus,
  InviteFailureReason,
  InviteTicket,
  MemoryBackend,
  MemoryBackendOptions,
  SeedUser,
} from './types';

interface MemberRow {
  userId: UserId;
  joinedAt: Instant;
  revokedAt: Instant | null;
}

interface HouseholdRow {
  id: HouseholdId;
  name: string;
  createdAt: Instant;
  status: HouseholdStatus;
  /** At most two rows, ever. A revoked row still counts (no third member). */
  members: MemberRow[];
  /** Monotonic change sequence: the change-feed position. */
  seq: number;
}

interface InviteRow {
  householdId: HouseholdId;
  createdBy: UserId;
  createdAt: Instant;
  expiresAt: Instant;
  usedAt: Instant | null;
  usedBy: UserId | null;
  revokedAt: Instant | null;
}

interface Actor {
  user: SeedUser;
  household: HouseholdRow;
}

const DEFAULT_INVITE_TTL_MINUTES = 24 * 60;
const MIN_INVITE_TTL_MINUTES = 5;
const MAX_INVITE_TTL_MINUTES = 7 * 24 * 60;

const authFail = (reason: AuthFailureReason, message: string): Result<never> =>
  err('unauthorized', message, { issues: [{ path: 'auth', message: reason }] });
const inviteFail = (reason: InviteFailureReason, message: string): Result<never> =>
  err('unauthorized', message, { issues: [{ path: 'invite', message: reason }] });
const forbidden = (message = 'You do not have permission to change this calendar'): Result<never> => err('unauthorized', message);

function prefixError(e: ContractError, index: number): ContractError {
  const prefix = `operations.${index}`;
  const issues = [{ path: prefix, message: e.message }, ...(e.issues ?? []).map((i) => ({ path: `${prefix}.${i.path}`, message: i.message }))];
  return { ...e, message: `Batch operation ${index + 1} failed: ${e.message}`, issues };
}

function parseCalendarSetup(value: unknown, path: string): Result<CalendarSetup> {
  if (!isPlainObject(value)) return invalid('Calendar settings are required', [{ path, message: 'Expected object' }]);
  const extra = Object.keys(value).filter((k) => k !== 'name' && k !== 'color');
  if (extra.length > 0) return invalid('Calendar settings contain unrecognized keys', extra.map((k) => ({ path: `${path}.${k}`, message: 'Unrecognized key' })));
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (name.length < 1 || name.length > 40) return invalid('Calendar name must be 1-40 characters', [{ path: `${path}.name`, message: 'Invalid length' }]);
  if (!hexColorSchema.safeParse(value.color).success) return invalid('Calendar colour must be #RRGGBB', [{ path: `${path}.color`, message: 'Expected #RRGGBB' }]);
  return ok({ name, color: value.color as string });
}

export function createMemoryBackend(options: MemoryBackendOptions = {}): MemoryBackend {
  const clock = options.clock ?? systemClock;
  const newId = options.newId ?? randomUuid;

  const users = new Map<UserId, SeedUser>();
  const tokens = new Map<AccessToken, { userId: UserId; revoked: boolean }>();
  const households = new Map<HouseholdId, HouseholdRow>();
  const calendars = new Map<CalendarId, { calendar: Calendar; seq: number }>();
  const events = new Map<EventId, { event: CalendarEvent; seq: number }>();
  /** Keyed by the invite code. (The SQL schema stores only a SHA-256 hash of the code.) */
  const invites = new Map<string, InviteRow>();
  /** Idempotency log keyed by `${userId}:${operationId}`; only successful results are recorded. */
  const opLog = new Map<string, { fingerprint: string; value: unknown; at: Instant }>();
  const listeners = new Set<(householdId: HouseholdId) => void>();

  // ---- identity and membership -------------------------------------------------

  function identify(token: unknown): Result<SeedUser> {
    if (typeof token !== 'string') return authFail('invalid_token', 'Sign in again');
    const t = tokens.get(token);
    const user = t && !t.revoked ? users.get(t.userId) : undefined;
    return user ? ok(user) : authFail('invalid_token', 'Sign in again');
  }

  function memberships(userId: UserId): { household: HouseholdRow; member: MemberRow }[] {
    const out: { household: HouseholdRow; member: MemberRow }[] = [];
    for (const household of households.values()) {
      const member = household.members.find((m) => m.userId === userId);
      if (member) out.push({ household, member });
    }
    return out;
  }

  function activeMembership(userId: UserId): HouseholdRow | null {
    return memberships(userId).find((m) => m.member.revokedAt === null)?.household ?? null;
  }

  function requireMember(token: unknown): Result<Actor> {
    const who = identify(token);
    if (!who.ok) return who;
    const household = activeMembership(who.value.id);
    if (!household) {
      return memberships(who.value.id).length > 0
        ? authFail('membership_revoked', 'Your access to this household has been removed')
        : authFail('not_a_member', 'You are not a member of a household');
    }
    if (household.status !== 'active') return authFail('household_not_paired', 'Your household is waiting for your partner to join');
    return ok({ user: who.value, household });
  }

  function canWriteCalendar(actor: Actor, calendar: Calendar): boolean {
    if (calendar.householdId !== actor.household.id) return false;
    return calendar.kind === 'family' || calendar.ownerId === actor.user.id;
  }

  function householdCalendars(householdId: HouseholdId): { calendar: Calendar; seq: number }[] {
    return [...calendars.values()].filter((c) => c.calendar.householdId === householdId);
  }

  function accountInfo(user: SeedUser): AccountInfo {
    const h = activeMembership(user.id);
    return {
      userId: user.id,
      displayName: user.displayName,
      household: h ? { id: h.id, name: h.name, status: h.status, memberCount: h.members.length } : null,
    };
  }

  function notify(householdId: HouseholdId): void {
    queueMicrotask(() => {
      for (const l of [...listeners]) l(householdId);
    });
  }

  function bump(household: HouseholdRow): number {
    household.seq += 1;
    return household.seq;
  }

  function addCalendar(household: HouseholdRow, calendar: Calendar): void {
    calendars.set(calendar.id, { calendar: clone(calendar), seq: bump(household) });
  }

  // ---- transactions ------------------------------------------------------------

  /** Staged writes; nothing is visible until commit, so a failed batch leaves no trace. */
  class Tx {
    readonly staged = new Map<EventId, CalendarEvent>();
    get(id: EventId): CalendarEvent | undefined {
      return this.staged.get(id) ?? events.get(id)?.event;
    }
    put(event: CalendarEvent): void {
      this.staged.set(event.id, event);
    }
    commit(household: HouseholdRow): void {
      if (this.staged.size === 0) return;
      for (const event of this.staged.values()) events.set(event.id, { event: clone(event), seq: bump(household) });
      notify(household.id);
    }
  }

  function checkSeries(tx: Tx, link: RecurrenceLink | undefined, calendarId: CalendarId, selfId: EventId): Result<null> {
    if (!link) return ok(null);
    const series = tx.get(link.seriesId);
    if (!series || series.calendarId !== calendarId || series.id === selfId) {
      return invalid('recurrenceOf must reference a series in the same calendar', [{ path: 'recurrenceOf.seriesId', message: 'Unknown series' }]);
    }
    return ok(null);
  }

  function opCreate(tx: Tx, actor: Actor, draft: EventDraft, now: Instant): Result<CalendarEvent> {
    const row = calendars.get(draft.calendarId);
    if (!row) return err('not_found', 'Calendar not found');
    if (!canWriteCalendar(actor, row.calendar)) return forbidden();
    const existing = tx.get(draft.id);
    if (existing) {
      // Same household: the caller may see it, so report a conflict with the current state.
      // Another household: never disclose anything about it.
      return existing.householdId === actor.household.id
        ? err('conflict', 'An event with this ID already exists', { current: clone(existing) })
        : invalid('Event ID is already in use', [{ path: 'id', message: 'In use' }]);
    }
    const series = checkSeries(tx, draft.recurrenceOf, draft.calendarId, draft.id);
    if (!series.ok) return series;
    const created = materializeCreate(draft, { householdId: actor.household.id, userId: actor.user.id, now });
    if (!created.ok) return created;
    tx.put(created.value);
    return ok(created.value);
  }

  function writableEvent(tx: Tx, actor: Actor, id: EventId): Result<CalendarEvent> {
    const current = tx.get(id);
    if (!current) return err('not_found', 'Event not found');
    if (current.householdId !== actor.household.id) return forbidden('You do not have permission to change this event');
    const row = calendars.get(current.calendarId);
    if (!row || !canWriteCalendar(actor, row.calendar)) return forbidden('You do not have permission to change this event');
    return ok(current);
  }

  function opUpdate(tx: Tx, actor: Actor, id: EventId, patch: WirePatch, expectedRevision: number, now: Instant): Result<CalendarEvent> {
    const target = writableEvent(tx, actor, id);
    if (!target.ok) return target;
    const current = target.value;
    if (current.revision !== expectedRevision) {
      return err('conflict', 'This event was changed by someone else', { current: clone(current) });
    }
    const updated = materializeUpdate(current, patch, { userId: actor.user.id, now });
    if (!updated.ok) return updated;
    const series = checkSeries(tx, updated.value.recurrenceOf, updated.value.calendarId, id);
    if (!series.ok) return series;
    tx.put(updated.value);
    return ok(updated.value);
  }

  function opDelete(tx: Tx, actor: Actor, id: EventId, expectedRevision: number, now: Instant): Result<CalendarEvent> {
    const target = writableEvent(tx, actor, id);
    if (!target.ok) return target;
    const current = target.value;
    // Deleting is idempotent: an existing tombstone is returned unchanged (nothing is lost).
    if (current.deletedAt) return ok(clone(current));
    if (current.revision !== expectedRevision) {
      return err('conflict', 'This event was changed by someone else', { current: clone(current) });
    }
    const tombstone = materializeDelete(current, { userId: actor.user.id, now });
    tx.put(tombstone);
    return ok(tombstone);
  }

  function idempotent<T>(actor: Actor, operationId: string, request: unknown, run: () => Result<T>): Result<T> {
    const key = `${actor.user.id}:${operationId}`;
    const fingerprint = stableStringify(request);
    const prior = opLog.get(key);
    if (prior) {
      return prior.fingerprint === fingerprint
        ? ok(clone(prior.value) as T)
        : invalid('This operation ID was already used for a different request', [{ path: 'operationId', message: 'Reused' }]);
    }
    const result = run();
    if (result.ok) opLog.set(key, { fingerprint, value: clone(result.value), at: clock() });
    return result;
  }

  function sessionFor(actor: Actor): Session {
    const members = actor.household.members.map((m): Member => {
      const u = users.get(m.userId);
      return { userId: m.userId, householdId: actor.household.id, displayName: u?.displayName ?? 'Partner', initials: u?.initials ?? '?' };
    });
    return { userId: actor.user.id, householdId: actor.household.id, members: [members[0]!, members[1]!] };
  }

  // ---- seed --------------------------------------------------------------------

  function load(seed: BackendSeed): void {
    for (const u of seed.users) users.set(u.id, { ...u });
    for (const h of seed.households) {
      if (h.memberIds.length < 1 || h.memberIds.length > 2) throw new Error(`Seed household ${h.id} must have one or two members`);
      households.set(h.id, {
        id: h.id,
        name: h.name,
        createdAt: h.createdAt,
        status: h.memberIds.length === 2 ? 'active' : 'pending',
        members: h.memberIds.map((userId) => ({ userId, joinedAt: h.createdAt, revokedAt: null })),
        seq: 0,
      });
    }
    for (const c of seed.calendars) {
      const parsed = parseCalendar(c);
      if (!parsed.ok) throw new Error(`Seed calendar ${c.id} is invalid`);
      const h = households.get(c.householdId);
      if (!h) throw new Error(`Seed calendar ${c.id} has no household`);
      if (c.kind === 'work' && !h.members.some((m) => m.userId === c.ownerId)) throw new Error(`Seed calendar ${c.id} owner is not a member`);
      addCalendar(h, parsed.value);
    }
    for (const h of households.values()) {
      const cals = householdCalendars(h.id).map((r) => r.calendar);
      const work = cals.filter((c) => c.kind === 'work');
      const owners = new Set(work.map((c) => c.ownerId));
      const family = cals.filter((c) => c.kind === 'family');
      const expectedWork = h.members.length;
      if (work.length !== expectedWork || owners.size !== expectedWork || family.length !== 1) {
        throw new Error(`Seed household ${h.id} must have one work calendar per member and exactly one family calendar`);
      }
    }
    for (const e of seed.events) {
      const parsed = parseCalendarEvent(e);
      if (!parsed.ok) throw new Error(`Seed event ${e.id} is invalid`);
      const cal = calendars.get(e.calendarId)?.calendar;
      const h = households.get(e.householdId);
      if (!cal || !h || cal.householdId !== e.householdId) throw new Error(`Seed event ${e.id} has an inconsistent calendar/household`);
      events.set(e.id, { event: parsed.value, seq: bump(h) });
    }
    for (const inv of seed.invites ?? []) {
      invites.set(inv.code, { householdId: inv.householdId, createdBy: inv.createdBy, createdAt: clock(), expiresAt: inv.expiresAt, usedAt: null, usedBy: null, revokedAt: null });
    }
  }

  if (options.seed) load(options.seed);

  // ---- API ---------------------------------------------------------------------

  const api: MemoryBackend = {
    auth: {
      registerUser(user) {
        if (users.has(user.id)) throw new Error('User already exists');
        users.set(user.id, { ...user });
      },
      issueToken(userId) {
        if (!users.has(userId)) throw new Error('Unknown user');
        const token = `slt_${randomSecret(24)}`;
        tokens.set(token, { userId, revoked: false });
        return token;
      },
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    inspect: {
      event: (id) => {
        const row = events.get(id);
        return row ? clone(row.event) : undefined;
      },
      eventCount: (householdId) => [...events.values()].filter((r) => !householdId || r.event.householdId === householdId).length,
      feedPosition: (householdId) => households.get(householdId)?.seq ?? 0,
      operationLogSize: () => opLog.size,
      calendars: (householdId) => householdCalendars(householdId).map((r) => clone(r.calendar)),
      householdOf: (userId) => activeMembership(userId)?.id ?? null,
    },

    getAccount(token) {
      const who = identify(token);
      return who.ok ? ok(accountInfo(who.value)) : who;
    },

    getSession(token) {
      const actor = requireMember(token);
      return actor.ok ? ok(sessionFor(actor.value)) : actor;
    },

    listCalendars(token) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      return ok(householdCalendars(actor.value.household.id).map((r) => clone(r.calendar)));
    },

    listEvents(token, rawQuery) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const q = parseEventQuery(rawQuery);
      if (!q.ok) return q;
      const hid = actor.value.household.id;
      let allowed: Set<CalendarId>;
      if (q.value.calendarIds) {
        for (const id of q.value.calendarIds) {
          const row = calendars.get(id);
          if (!row) return err('not_found', 'Calendar not found');
          if (row.calendar.householdId !== hid) return err('unauthorized', 'You do not have permission to read this calendar');
        }
        allowed = new Set(q.value.calendarIds);
      } else {
        allowed = new Set(householdCalendars(hid).map((r) => r.calendar.id));
      }
      const out = [...events.values()]
        .map((r) => r.event)
        .filter((e) => e.householdId === hid && allowed.has(e.calendarId))
        .filter((e) => q.value.includeDeleted || !e.deletedAt)
        .filter((e) => overlapsWindow(e, q.value.window))
        .map((e) => clone(e));
      return ok(out);
    },

    createEvent(token, rawDraft, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const meta = parseWriteMeta(rawMeta);
      if (!meta.ok) return meta;
      const draft = parseEventDraft(rawDraft);
      if (!draft.ok) return draft;
      return idempotent(actor.value, meta.value.operationId, { method: 'createEvent', draft: draft.value }, () => {
        const tx = new Tx();
        const r = opCreate(tx, actor.value, draft.value, clock());
        if (r.ok) tx.commit(actor.value.household);
        return r;
      });
    },

    updateEvent(token, rawId, rawPatch, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const id = parseEventId(rawId);
      if (!id.ok) return id;
      const meta = parseRevisionedMeta(rawMeta);
      if (!meta.ok) return meta;
      const patch = checkPatchShape(rawPatch);
      if (!patch.ok) return patch;
      const request = { method: 'updateEvent', id: id.value, patch: patch.value, expectedRevision: meta.value.expectedRevision };
      return idempotent(actor.value, meta.value.operationId, request, () => {
        const tx = new Tx();
        const r = opUpdate(tx, actor.value, id.value, patch.value, meta.value.expectedRevision, clock());
        if (r.ok) tx.commit(actor.value.household);
        return r;
      });
    },

    deleteEvent(token, rawId, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const id = parseEventId(rawId);
      if (!id.ok) return id;
      const meta = parseRevisionedMeta(rawMeta);
      if (!meta.ok) return meta;
      const request = { method: 'deleteEvent', id: id.value, expectedRevision: meta.value.expectedRevision };
      return idempotent(actor.value, meta.value.operationId, request, () => {
        const tx = new Tx();
        const r = opDelete(tx, actor.value, id.value, meta.value.expectedRevision, clock());
        if (r.ok) tx.commit(actor.value.household);
        return r;
      });
    },

    applyBatch(token, rawBatch, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const meta = parseWriteMeta(rawMeta);
      if (!meta.ok) return meta;
      const batch = parseWriteBatch(rawBatch);
      if (!batch.ok) return batch;
      return idempotent<BatchResult>(actor.value, meta.value.operationId, { method: 'applyBatch', batch: batch.value }, () => {
        const tx = new Tx();
        const now = clock();
        const results: CalendarEvent[] = [];
        for (let i = 0; i < batch.value.operations.length; i++) {
          const op = batch.value.operations[i]!;
          const r =
            op.op === 'create'
              ? opCreate(tx, actor.value, op.draft, now)
              : op.op === 'update'
                ? opUpdate(tx, actor.value, op.id, op.patch, op.expectedRevision, now)
                : opDelete(tx, actor.value, op.id, op.expectedRevision, now);
          if (!r.ok) return { ok: false, error: prefixError(r.error, i) };
          results.push(clone(r.value));
        }
        tx.commit(actor.value.household);
        return ok({ batchId: batch.value.batchId, events: results });
      });
    },

    pullChanges(token, cursor) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      if (!isCursor(cursor)) return invalid('Cursor must be a string or null', [{ path: 'cursor', message: 'invalid_cursor' }]);
      const h = actor.value.household;
      let since = 0;
      if (cursor !== null) {
        const m = /^([0-9a-f-]{36}):(\d{1,15})$/.exec(cursor);
        if (!m || m[1] !== h.id || Number(m[2]) > h.seq) {
          return invalid('Cursor is not valid for this household; pull from the beginning', [{ path: 'cursor', message: 'invalid_cursor' }]);
        }
        since = Number(m[2]);
      }
      const changedEvents = [...events.values()]
        .filter((r) => r.event.householdId === h.id && r.seq > since)
        .sort((a, b) => a.seq - b.seq)
        .map((r) => clone(r.event));
      const changedCalendars = householdCalendars(h.id)
        .filter((r) => r.seq > since)
        .sort((a, b) => a.seq - b.seq)
        .map((r) => clone(r.calendar));
      const set: ChangeSet = { cursor: `${h.id}:${h.seq}`, events: changedEvents, calendars: changedCalendars };
      return ok(set);
    },

    createHousehold(token, input) {
      const who = identify(token);
      if (!who.ok) return who;
      if (activeMembership(who.value.id)) return invalid('You are already in a household', [{ path: 'household', message: 'already_member' }]);
      if (!isPlainObject(input)) return invalid('Household details are required');
      const extra = Object.keys(input).filter((k) => !['name', 'workCalendar', 'familyCalendar'].includes(k));
      if (extra.length > 0) return invalid('Household details contain unrecognized keys', extra.map((k) => ({ path: k, message: 'Unrecognized key' })));
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (name.length < 1 || name.length > 60) return invalid('Household name must be 1-60 characters', [{ path: 'name', message: 'Invalid length' }]);
      const work = parseCalendarSetup(input.workCalendar, 'workCalendar');
      if (!work.ok) return work;
      const family = parseCalendarSetup(input.familyCalendar, 'familyCalendar');
      if (!family.ok) return family;
      const now = clock();
      const household: HouseholdRow = { id: newId(), name, createdAt: now, status: 'pending', members: [{ userId: who.value.id, joinedAt: now, revokedAt: null }], seq: 0 };
      households.set(household.id, household);
      const base = { householdId: household.id, revision: 1, createdAt: now, updatedAt: now };
      addCalendar(household, { ...base, id: newId(), kind: 'work', ownerId: who.value.id, name: work.value.name, color: work.value.color });
      addCalendar(household, { ...base, id: newId(), kind: 'family', ownerId: null, name: family.value.name, color: family.value.color });
      return ok(accountInfo(who.value));
    },

    createInvite(token, input) {
      const who = identify(token);
      if (!who.ok) return who;
      const household = activeMembership(who.value.id);
      if (!household) return authFail('not_a_member', 'Create a household first');
      if (household.status !== 'pending' || household.members.length >= 2) {
        return inviteFail('household_not_pending', 'This household already has two members');
      }
      let ttl = DEFAULT_INVITE_TTL_MINUTES;
      if (input !== undefined) {
        if (!isPlainObject(input) || Object.keys(input).some((k) => k !== 'ttlMinutes')) return invalid('Invite options contain unrecognized keys');
        if (input.ttlMinutes !== undefined) {
          const t = input.ttlMinutes;
          if (typeof t !== 'number' || !Number.isInteger(t) || t < MIN_INVITE_TTL_MINUTES || t > MAX_INVITE_TTL_MINUTES) {
            return invalid(`ttlMinutes must be ${MIN_INVITE_TTL_MINUTES}-${MAX_INVITE_TTL_MINUTES}`, [{ path: 'ttlMinutes', message: 'Out of range' }]);
          }
          ttl = t;
        }
      }
      const now = clock();
      // At most one live invite per household: issuing a new one revokes the old.
      for (const inv of invites.values()) {
        if (inv.householdId === household.id && !inv.usedAt && !inv.revokedAt) inv.revokedAt = now;
      }
      const code = randomSecret(16);
      const expiresAt = new Date(Date.parse(now) + ttl * 60_000).toISOString();
      invites.set(code, { householdId: household.id, createdBy: who.value.id, createdAt: now, expiresAt, usedAt: null, usedBy: null, revokedAt: null });
      const ticket: InviteTicket = { code, expiresAt };
      return ok(ticket);
    },

    acceptInvite(token, input) {
      const who = identify(token);
      if (!who.ok) return who;
      if (!isPlainObject(input)) return invalid('Invite details are required');
      const extra = Object.keys(input).filter((k) => k !== 'code' && k !== 'workCalendar');
      if (extra.length > 0) return invalid('Invite details contain unrecognized keys', extra.map((k) => ({ path: k, message: 'Unrecognized key' })));
      if (typeof input.code !== 'string' || input.code.length < 1 || input.code.length > 200) return invalid('Invite code is required', [{ path: 'code', message: 'Required' }]);
      const work = parseCalendarSetup(input.workCalendar, 'workCalendar');
      if (!work.ok) return work;
      const invite = invites.get(input.code);
      if (!invite) return inviteFail('invite_not_found', 'This invite code is not valid');
      if (invite.revokedAt) return inviteFail('invite_revoked', 'This invite was cancelled; ask for a new one');
      if (invite.usedAt) return inviteFail('invite_used', 'This invite has already been used');
      const now = clock();
      if (Date.parse(now) >= Date.parse(invite.expiresAt)) return inviteFail('invite_expired', 'This invite has expired; ask for a new one');
      if (invite.createdBy === who.value.id) return inviteFail('self_invite', 'You cannot accept your own invite');
      if (activeMembership(who.value.id)) return inviteFail('already_member', 'You are already in a household');
      const household = households.get(invite.householdId);
      if (!household || household.members.length >= 2) return inviteFail('household_full', 'This household already has two members');
      if (household.status !== 'pending' || household.members.every((m) => m.revokedAt !== null)) {
        return inviteFail('household_not_pending', 'This household is no longer accepting members');
      }
      household.members.push({ userId: who.value.id, joinedAt: now, revokedAt: null });
      household.status = 'active';
      invite.usedAt = now;
      invite.usedBy = who.value.id;
      addCalendar(household, {
        id: newId(),
        householdId: household.id,
        kind: 'work',
        ownerId: who.value.id,
        name: work.value.name,
        color: work.value.color,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      });
      notify(household.id);
      return ok(sessionFor({ user: who.value, household }));
    },

    revokeInvite(token, input) {
      const who = identify(token);
      if (!who.ok) return who;
      if (!isPlainObject(input) || typeof input.code !== 'string' || Object.keys(input).some((k) => k !== 'code')) return invalid('Invite code is required');
      const household = activeMembership(who.value.id);
      const invite = invites.get(input.code);
      if (!invite || !household || invite.householdId !== household.id) return inviteFail('invite_not_found', 'This invite code is not valid');
      if (invite.usedAt) return inviteFail('invite_used', 'This invite has already been used');
      invite.revokedAt ??= clock();
      return ok(null);
    },

    leaveHousehold(token) {
      const who = identify(token);
      if (!who.ok) return who;
      const household = activeMembership(who.value.id);
      if (!household) return authFail('not_a_member', 'You are not a member of a household');
      const now = clock();
      household.members.find((m) => m.userId === who.value.id)!.revokedAt = now;
      for (const inv of invites.values()) if (inv.householdId === household.id && !inv.usedAt) inv.revokedAt ??= now;
      notify(household.id);
      return ok(null);
    },

    removePartner(token) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const partner = actor.value.household.members.find((m) => m.userId !== actor.value.user.id && m.revokedAt === null);
      if (!partner) return err('not_found', 'There is no partner to remove');
      partner.revokedAt = clock();
      notify(actor.value.household.id);
      return ok(null);
    },

    signOut(token) {
      const t = typeof token === 'string' ? tokens.get(token) : undefined;
      if (!t || t.revoked) return authFail('invalid_token', 'Sign in again');
      t.revoked = true;
      return ok(null);
    },
  };
  return api;
}
