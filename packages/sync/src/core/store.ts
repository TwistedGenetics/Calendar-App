// Storage interface behind the shared domain core. Implemented in memory
// (createMemoryStore, browser-safe) and on node:sqlite (backend/server). The core
// owns every rule; a store only persists rows and provides atomic transactions,
// so the in-process backend and the self-hosted server cannot drift apart.
//
// The interface is synchronous and transactional, which maps directly onto
// SQLite (node:sqlite, better-sqlite3, Cloudflare Durable Objects' SQL storage).
// An asynchronous database (D1, Postgres) can sit behind it by loading one
// household's rows, running the core on that snapshot and committing the staged
// rows with a compare-and-swap on the household sequence (see backend/server/README.md).
import type { Calendar, CalendarEvent, CalendarId, EventId, HouseholdId, Instant, UserId } from '@synclife/contracts';

export interface UserRow {
  id: UserId;
  /** Normalised (trimmed, lower-case). Null for accounts created by a seed or the demo. */
  email: string | null;
  displayName: string;
  initials: string;
  /** Self-describing password hash (algorithm and parameters included). Null: password sign-in disabled. */
  passwordHash: string | null;
  createdAt: Instant;
}

export interface SessionRow {
  /** SHA-256 (hex) of the opaque bearer token. The token itself is never stored. */
  tokenHash: string;
  userId: UserId;
  createdAt: Instant;
  expiresAt: Instant;
  revokedAt: Instant | null;
}

export type HouseholdStatus = 'pending' | 'active';

export interface HouseholdRow {
  id: HouseholdId;
  name: string;
  createdAt: Instant;
  status: HouseholdStatus;
  /** Monotonic change sequence: the change-feed position. */
  seq: number;
}

export interface MemberRow {
  householdId: HouseholdId;
  userId: UserId;
  joinedAt: Instant;
  revokedAt: Instant | null;
}

export interface CalendarRecord {
  calendar: Calendar;
  seq: number;
}

export interface EventRecord {
  event: CalendarEvent;
  seq: number;
}

export interface InviteRow {
  /** SHA-256 (hex) of the canonical invite code. The code itself is never stored. */
  codeHash: string;
  householdId: HouseholdId;
  createdBy: UserId;
  createdAt: Instant;
  expiresAt: Instant;
  usedAt: Instant | null;
  usedBy: UserId | null;
  revokedAt: Instant | null;
}

export interface OperationLogRow {
  userId: UserId;
  operationId: string;
  fingerprint: string;
  /** JSON of the successful result. */
  result: string;
  createdAt: Instant;
}

export interface SyncStore {
  /**
   * Runs `fn` atomically: every write inside is committed together, or none is if
   * `fn` throws. Re-entrant (a nested call joins the outer transaction).
   */
  transaction<T>(fn: () => T): T;

  getUser(id: UserId): UserRow | undefined;
  getUserByEmail(email: string): UserRow | undefined;
  insertUser(row: UserRow): void;
  updateUser(row: UserRow): void;

  insertSession(row: SessionRow): void;
  getSession(tokenHash: string): SessionRow | undefined;
  updateSession(row: SessionRow): void;
  revokeUserSessions(userId: UserId, at: Instant): void;
  /** Housekeeping: removes sessions that expired or were revoked before `before`. */
  purgeSessions(before: Instant): number;

  getHousehold(id: HouseholdId): HouseholdRow | undefined;
  insertHousehold(row: HouseholdRow): void;
  updateHousehold(row: HouseholdRow): void;
  listMembers(householdId: HouseholdId): MemberRow[];
  listMembershipsOfUser(userId: UserId): MemberRow[];
  insertMember(row: MemberRow): void;
  updateMember(row: MemberRow): void;

  getCalendar(id: CalendarId): CalendarRecord | undefined;
  listCalendars(householdId: HouseholdId): CalendarRecord[];
  /** Insert or replace. */
  putCalendar(record: CalendarRecord): void;

  getEvent(id: EventId): EventRecord | undefined;
  /** Insert or replace. */
  putEvent(record: EventRecord): void;
  listEvents(householdId: HouseholdId, filter: { calendarIds?: CalendarId[]; includeDeleted?: boolean }): CalendarEvent[];
  /** Change feed: rows with seq > since, ordered by seq, at most `limit`. */
  eventsSince(householdId: HouseholdId, since: number, limit: number): EventRecord[];
  calendarsSince(householdId: HouseholdId, since: number, limit: number): CalendarRecord[];
  countEvents(householdId?: HouseholdId): number;

  getInvite(codeHash: string): InviteRow | undefined;
  insertInvite(row: InviteRow): void;
  updateInvite(row: InviteRow): void;
  listInvites(householdId: HouseholdId): InviteRow[];

  getOperation(userId: UserId, operationId: string): OperationLogRow | undefined;
  insertOperation(row: OperationLogRow): void;
  countOperations(): number;
  /** Retention: removes log entries created before `before`. */
  purgeOperations(before: Instant): number;
}
