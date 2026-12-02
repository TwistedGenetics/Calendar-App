// The ONE authorisation and domain core, shared by the in-process backend
// (createMemoryBackend, memory store) and the self-hosted server (node:sqlite
// store), so their behaviour cannot drift. Rules (same as backend/migrations):
//  - identity comes only from the session token (stored as a SHA-256 hash, with
//    expiry and revocation); requests never carry roles or user IDs
//  - membership and calendar ownership are looked up here (AUTHZ_MATRIX)
//  - inputs are parsed with the contract's strict validators; server-managed fields are set here
//  - optimistic concurrency on every update/delete/restore (no silent last-write-wins)
//  - per-user operation-ID log makes retries idempotent
//  - per-household monotonic change sequence (the cursor) orders the feed; clocks never do
//  - every operation is one store transaction (batches are all or nothing)
// Browser-safe (no Node built-ins).
import {
  PASSWORD_MIN_LENGTH,
  err,
  hexColorSchema,
  ok,
  parseCalendar,
  parseCalendarEvent,
  parseEventDraft,
} from '@synclife/contracts';
import type {
  AuthSession,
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
import { materializeCreate, materializeDelete, materializeRestore, materializeUpdate, overlapsWindow } from '../events';
import { clone, isPlainObject, isUuid, randomSecret, randomUuid, stableStringify, systemClock } from '../util';
import {
  checkPatchShape,
  invalid,
  isCursor,
  parseCalendarPatch,
  parseEventId,
  parseEventQuery,
  parseRevisionedMeta,
  parseWriteBatch,
  parseWriteMeta,
} from '../validation';
import type { WirePatch } from '../validation';
import type {
  AccountInfo,
  AuthFailureReason,
  AuthGrant,
  BackendSeed,
  CalendarSetup,
  HouseholdBackup,
  InviteFailureReason,
  InviteTicket,
  RestoreSummary,
  SeedUser,
  SyncCore,
  SyncCoreOptions,
} from '../backend/types';
import { base64Url, createPbkdf2Hasher, newInviteCode, newSessionToken, normalizeInviteCode, randomBytes, sha256Hex } from './crypto';
import { DEFAULT_SESSION_POLICY, checkSessionPolicy, createProofReplayCache, jwkThumbprint, parsePublicJwk, verifyRefreshProof } from './sessions';
import type { PublicJwk, SessionPolicy } from './sessions';
import type { HouseholdRow, MemberRow, SessionFamilyRow, UserRow } from './store';

const DEFAULT_INVITE_TTL_MINUTES = 24 * 60;
const MIN_INVITE_TTL_MINUTES = 5;
const MAX_INVITE_TTL_MINUTES = 7 * 24 * 60;
/** Lifetime of tokens made by auth.issueToken (seeds, tests, the demo backdoor) and of access tokens when sessionTtlMinutes is set. */
const DEFAULT_SESSION_TTL_MINUTES = 30 * 24 * 60;
/** ADR-021: deleted events stay restorable this long by default; configurable within the bounds. */
export const DEFAULT_DELETED_EVENT_RETENTION_DAYS = 30;
export const DELETED_EVENT_RETENTION_BOUNDS = [7, 365] as const;
/** ADR-020: the refresh endpoint's path (proofs are bound to it). */
export const REFRESH_PATH = '/v1/auth/refresh';
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const newRefreshToken = (): string => `slr_${base64Url(randomBytes(32))}`;
const REFRESH_TOKEN = /^slr_[A-Za-z0-9_-]{43}$/;
const DEFAULT_PAGE_SIZE = 500;
const MAX_PASSWORD_LENGTH = 256;
const DEFAULT_FAMILY: CalendarSetup = { name: 'Family', color: '#32B99B' };

interface Actor {
  user: UserRow;
  household: HouseholdRow;
  members: MemberRow[];
}

const authFail = (reason: AuthFailureReason, message: string): Result<never> =>
  err('unauthorized', message, { reason, issues: [{ path: 'auth', message: reason }] });
const inviteFail = (reason: InviteFailureReason, message: string): Result<never> =>
  err('unauthorized', message, { reason, issues: [{ path: 'invite', message: reason }] });
const forbidden = (message = 'You do not have permission to change this calendar'): Result<never> => err('unauthorized', message, { reason: 'forbidden' });
const conflict = (message: string, current: unknown, reason = 'revision_mismatch'): Result<never> => err('conflict', message, { current: clone(current), reason });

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

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,189}\.[^\s@]{1,63}$/;

function initialsOf(displayName: string): string {
  const words = displayName.split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((w) => [...w][0]!.toUpperCase());
  return letters.join('').slice(0, 4) || '?';
}

/** Thrown inside a store transaction to roll it back with a failed Result. */
class Abort {
  constructor(readonly result: Result<never>) {}
}

export function createSyncCore(options: SyncCoreOptions): SyncCore {
  const store = options.store;
  const clock = options.clock ?? systemClock;
  const newId = options.newId ?? randomUuid;
  const sha256 = options.sha256 ?? sha256Hex;
  const hasher = options.passwordHasher ?? createPbkdf2Hasher();
  const sessionTtlMs = (options.sessionTtlMinutes ?? DEFAULT_SESSION_TTL_MINUTES) * 60_000;
  // ADR-020: session policy (lifetimes are an owner decision; refused if out of bounds).
  const policy: SessionPolicy = { ...DEFAULT_SESSION_POLICY, ...options.sessions };
  const policyErrors = checkSessionPolicy(policy);
  if (policyErrors.length > 0) throw new Error(`Session policy: ${policyErrors.join('; ')}`);
  const accessTtlMs = options.sessionTtlMinutes !== undefined ? sessionTtlMs : policy.accessTtlMinutes * 60_000;
  const proofReplay = createProofReplayCache();
  // ADR-021: deleted-event retention.
  const retentionDays = options.deletedEventRetentionDays ?? DEFAULT_DELETED_EVENT_RETENTION_DAYS;
  if (!Number.isInteger(retentionDays) || retentionDays < DELETED_EVENT_RETENTION_BOUNDS[0] || retentionDays > DELETED_EVENT_RETENTION_BOUNDS[1]) {
    throw new Error(`Deleted-event retention must be a whole number of days from ${DELETED_EVENT_RETENTION_BOUNDS[0]} to ${DELETED_EVENT_RETENTION_BOUNDS[1]}`);
  }
  const pageSize = Math.max(1, options.pageSize ?? DEFAULT_PAGE_SIZE);
  const maxBackupEvents = options.maxBackupEvents ?? 20_000;
  const opRetentionMs = (options.operationLogRetentionDays ?? 30) * 86_400_000;
  const listeners = new Set<(householdId: HouseholdId) => void>();
  let changed = new Set<HouseholdId>();
  /** Events written by the running operation; flushed at the end, so a batch gives each touched event one feed entry. */
  let staged: { household: HouseholdRow; events: Map<EventId, CalendarEvent> } | null = null;
  let dummyHash: Promise<string> | null = null;

  const later = (ms: number): Instant => new Date(Date.parse(clock()) + ms).toISOString();

  /** Hash used for unknown e-mail addresses. A failed attempt (for example a busy hasher) is not cached. */
  function dummy(): Promise<string> {
    if (!dummyHash) {
      const pending = hasher.hash(randomSecret(16));
      dummyHash = pending;
      pending.catch(() => {
        if (dummyHash === pending) dummyHash = null;
      });
    }
    return dummyHash;
  }

  // ---- transactions and notifications --------------------------------------------

  function atomic<T>(fn: () => Result<T>): Result<T> {
    changed = new Set();
    staged = null;
    try {
      const r = store.transaction(() => {
        const out = fn();
        if (!out.ok) throw new Abort(out);
        if (staged) for (const event of staged.events.values()) store.putEvent({ event, seq: bump(staged.household) });
        staged = null;
        return out;
      });
      const notify = changed;
      changed = new Set();
      if (notify.size > 0) {
        queueMicrotask(() => {
          for (const h of notify) for (const l of [...listeners]) l(h);
        });
      }
      return r;
    } catch (e) {
      changed = new Set();
      staged = null;
      if (e instanceof Abort) return e.result;
      throw e;
    }
  }

  /** Next change-feed position for the household (written back immediately; rolled back with the transaction). */
  function bump(household: HouseholdRow): number {
    household.seq += 1;
    store.updateHousehold(household);
    changed.add(household.id);
    return household.seq;
  }

  // ---- identity and membership -------------------------------------------------

  function identify(token: unknown): Result<{ user: UserRow; expiresAt: Instant }> {
    if (typeof token !== 'string' || token.length < 8 || token.length > 200) return authFail('invalid_token', 'Sign in again');
    const session = store.getSession(sha256(token));
    if (!session || session.revokedAt !== null || Date.parse(session.expiresAt) <= Date.parse(clock())) return authFail('invalid_token', 'Sign in again');
    const user = store.getUser(session.userId);
    return user ? ok({ user, expiresAt: session.expiresAt }) : authFail('invalid_token', 'Sign in again');
  }

  function activeMembership(userId: UserId): HouseholdRow | null {
    const m = store.listMembershipsOfUser(userId).find((x) => x.revokedAt === null);
    return m ? (store.getHousehold(m.householdId) ?? null) : null;
  }

  function requireMember(token: unknown, allowPending = false): Result<Actor> {
    const who = identify(token);
    if (!who.ok) return who;
    const user = who.value.user;
    const household = activeMembership(user.id);
    if (!household) {
      return store.listMembershipsOfUser(user.id).length > 0
        ? authFail('membership_revoked', 'Your access to this household has been removed')
        : authFail('not_a_member', 'You are not a member of a household');
    }
    if (household.status !== 'active' && !allowPending) return authFail('household_not_paired', 'Your household is waiting for your partner to join');
    return ok({ user, household, members: store.listMembers(household.id) });
  }

  function canWriteCalendar(actor: Actor, calendar: Calendar): boolean {
    if (calendar.householdId !== actor.household.id) return false;
    return calendar.kind === 'family' || calendar.ownerId === actor.user.id;
  }

  function accountInfo(user: UserRow): AccountInfo {
    const h = activeMembership(user.id);
    const members = h ? store.listMembers(h.id) : [];
    const partner = members.find((m) => m.userId !== user.id && m.revokedAt === null);
    return {
      userId: user.id,
      displayName: user.displayName,
      initials: user.initials,
      householdId: h?.id ?? null,
      partnerName: partner ? (store.getUser(partner.userId)?.displayName ?? null) : null,
      household: h ? { id: h.id, name: h.name, status: h.status, memberCount: members.length } : null,
    };
  }

  function sessionFor(actor: Actor): Session {
    const members = actor.members.map((m): Member => {
      const u = store.getUser(m.userId);
      return { userId: m.userId, householdId: actor.household.id, displayName: u?.displayName ?? 'Partner', initials: u?.initials ?? '?' };
    });
    return { userId: actor.user.id, householdId: actor.household.id, members: [members[0]!, members[1]!], retention: { deletedEventDays: retentionDays } };
  }

  /** A bearer token without refresh (auth.issueToken: seeds, tests, the demo). */
  function issueSession(userId: UserId): AuthGrant {
    const token = newSessionToken();
    const now = clock();
    const expiresAt = later(sessionTtlMs);
    store.insertSession({ tokenHash: sha256(token), userId, createdAt: now, expiresAt, revokedAt: null, familyId: null });
    const session: AuthSession = { userId, expiresAt };
    return { token, session };
  }

  const minInstant = (a: Instant, b: Instant): Instant => (Date.parse(a) <= Date.parse(b) ? a : b);

  /** A short-lived access token, in a family when there is one; never outlives the family. */
  function issueAccess(userId: UserId, family: SessionFamilyRow | null): { token: string; expiresAt: Instant } {
    const token = newSessionToken();
    const expiresAt = family ? minInstant(later(accessTtlMs), family.absoluteExpiresAt) : later(accessTtlMs);
    store.insertSession({ tokenHash: sha256(token), userId, createdAt: clock(), expiresAt, revokedAt: null, familyId: family?.id ?? null });
    return { token, expiresAt };
  }

  /**
   * ADR-020 sign-in grant. With a device key: a session family bound to it, a short
   * access token and a single-use refresh token. Without one: an access token only.
   * Runs inside a transaction.
   */
  function grantSession(userId: UserId, persistRequested: boolean, thumbprint: string | null): AuthGrant {
    const now = clock();
    if (thumbprint === null) {
      const access = issueAccess(userId, null);
      return { token: access.token, session: { userId, expiresAt: access.expiresAt, persistent: false }, serverTime: now };
    }
    const persistent = persistRequested;
    const absolute = later(persistent ? policy.persistentAbsoluteDays * DAY_MS : policy.sessionAbsoluteHours * HOUR_MS);
    const idle = minInstant(later(persistent ? policy.persistentIdleDays * DAY_MS : policy.sessionIdleHours * HOUR_MS), absolute);
    const family: SessionFamilyRow = {
      id: newId(),
      userId,
      createdAt: now,
      lastUsedAt: now,
      idleExpiresAt: idle,
      absoluteExpiresAt: absolute,
      persistent,
      deviceKeyThumbprint: thumbprint,
      revokedAt: null,
      revokedReason: null,
    };
    store.insertFamily(family);
    const refresh = newRefreshToken();
    store.insertRefreshToken({ tokenHash: sha256(refresh), familyId: family.id, generation: 1, createdAt: now, usedAt: null });
    const access = issueAccess(userId, family);
    return {
      token: access.token,
      session: { userId, expiresAt: access.expiresAt, persistent, renewableUntil: idle },
      refresh: { token: refresh, renewableUntil: idle, persistent },
      serverTime: now,
    };
  }

  /** Ends a family: its refresh tokens stop working; its access tokens too, unless the membership change itself must still be reported. */
  function revokeFamily(family: SessionFamilyRow, reason: string, now: Instant): void {
    if (family.revokedAt !== null) return;
    store.updateFamily({ ...family, revokedAt: now, revokedReason: reason });
    if (reason !== 'membership_revoked') store.revokeFamilySessions(family.id, now);
  }

  /** Sign-in input: e-mail and password plus the v0.3 options. */
  async function sessionOptions(input: Record<string, unknown>): Promise<Result<{ persist: boolean; thumbprint: string | null }>> {
    if (input.persist !== undefined && typeof input.persist !== 'boolean') return invalid('persist must be true or false', [{ path: 'persist', message: 'Expected boolean' }]);
    let thumbprint: string | null = null;
    if (input.deviceKey !== undefined) {
      const jwk: PublicJwk | null = parsePublicJwk(input.deviceKey);
      if (!jwk) return invalid('deviceKey must be a public P-256 key (JWK)', [{ path: 'deviceKey', message: 'Expected a public EC P-256 JWK' }]);
      thumbprint = await jwkThumbprint(jwk);
    }
    return ok({ persist: input.persist === true, thumbprint });
  }

  // ---- event operations (run inside a transaction) ----------------------------------

  /** Reads through the running operation's staged writes. */
  function readEvent(id: EventId): CalendarEvent | undefined {
    return staged?.events.get(id) ?? store.getEvent(id)?.event;
  }

  function checkSeries(link: RecurrenceLink | undefined, calendarId: CalendarId, selfId: EventId): Result<null> {
    if (!link) return ok(null);
    const series = readEvent(link.seriesId);
    if (!series || series.calendarId !== calendarId || series.id === selfId) {
      return invalid('recurrenceOf must reference a series in the same calendar', [{ path: 'recurrenceOf.seriesId', message: 'Unknown series' }]);
    }
    return ok(null);
  }

  function put(actor: Actor, event: CalendarEvent): void {
    staged ??= { household: actor.household, events: new Map() };
    staged.events.set(event.id, clone(event));
  }

  function opCreate(actor: Actor, draft: EventDraft, now: Instant): Result<CalendarEvent> {
    const row = store.getCalendar(draft.calendarId);
    if (!row) return err('not_found', 'Calendar not found');
    if (!canWriteCalendar(actor, row.calendar)) return forbidden();
    const existing = readEvent(draft.id);
    // ADR-021: never resurrect a purged event (for example a create replayed after its log entry expired).
    if (!existing && store.getPurgedEvent(draft.id)) return invalid('Event ID is already in use', [{ path: 'id', message: 'In use' }], 'id_in_use');
    if (existing) {
      // Same household: the caller may see it, so report a conflict with the current state.
      // Another household: never disclose anything about it.
      return existing.householdId === actor.household.id
        ? conflict('An event with this ID already exists', existing, 'id_in_use')
        : invalid('Event ID is already in use', [{ path: 'id', message: 'In use' }], 'id_in_use');
    }
    const series = checkSeries(draft.recurrenceOf, draft.calendarId, draft.id);
    if (!series.ok) return series;
    const created = materializeCreate(draft, { householdId: actor.household.id, userId: actor.user.id, now });
    if (!created.ok) return created;
    put(actor, created.value);
    return ok(created.value);
  }

  /** ADR-021: a purged event's tombstone is gone; say so instead of "not found". */
  function purgedFail(actor: Actor, id: EventId): Result<never> | null {
    const p = store.getPurgedEvent(id);
    if (!p || p.householdId !== actor.household.id) return null;
    return err('not_found', `This event was deleted more than ${retentionDays} days ago and can no longer be restored`, { reason: 'restore_expired' });
  }

  function writableEvent(actor: Actor, id: EventId): Result<CalendarEvent> {
    const current = readEvent(id);
    if (!current) return purgedFail(actor, id) ?? err('not_found', 'Event not found');
    if (current.householdId !== actor.household.id) return forbidden('You do not have permission to change this event');
    const row = store.getCalendar(current.calendarId);
    if (!row || !canWriteCalendar(actor, row.calendar)) return forbidden('You do not have permission to change this event');
    return ok(current);
  }

  function opUpdate(actor: Actor, id: EventId, patch: WirePatch, expectedRevision: number, now: Instant): Result<CalendarEvent> {
    const target = writableEvent(actor, id);
    if (!target.ok) return target;
    const current = target.value;
    // v0.2: an update never revives a tombstone; restore is explicit.
    if (current.deletedAt) return conflict('This event was deleted; restore it first', current, 'event_deleted');
    if (current.revision !== expectedRevision) return conflict('This event was changed by someone else', current);
    const updated = materializeUpdate(current, patch, { userId: actor.user.id, now });
    if (!updated.ok) return updated;
    const series = checkSeries(updated.value.recurrenceOf, updated.value.calendarId, id);
    if (!series.ok) return series;
    put(actor, updated.value);
    return ok(updated.value);
  }

  function opDelete(actor: Actor, id: EventId, expectedRevision: number, now: Instant): Result<CalendarEvent> {
    const target = writableEvent(actor, id);
    if (!target.ok) return target;
    const current = target.value;
    // Deleting is idempotent: an existing tombstone is returned unchanged (nothing is lost).
    if (current.deletedAt) return ok(clone(current));
    if (current.revision !== expectedRevision) return conflict('This event was changed by someone else', current);
    const tombstone = materializeDelete(current, { userId: actor.user.id, now });
    put(actor, tombstone);
    return ok(tombstone);
  }

  function opRestore(actor: Actor, id: EventId, expectedRevision: number, now: Instant): Result<CalendarEvent> {
    const target = writableEvent(actor, id);
    if (!target.ok) return target;
    const current = target.value;
    if (!current.deletedAt) return conflict('This event is not deleted', current, 'not_deleted');
    if (current.revision !== expectedRevision) return conflict('This event was changed by someone else', current);
    const restored = materializeRestore(current, { userId: actor.user.id, now });
    if (!restored.ok) return restored;
    put(actor, restored.value);
    return ok(restored.value);
  }

  /** Runs `run` once per (user, operation ID); a replay returns the stored result, a different request is refused. */
  function idempotent<T>(actor: Actor, operationId: string, request: unknown, run: () => Result<T>): Result<T> {
    return atomic(() => {
      const fingerprint = sha256(stableStringify(request));
      const prior = store.getOperation(actor.user.id, operationId);
      if (prior) {
        return prior.fingerprint === fingerprint
          ? ok(JSON.parse(prior.result) as T)
          : invalid('This operation ID was already used for a different request', [{ path: 'operationId', message: 'Reused' }], 'operation_id_reused');
      }
      const result = run();
      if (result.ok) store.insertOperation({ userId: actor.user.id, operationId, fingerprint, result: JSON.stringify(result.value), createdAt: clock() });
      return result;
    });
  }

  // ---- change feed --------------------------------------------------------------

  function parseCursor(cursor: string, householdId: HouseholdId, seq: number): number | null {
    const m = /^([0-9a-f-]{36}):(\d{1,15})$/.exec(cursor);
    if (!m || m[1] !== householdId || Number(m[2]) > seq) return null;
    return Number(m[2]);
  }

  function pull(token: unknown, cursor: unknown, limit: number): Result<ChangeSet> {
    const actor = requireMember(token);
    if (!actor.ok) return actor;
    if (!isCursor(cursor)) return invalid('Cursor must be a string or null', [{ path: 'cursor', message: 'invalid_cursor' }], 'invalid_cursor');
    const h = actor.value.household;
    let since = 0;
    if (cursor !== null) {
      const parsed = parseCursor(cursor, h.id, h.seq);
      if (parsed === null) return invalid('Cursor is not valid for this household; pull from the beginning', [{ path: 'cursor', message: 'invalid_cursor' }], 'invalid_cursor');
      // ADR-021: tombstones after this cursor may have been purged; only a full pull is safe.
      if (parsed < (h.purgedSeq ?? 0)) return invalid('Changes this old are no longer kept; pull from the beginning', [{ path: 'cursor', message: 'cursor_expired' }], 'cursor_expired');
      since = parsed;
    }
    // Both lists share the household sequence: merge them and cut at `limit` rows.
    const evs = store.eventsSince(h.id, since, limit + 1).map((r) => ({ seq: r.seq, event: r.event }));
    const cals = store.calendarsSince(h.id, since, limit + 1).map((r) => ({ seq: r.seq, calendar: r.calendar }));
    const merged = [...evs, ...cals].sort((a, b) => a.seq - b.seq);
    const page = merged.slice(0, limit);
    const hasMore = merged.length > limit;
    const set: ChangeSet = {
      cursor: `${h.id}:${hasMore ? page[page.length - 1]!.seq : h.seq}`,
      events: page.filter((r): r is { seq: number; event: CalendarEvent } => 'event' in r).map((r) => r.event),
      calendars: page.filter((r): r is { seq: number; calendar: Calendar } => 'calendar' in r).map((r) => r.calendar),
    };
    if (hasMore) set.hasMore = true;
    return ok(set);
  }

  // ---- backups --------------------------------------------------------------------

  function parseBackup(value: unknown, actor: Actor): Result<HouseholdBackup> {
    if (!isPlainObject(value)) return invalid('Backup must be an object');
    const allowed = ['format', 'version', 'exportedAt', 'exportedBy', 'household', 'members', 'calendars', 'events'];
    const extra = Object.keys(value).filter((k) => !allowed.includes(k));
    if (extra.length > 0) return invalid('Backup contains unrecognized keys', extra.map((k) => ({ path: k, message: 'Unrecognized key' })));
    if (value.format !== 'synclife.household-backup' || value.version !== 1) return invalid('Not a SYNC LIFE household backup (format/version)', undefined, 'backup_format');
    const h = value.household;
    if (!isPlainObject(h) || h.id !== actor.household.id) return invalid('This backup belongs to a different household', [{ path: 'household.id', message: 'Mismatch' }], 'backup_other_household');
    if (!Array.isArray(value.calendars) || !Array.isArray(value.events) || !Array.isArray(value.members)) return invalid('Backup lists are missing');
    if (value.events.length > maxBackupEvents) return invalid(`A backup may hold at most ${maxBackupEvents} events`);
    const calendars: Calendar[] = [];
    for (let i = 0; i < value.calendars.length; i++) {
      const c = parseCalendar(value.calendars[i]);
      if (!c.ok) return invalid('Invalid calendar in backup', (c.error.issues ?? []).map((x) => ({ ...x, path: `calendars.${i}.${x.path}` })));
      if (c.value.householdId !== actor.household.id) return invalid('Backup calendar belongs to a different household', [{ path: `calendars.${i}`, message: 'Mismatch' }]);
      calendars.push(c.value);
    }
    const ids = new Set(calendars.map((c) => c.id));
    const events: CalendarEvent[] = [];
    const seen = new Set<EventId>();
    for (let i = 0; i < value.events.length; i++) {
      const e = parseCalendarEvent(value.events[i]);
      if (!e.ok) return invalid('Invalid event in backup', (e.error.issues ?? []).map((x) => ({ ...x, path: `events.${i}.${x.path}` })));
      if (e.value.householdId !== actor.household.id || !ids.has(e.value.calendarId)) {
        return invalid('Backup event does not belong to this household’s calendars', [{ path: `events.${i}`, message: 'Mismatch' }]);
      }
      if (seen.has(e.value.id)) return invalid('Backup lists an event twice', [{ path: `events.${i}.id`, message: 'Duplicate' }]);
      seen.add(e.value.id);
      events.push(e.value);
    }
    return ok({
      format: 'synclife.household-backup',
      version: 1,
      exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt : '',
      exportedBy: typeof value.exportedBy === 'string' ? value.exportedBy : '',
      household: { id: actor.household.id, name: typeof h.name === 'string' ? h.name : '', createdAt: typeof h.createdAt === 'string' ? h.createdAt : '' },
      members: [],
      calendars,
      events,
    });
  }

  const CONTENT_KEYS = ['title', 'kind', 'location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence', 'recurrenceOf', 'source', 'leaveCoversWork', 'zone', 'timing', 'start', 'end', 'startDate', 'endDate'];
  const content = (e: CalendarEvent): string => {
    const r = e as unknown as Record<string, unknown>;
    return stableStringify(Object.fromEntries(CONTENT_KEYS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]])));
  };

  // ---- seed --------------------------------------------------------------------

  function load(seed: BackendSeed): void {
    store.transaction(() => {
      const now = clock();
      for (const u of seed.users) store.insertUser({ id: u.id, email: null, displayName: u.displayName, initials: u.initials, passwordHash: null, createdAt: now });
      const hs = new Map<HouseholdId, HouseholdRow>();
      for (const h of seed.households) {
        if (h.memberIds.length < 1 || h.memberIds.length > 2) throw new Error(`Seed household ${h.id} must have one or two members`);
        const row: HouseholdRow = { id: h.id, name: h.name, createdAt: h.createdAt, status: h.memberIds.length === 2 ? 'active' : 'pending', seq: 0 };
        store.insertHousehold(row);
        hs.set(h.id, row);
        for (const userId of h.memberIds) store.insertMember({ householdId: h.id, userId, joinedAt: h.createdAt, revokedAt: null });
      }
      for (const c of seed.calendars) {
        const parsed = parseCalendar(c);
        if (!parsed.ok) throw new Error(`Seed calendar ${c.id} is invalid`);
        const h = hs.get(c.householdId);
        if (!h) throw new Error(`Seed calendar ${c.id} has no household`);
        if (c.kind === 'work' && !store.listMembers(h.id).some((m) => m.userId === c.ownerId)) throw new Error(`Seed calendar ${c.id} owner is not a member`);
        store.putCalendar({ calendar: parsed.value, seq: bump(h) });
      }
      for (const h of hs.values()) {
        const cals = store.listCalendars(h.id).map((r) => r.calendar);
        const work = cals.filter((c) => c.kind === 'work');
        const owners = new Set(work.map((c) => c.ownerId));
        const expected = store.listMembers(h.id).length;
        if (work.length !== expected || owners.size !== expected || cals.filter((c) => c.kind === 'family').length !== 1) {
          throw new Error(`Seed household ${h.id} must have one work calendar per member and exactly one family calendar`);
        }
      }
      for (const e of seed.events) {
        const parsed = parseCalendarEvent(e);
        if (!parsed.ok) throw new Error(`Seed event ${e.id} is invalid`);
        const cal = store.getCalendar(e.calendarId)?.calendar;
        const h = hs.get(e.householdId);
        if (!cal || !h || cal.householdId !== e.householdId) throw new Error(`Seed event ${e.id} has an inconsistent calendar/household`);
        store.putEvent({ event: parsed.value, seq: bump(h) });
      }
      for (const inv of seed.invites ?? []) {
        const code = normalizeInviteCode(inv.code) ?? inv.code;
        store.insertInvite({ codeHash: sha256(code), householdId: inv.householdId, createdBy: inv.createdBy, createdAt: now, expiresAt: inv.expiresAt, usedAt: null, usedBy: null, revokedAt: null });
      }
    });
    changed = new Set();
  }

  if (options.seed) load(options.seed);

  // ---- API ---------------------------------------------------------------------

  const core: SyncCore = {
    auth: {
      registerUser(user: SeedUser) {
        if (store.getUser(user.id)) throw new Error('User already exists');
        store.transaction(() => store.insertUser({ id: user.id, email: null, displayName: user.displayName, initials: user.initials, passwordHash: null, createdAt: clock() }));
      },
      issueToken(userId) {
        if (!store.getUser(userId)) throw new Error('Unknown user');
        return store.transaction(() => issueSession(userId)).token;
      },
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    inspect: {
      event: (id) => store.getEvent(id)?.event,
      eventCount: (householdId) => store.countEvents(householdId),
      feedPosition: (householdId) => store.getHousehold(householdId)?.seq ?? 0,
      operationLogSize: () => store.countOperations(),
      calendars: (householdId) => store.listCalendars(householdId).map((r) => r.calendar),
      householdOf: (userId) => activeMembership(userId)?.id ?? null,
    },

    authenticate(token) {
      const who = identify(token);
      return who.ok ? ok({ userId: who.value.user.id, expiresAt: who.value.expiresAt }) : who;
    },

    feedPosition(token) {
      // Streams are allowed while waiting for the partner, so the first member hears when they join.
      const actor = requireMember(token, true);
      if (!actor.ok) return actor;
      const who = identify(token);
      if (!who.ok) return who;
      const h = actor.value.household;
      return ok({ householdId: h.id, cursor: `${h.id}:${h.seq}`, userId: actor.value.user.id, expiresAt: who.value.expiresAt });
    },

    cursorBehind(cursor, current) {
      if (cursor === null) return true;
      const [ch, cs] = cursor.split(':');
      const [h, s] = current.split(':');
      return ch !== h || !/^\d{1,15}$/.test(cs ?? '') || Number(cs) < Number(s);
    },

    maintenance() {
      const now = clock();
      const dayAgo = new Date(Date.parse(now) - DAY_MS).toISOString();
      return store.transaction(() => {
        const sessions = store.purgeSessions(dayAgo);
        const families = store.purgeFamilies(dayAgo);
        const operations = store.purgeOperations(new Date(Date.parse(now) - opRetentionMs).toISOString());
        // ADR-021: tombstones older than the retention period are purged; an ID-only marker remains.
        const purged = store.purgeTombstones(new Date(Date.parse(now) - retentionDays * DAY_MS).toISOString());
        const highest = new Map<HouseholdId, number>();
        for (const p of purged) {
          store.insertPurgedEvent({ id: p.id, householdId: p.householdId, purgedAt: now });
          highest.set(p.householdId, Math.max(highest.get(p.householdId) ?? 0, p.seq));
        }
        for (const [hid, seq] of highest) {
          const h = store.getHousehold(hid);
          if (h && seq > (h.purgedSeq ?? 0)) store.updateHousehold({ ...h, purgedSeq: seq });
        }
        return { sessions, families, operations, tombstones: purged.length };
      });
    },

    // ---- accounts --------------------------------------------------------------

    async signUp(input) {
      if (!isPlainObject(input)) return invalid('Account details are required');
      const extra = Object.keys(input).filter((k) => !['email', 'password', 'displayName', 'persist', 'deviceKey'].includes(k));
      if (extra.length > 0) return invalid('Account details contain unrecognized keys', extra.map((k) => ({ path: k, message: 'Unrecognized key' })));
      const options = await sessionOptions(input);
      if (!options.ok) return options;
      const issues: { path: string; message: string }[] = [];
      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      if (email.length > 254 || !EMAIL.test(email)) issues.push({ path: 'email', message: 'Enter a valid e-mail address' });
      // SL-SEC-003: bound the input before any work on it (normalising, counting, hashing).
      const raw = typeof input.password === 'string' ? input.password : '';
      const password = raw.length > MAX_PASSWORD_LENGTH * 4 ? '' : raw.normalize('NFC');
      const length = [...password].length;
      if (raw.length > MAX_PASSWORD_LENGTH * 4 || length > MAX_PASSWORD_LENGTH) issues.push({ path: 'password', message: `Use at most ${MAX_PASSWORD_LENGTH} characters` });
      else if (length < PASSWORD_MIN_LENGTH) issues.push({ path: 'password', message: `Use at least ${PASSWORD_MIN_LENGTH} characters` });
      const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
      if (displayName.length < 1 || displayName.length > 40 || CONTROL.test(displayName)) issues.push({ path: 'displayName', message: 'Use 1-40 characters' });
      if (issues.length > 0) return invalid('Check the highlighted fields', issues);
      // Hash first, so an existing e-mail does not answer measurably faster.
      const passwordHash = await hasher.hash(password);
      const refused = invalid('An account could not be created with these details', undefined, 'signup_refused');
      if (store.getUserByEmail(email)) return refused;
      try {
        return ok(
          store.transaction(() => {
            const id = newId();
            store.insertUser({ id, email, displayName, initials: initialsOf(displayName), passwordHash, createdAt: clock() });
            return grantSession(id, options.value.persist, options.value.thumbprint);
          }),
        );
      } catch {
        return refused; // lost a race for the same e-mail (unique constraint)
      }
    },

    async signIn(input) {
      const fail = authFail('invalid_credentials', 'E-mail or password is incorrect');
      if (!isPlainObject(input) || Object.keys(input).some((k) => !['email', 'password', 'persist', 'deviceKey'].includes(k))) return invalid('Sign-in details must be e-mail and password');
      if (typeof input.email !== 'string' || typeof input.password !== 'string') return invalid('Sign-in details must be e-mail and password');
      const options = await sessionOptions(input);
      if (!options.ok) return options;
      // SL-SEC-003: over-long input is refused before normalising or hashing it.
      if (input.email.length > 254 * 4 || input.password.length > MAX_PASSWORD_LENGTH * 4) return fail;
      const email = input.email.trim().toLowerCase();
      const password = input.password.normalize('NFC');
      if (email.length > 254 || [...password].length > MAX_PASSWORD_LENGTH) return fail;
      const user = store.getUserByEmail(email);
      if (!user || user.passwordHash === null) {
        // Same work as a real check, so an unknown e-mail is not faster.
        await hasher.verify(password, await dummy());
        return fail;
      }
      if (!(await hasher.verify(password, user.passwordHash))) return fail;
      let rehash: string | null = null;
      if (hasher.needsRehash?.(user.passwordHash)) {
        try {
          rehash = await hasher.hash(password);
        } catch {
          rehash = null; // best effort (for example a busy server): the next sign-in upgrades it
        }
      }
      return ok(
        store.transaction(() => {
          const fresh = store.getUser(user.id);
          if (fresh && rehash) store.updateUser({ ...fresh, passwordHash: rehash });
          return grantSession(user.id, options.value.persist, options.value.thumbprint);
        }),
      );
    },

    signOut(token, input) {
      // ADR-020: sign-out ends this device's session family (every access and refresh token in it).
      // The refresh token may be sent too, so a device whose access token expired can still sign out.
      const now = clock();
      const nowMs = Date.parse(now);
      const refreshToken = isPlainObject(input) && typeof input.refreshToken === 'string' && REFRESH_TOKEN.test(input.refreshToken) ? input.refreshToken : null;
      const s = typeof token === 'string' && token.length <= 200 ? store.getSession(sha256(token)) : undefined;
      const accessOk = !!s && s.revokedAt === null && Date.parse(s.expiresAt) > nowMs;
      const viaRefresh = refreshToken ? store.getRefreshToken(sha256(refreshToken)) : undefined;
      const family = accessOk && s!.familyId ? store.getFamily(s!.familyId) : viaRefresh ? store.getFamily(viaRefresh.familyId) : undefined;
      if (!accessOk && (!family || family.revokedAt !== null)) return authFail('invalid_token', 'Sign in again');
      store.transaction(() => {
        if (accessOk) store.updateSession({ ...s!, revokedAt: now });
        if (family) revokeFamily(family, 'signed_out', now);
      });
      return ok(null);
    },

    async refreshSession(input, context) {
      const expired = (message = 'Sign in again'): Result<never> => err('unauthorized', message, { reason: 'session_expired' });
      if (!isPlainObject(input) || Object.keys(input).some((k) => k !== 'refreshToken' && k !== 'proof')) return invalid('A refresh needs refreshToken and proof');
      if (typeof input.refreshToken !== 'string' || !REFRESH_TOKEN.test(input.refreshToken) || typeof input.proof !== 'string') return invalid('A refresh needs refreshToken and proof');
      const refreshToken = input.refreshToken;
      const hash = sha256(refreshToken);
      const known = store.getRefreshToken(hash);
      const family = known ? store.getFamily(known.familyId) : undefined;
      if (!known || !family) return expired();
      const now = clock();
      const nowMs = Date.parse(now);
      if (family.revokedAt !== null) {
        return family.revokedReason === 'membership_revoked' ? authFail('membership_revoked', 'Your access to this household has been removed') : expired();
      }
      if (nowMs >= Date.parse(family.idleExpiresAt) || nowMs >= Date.parse(family.absoluteExpiresAt)) return expired();
      const maxAgeMs = policy.proofMaxAgeSeconds * 1000;
      const maxFutureMs = policy.proofMaxFutureSeconds * 1000;
      const check = await verifyRefreshProof(input.proof, {
        thumbprint: family.deviceKeyThumbprint,
        refreshToken,
        path: typeof context?.path === 'string' ? context.path : REFRESH_PATH,
        nowMs,
        maxAgeMs,
        maxFutureMs,
      });
      if (!check.ok && check.why === 'stale') {
        // Clock skew, not theft: tell the device the server's time so it can correct and retry.
        return err('unauthorized', 'This device’s clock is off; try again', { reason: 'proof_stale', current: { serverTime: now } });
      }
      if (!check.ok) {
        // A refresh token presented without its device key (or with a forged or misbound proof): treat as stolen.
        store.transaction(() => {
          const f = store.getFamily(family.id);
          if (f) revokeFamily(f, 'device_key_mismatch', now);
        });
        return err('unauthorized', 'Sign in again on this device', { reason: 'device_key_mismatch' });
      }
      if (proofReplay.seen(`${check.thumbprint}:${check.jti}`, check.iatMs + maxAgeMs + maxFutureMs, nowMs)) {
        return err('unauthorized', 'This request was already used', { reason: 'proof_replayed' });
      }
      type Outcome = { kind: 'grant'; grant: AuthGrant } | { kind: 'rotated' } | { kind: 'reused' } | { kind: 'expired' } | { kind: 'membership_revoked' };
      const outcome = store.transaction((): Outcome => {
        const cur = store.getRefreshToken(hash);
        const f = cur ? store.getFamily(cur.familyId) : undefined;
        if (!cur || !f) return { kind: 'expired' };
        if (f.revokedAt !== null) return f.revokedReason === 'membership_revoked' ? { kind: 'membership_revoked' } : { kind: 'expired' };
        if (cur.usedAt !== null) {
          // Already exchanged. With this device's key and moments ago: two tabs raced. Otherwise: reuse, end the family.
          if (nowMs - Date.parse(cur.usedAt) <= policy.refreshGraceSeconds * 1000) return { kind: 'rotated' };
          revokeFamily(f, 'refresh_reuse', now);
          return { kind: 'reused' };
        }
        store.updateRefreshToken({ ...cur, usedAt: now });
        const next = newRefreshToken();
        store.insertRefreshToken({ tokenHash: sha256(next), familyId: f.id, generation: cur.generation + 1, createdAt: now, usedAt: null });
        const idle = minInstant(later(f.persistent ? policy.persistentIdleDays * DAY_MS : policy.sessionIdleHours * HOUR_MS), f.absoluteExpiresAt);
        const updated = { ...f, lastUsedAt: now, idleExpiresAt: idle };
        store.updateFamily(updated);
        const access = issueAccess(f.userId, updated);
        return {
          kind: 'grant',
          grant: {
            token: access.token,
            session: { userId: f.userId, expiresAt: access.expiresAt, persistent: f.persistent, renewableUntil: idle },
            refresh: { token: next, renewableUntil: idle, persistent: f.persistent },
            serverTime: now,
          },
        };
      });
      switch (outcome.kind) {
        case 'grant':
          return ok(outcome.grant);
        case 'rotated':
          return err('conflict', 'This sign-in was just renewed elsewhere on this device; use the new one', { reason: 'refresh_rotated' });
        case 'membership_revoked':
          return authFail('membership_revoked', 'Your access to this household has been removed');
        case 'reused':
        case 'expired':
          return expired();
      }
    },

    getAccount(token) {
      const who = identify(token);
      return who.ok ? ok(accountInfo(who.value.user)) : who;
    },

    // ---- household reads ---------------------------------------------------------

    getSession(token) {
      const actor = requireMember(token);
      return actor.ok ? ok(sessionFor(actor.value)) : actor;
    },

    listCalendars(token) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      return ok(store.listCalendars(actor.value.household.id).map((r) => r.calendar));
    },

    listEvents(token, rawQuery) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const q = parseEventQuery(rawQuery);
      if (!q.ok) return q;
      const hid = actor.value.household.id;
      if (q.value.calendarIds) {
        for (const id of q.value.calendarIds) {
          const row = store.getCalendar(id);
          if (!row) return err('not_found', 'Calendar not found');
          if (row.calendar.householdId !== hid) return err('unauthorized', 'You do not have permission to read this calendar', { reason: 'forbidden' });
        }
      }
      const filter = { includeDeleted: q.value.includeDeleted ?? false, ...(q.value.calendarIds ? { calendarIds: q.value.calendarIds } : {}) };
      return ok(store.listEvents(hid, filter).filter((e) => overlapsWindow(e, q.value.window)));
    },

    // ---- event writes ------------------------------------------------------------

    createEvent(token, rawDraft, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const meta = parseWriteMeta(rawMeta);
      if (!meta.ok) return meta;
      const draft = parseEventDraft(rawDraft);
      if (!draft.ok) return draft;
      return idempotent(actor.value, meta.value.operationId, { method: 'createEvent', draft: draft.value }, () => opCreate(actor.value, draft.value, clock()));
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
      return idempotent(actor.value, meta.value.operationId, request, () => opUpdate(actor.value, id.value, patch.value, meta.value.expectedRevision, clock()));
    },

    deleteEvent(token, rawId, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const id = parseEventId(rawId);
      if (!id.ok) return id;
      const meta = parseRevisionedMeta(rawMeta);
      if (!meta.ok) return meta;
      const request = { method: 'deleteEvent', id: id.value, expectedRevision: meta.value.expectedRevision };
      return idempotent(actor.value, meta.value.operationId, request, () => opDelete(actor.value, id.value, meta.value.expectedRevision, clock()));
    },

    restoreEvent(token, rawId, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const id = parseEventId(rawId);
      if (!id.ok) return id;
      const meta = parseRevisionedMeta(rawMeta);
      if (!meta.ok) return meta;
      const request = { method: 'restoreEvent', id: id.value, expectedRevision: meta.value.expectedRevision };
      return idempotent(actor.value, meta.value.operationId, request, () => opRestore(actor.value, id.value, meta.value.expectedRevision, clock()));
    },

    applyBatch(token, rawBatch, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const meta = parseWriteMeta(rawMeta);
      if (!meta.ok) return meta;
      const batch = parseWriteBatch(rawBatch);
      if (!batch.ok) return batch;
      return idempotent<BatchResult>(actor.value, meta.value.operationId, { method: 'applyBatch', batch: batch.value }, () => {
        const now = clock();
        const results: CalendarEvent[] = [];
        for (let i = 0; i < batch.value.operations.length; i++) {
          const op = batch.value.operations[i]!;
          const r =
            op.op === 'create'
              ? opCreate(actor.value, op.draft, now)
              : op.op === 'update'
                ? opUpdate(actor.value, op.id, op.patch, op.expectedRevision, now)
                : op.op === 'delete'
                  ? opDelete(actor.value, op.id, op.expectedRevision, now)
                  : opRestore(actor.value, op.id, op.expectedRevision, now);
          if (!r.ok) return { ok: false, error: prefixError(r.error, i) };
          results.push(clone(r.value));
        }
        return ok({ batchId: batch.value.batchId, events: results });
      });
    },

    updateCalendar(token, rawId, rawPatch, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      if (!isUuid(rawId)) return invalid('Calendar id must be a UUID', [{ path: 'id', message: 'Expected UUID' }]);
      const meta = parseRevisionedMeta(rawMeta);
      if (!meta.ok) return meta;
      const patch = parseCalendarPatch(rawPatch);
      if (!patch.ok) return patch;
      const request = { method: 'updateCalendar', id: rawId, patch: patch.value, expectedRevision: meta.value.expectedRevision };
      return idempotent<Calendar>(actor.value, meta.value.operationId, request, () => {
        const row = store.getCalendar(rawId);
        if (!row) return err('not_found', 'Calendar not found');
        const cal = row.calendar;
        if (cal.householdId !== actor.value.household.id) return forbidden();
        if (cal.kind === 'work' && cal.ownerId !== actor.value.user.id) return forbidden('Only the owner can rename this work calendar');
        if (cal.revision !== meta.value.expectedRevision) return conflict('This calendar was changed by someone else', cal);
        const next = parseCalendar({ ...cal, name: patch.value.name ?? cal.name, revision: cal.revision + 1, updatedAt: clock() });
        if (!next.ok) return next;
        store.putCalendar({ calendar: next.value, seq: bump(actor.value.household) });
        return ok(next.value);
      });
    },

    pullChanges(token, cursor) {
      return pull(token, cursor, pageSize);
    },

    pullPage(token, cursor, limit) {
      const n = typeof limit === 'number' && Number.isInteger(limit) ? Math.min(Math.max(limit, 1), pageSize) : pageSize;
      return pull(token, cursor, n);
    },

    // ---- pairing -------------------------------------------------------------------

    createHousehold(token, input) {
      const who = identify(token);
      if (!who.ok) return who;
      const user = who.value.user;
      if (activeMembership(user.id)) return invalid('You are already in a household', [{ path: 'household', message: 'already_member' }], 'already_member');
      if (!isPlainObject(input)) return invalid('Household details are required');
      const extra = Object.keys(input).filter((k) => !['name', 'workCalendar', 'familyCalendar'].includes(k));
      if (extra.length > 0) return invalid('Household details contain unrecognized keys', extra.map((k) => ({ path: k, message: 'Unrecognized key' })));
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (name.length < 1 || name.length > 60 || CONTROL.test(name)) return invalid('Household name must be 1-60 characters', [{ path: 'name', message: 'Invalid length' }]);
      const work = parseCalendarSetup(input.workCalendar, 'workCalendar');
      if (!work.ok) return work;
      const family = input.familyCalendar === undefined ? ok(DEFAULT_FAMILY) : parseCalendarSetup(input.familyCalendar, 'familyCalendar');
      if (!family.ok) return family;
      return atomic(() => {
        const now = clock();
        const household: HouseholdRow = { id: newId(), name, createdAt: now, status: 'pending', seq: 0 };
        store.insertHousehold(household);
        store.insertMember({ householdId: household.id, userId: user.id, joinedAt: now, revokedAt: null });
        const base = { householdId: household.id, revision: 1, createdAt: now, updatedAt: now };
        store.putCalendar({ calendar: { ...base, id: newId(), kind: 'work', ownerId: user.id, name: work.value.name, color: work.value.color }, seq: bump(household) });
        store.putCalendar({ calendar: { ...base, id: newId(), kind: 'family', ownerId: null, name: family.value.name, color: family.value.color }, seq: bump(household) });
        return ok(accountInfo(user));
      });
    },

    createInvite(token, input) {
      const who = identify(token);
      if (!who.ok) return who;
      const household = activeMembership(who.value.user.id);
      if (!household) return authFail('not_a_member', 'Create a household first');
      if (household.status !== 'pending' || store.listMembers(household.id).length >= 2) {
        return inviteFail('household_not_pending', 'This household already has two members');
      }
      let ttl = DEFAULT_INVITE_TTL_MINUTES;
      if (input !== undefined && input !== null) {
        if (!isPlainObject(input) || Object.keys(input).some((k) => k !== 'ttlMinutes')) return invalid('Invite options contain unrecognized keys');
        if (input.ttlMinutes !== undefined) {
          const t = input.ttlMinutes;
          if (typeof t !== 'number' || !Number.isInteger(t) || t < MIN_INVITE_TTL_MINUTES || t > MAX_INVITE_TTL_MINUTES) {
            return invalid(`ttlMinutes must be ${MIN_INVITE_TTL_MINUTES}-${MAX_INVITE_TTL_MINUTES}`, [{ path: 'ttlMinutes', message: 'Out of range' }]);
          }
          ttl = t;
        }
      }
      return atomic(() => {
        const now = clock();
        // At most one live invite per household: issuing a new one revokes the old.
        for (const inv of store.listInvites(household.id)) if (!inv.usedAt && !inv.revokedAt) store.updateInvite({ ...inv, revokedAt: now });
        const code = newInviteCode();
        const expiresAt = new Date(Date.parse(now) + ttl * 60_000).toISOString();
        store.insertInvite({ codeHash: sha256(normalizeInviteCode(code)!), householdId: household.id, createdBy: who.value.user.id, createdAt: now, expiresAt, usedAt: null, usedBy: null, revokedAt: null });
        const ticket: InviteTicket = { code, expiresAt };
        return ok(ticket);
      });
    },

    acceptInvite(token, input) {
      const who = identify(token);
      if (!who.ok) return who;
      const user = who.value.user;
      if (!isPlainObject(input)) return invalid('Invite details are required');
      const extra = Object.keys(input).filter((k) => k !== 'code' && k !== 'workCalendar');
      if (extra.length > 0) return invalid('Invite details contain unrecognized keys', extra.map((k) => ({ path: k, message: 'Unrecognized key' })));
      if (typeof input.code !== 'string' || input.code.length < 1 || input.code.length > 200) return invalid('Invite code is required', [{ path: 'code', message: 'Required' }]);
      const work = parseCalendarSetup(input.workCalendar, 'workCalendar');
      if (!work.ok) return work;
      const code = normalizeInviteCode(input.code);
      return atomic(() => {
        const invite = code ? store.getInvite(sha256(code)) : undefined;
        if (!invite) return inviteFail('invite_not_found', 'This invite code is not valid');
        if (invite.revokedAt) return inviteFail('invite_revoked', 'This invite was cancelled; ask for a new one');
        if (invite.usedAt) return inviteFail('invite_used', 'This invite has already been used');
        const now = clock();
        if (Date.parse(now) >= Date.parse(invite.expiresAt)) return inviteFail('invite_expired', 'This invite has expired; ask for a new one');
        if (invite.createdBy === user.id) return inviteFail('self_invite', 'You cannot accept your own invite');
        if (activeMembership(user.id)) return inviteFail('already_member', 'You are already in a household');
        const household = store.getHousehold(invite.householdId);
        const members = household ? store.listMembers(household.id) : [];
        if (!household || members.length >= 2) return inviteFail('household_full', 'This household already has two members');
        if (household.status !== 'pending' || members.every((m) => m.revokedAt !== null)) {
          return inviteFail('household_not_pending', 'This household is no longer accepting members');
        }
        store.insertMember({ householdId: household.id, userId: user.id, joinedAt: now, revokedAt: null });
        household.status = 'active';
        store.updateHousehold(household);
        store.updateInvite({ ...invite, usedAt: now, usedBy: user.id });
        store.putCalendar({
          calendar: { id: newId(), householdId: household.id, kind: 'work', ownerId: user.id, name: work.value.name, color: work.value.color, revision: 1, createdAt: now, updatedAt: now },
          seq: bump(household),
        });
        return ok(sessionFor({ user, household, members: store.listMembers(household.id) }));
      });
    },

    revokeInvite(token, input) {
      const who = identify(token);
      if (!who.ok) return who;
      if (!isPlainObject(input) || typeof input.code !== 'string' || input.code.length > 200 || Object.keys(input).some((k) => k !== 'code')) return invalid('Invite code is required');
      const household = activeMembership(who.value.user.id);
      const code = normalizeInviteCode(input.code);
      return atomic(() => {
        const invite = code ? store.getInvite(sha256(code)) : undefined;
        if (!invite || !household || invite.householdId !== household.id) return inviteFail('invite_not_found', 'This invite code is not valid');
        if (invite.usedAt) return inviteFail('invite_used', 'This invite has already been used');
        if (!invite.revokedAt) store.updateInvite({ ...invite, revokedAt: clock() });
        return ok(null);
      });
    },

    leaveHousehold(token) {
      const who = identify(token);
      if (!who.ok) return who;
      const household = activeMembership(who.value.user.id);
      if (!household) return authFail('not_a_member', 'You are not a member of a household');
      return atomic(() => {
        const now = clock();
        const me = store.listMembers(household.id).find((m) => m.userId === who.value.user.id)!;
        store.updateMember({ ...me, revokedAt: now });
        // ADR-020: leaving ends the leaver's session families (access tokens run out shortly and report the change).
        for (const f of store.listFamiliesOfUser(me.userId)) revokeFamily(f, 'membership_revoked', now);
        for (const inv of store.listInvites(household.id)) if (!inv.usedAt && !inv.revokedAt) store.updateInvite({ ...inv, revokedAt: now });
        changed.add(household.id);
        return ok(null);
      });
    },

    removePartner(token) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const partner = actor.value.members.find((m) => m.userId !== actor.value.user.id && m.revokedAt === null);
      if (!partner) return err('not_found', 'There is no partner to remove');
      return atomic(() => {
        const now = clock();
        store.updateMember({ ...partner, revokedAt: now });
        // ADR-020: removal ends every session family of the removed partner.
        for (const f of store.listFamiliesOfUser(partner.userId)) revokeFamily(f, 'membership_revoked', now);
        changed.add(actor.value.household.id);
        return ok(null);
      });
    },

    // ---- backup and restore -------------------------------------------------------

    exportHousehold(token) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const h = actor.value.household;
      const backup: HouseholdBackup = {
        format: 'synclife.household-backup',
        version: 1,
        exportedAt: clock(),
        exportedBy: actor.value.user.id,
        household: { id: h.id, name: h.name, createdAt: h.createdAt },
        members: actor.value.members.map((m) => {
          const u = store.getUser(m.userId);
          return { userId: m.userId, displayName: u?.displayName ?? 'Partner', initials: u?.initials ?? '?' };
        }),
        calendars: store.listCalendars(h.id).map((r) => r.calendar),
        events: store.listEvents(h.id, { includeDeleted: true }),
      };
      return ok(backup);
    },

    restoreHousehold(token, rawBackup, rawMeta) {
      const actor = requireMember(token);
      if (!actor.ok) return actor;
      const meta = parseWriteMeta(rawMeta);
      if (!meta.ok) return meta;
      const backup = parseBackup(rawBackup, actor.value);
      if (!backup.ok) return backup;
      const request = { method: 'restoreHousehold', calendars: backup.value.calendars, events: backup.value.events };
      return idempotent<RestoreSummary>(actor.value, meta.value.operationId, request, () => {
        const a = actor.value;
        const now = clock();
        const summary: RestoreSummary = { restoredEvents: 0, tombstonedEvents: 0, unchangedEvents: 0, renamedCalendars: 0, skippedCalendars: [] };
        const writable = new Set<CalendarId>();
        for (const c of backup.value.calendars) {
          const row = store.getCalendar(c.id);
          if (!row || row.calendar.householdId !== a.household.id) return invalid('Backup calendar is not in this household', [{ path: 'calendars', message: c.id }]);
          if (!canWriteCalendar(a, row.calendar)) {
            summary.skippedCalendars.push(c.id);
            continue;
          }
          writable.add(c.id);
          if (row.calendar.name !== c.name) {
            store.putCalendar({ calendar: { ...row.calendar, name: c.name, revision: row.calendar.revision + 1, updatedAt: now }, seq: bump(a.household) });
            summary.renamedCalendars++;
          }
        }
        // Series before their moved occurrences, so recurrenceOf always resolves.
        const wanted = backup.value.events.filter((e) => writable.has(e.calendarId)).sort((x, y) => Number(!!x.recurrenceOf) - Number(!!y.recurrenceOf));
        const wantedIds = new Set(wanted.map((e) => e.id));
        for (const target of wanted) {
          const existing = readEvent(target.id);
          if (existing && existing.householdId !== a.household.id) return invalid('Backup event ID is in use elsewhere', [{ path: 'events', message: target.id }]);
          if (existing && existing.calendarId !== target.calendarId) return invalid('Backup event moved calendar; restore refused', [{ path: 'events', message: target.id }]);
          const sameContent = existing && content(existing) === content(target);
          if (existing && sameContent && !!existing.deletedAt === !!target.deletedAt) {
            summary.unchangedEvents++;
            continue;
          }
          // Server-managed fields come from the server, never from the file.
          const next: Record<string, unknown> = {
            ...target,
            householdId: a.household.id,
            revision: (existing?.revision ?? 0) + 1,
            createdBy: existing?.createdBy ?? a.user.id,
            createdAt: existing?.createdAt ?? now,
            updatedBy: a.user.id,
            updatedAt: now,
          };
          if (target.deletedAt) next.deletedAt = existing?.deletedAt ?? now;
          else delete next.deletedAt;
          const parsed = parseCalendarEvent(next);
          if (!parsed.ok) return parsed;
          const series = checkSeries(parsed.value.recurrenceOf, parsed.value.calendarId, parsed.value.id);
          if (!series.ok) return series;
          put(a, parsed.value);
          summary.restoredEvents++;
        }
        for (const cal of writable) {
          for (const e of store.listEvents(a.household.id, { calendarIds: [cal] })) {
            if (wantedIds.has(e.id)) continue;
            put(a, materializeDelete(e, { userId: a.user.id, now }));
            summary.tombstonedEvents++;
          }
        }
        return ok(summary);
      });
    },
  };
  return core;
}
