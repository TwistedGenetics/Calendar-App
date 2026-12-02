// The authoritative server API (what the self-hosted server exposes over HTTP).
// Every call is authenticated by an opaque access token; identity and household
// membership are resolved from the token on the server. No request carries a
// user ID or role. Implemented once, by the shared core (src/core/core.ts), for
// both the in-process backend and the node:sqlite server.
import type {
  AccountInfo as ContractAccountInfo,
  AuthSession,
  BatchResult,
  Calendar,
  CalendarEvent,
  CalendarId,
  ChangeSet,
  HexColor,
  HouseholdId,
  Instant,
  Result,
  Session,
  Unsubscribe,
  UserId,
} from '@synclife/contracts';
import type { PasswordHasher } from '../core/crypto';
import type { HouseholdStatus, SyncStore } from '../core/store';

export type { HouseholdStatus };

/** Opaque bearer token. Never logged or cached by sync; clients keep it in PlatformServices.secureStorage. */
export type AccessToken = string;

/** The contract's AccountInfo plus the household's status (superset, so v0.1 callers keep working). */
export interface AccountInfo extends ContractAccountInfo {
  /** Null when the user is not (or no longer) in a household. */
  household: { id: HouseholdId; name: string; status: HouseholdStatus; memberCount: number } | null;
}

export interface CalendarSetup {
  name: string;
  color: HexColor;
}

export interface CreateHouseholdInput {
  name: string;
  workCalendar: CalendarSetup;
  /** Optional since v0.2 (the contract's PairingAdapter does not send it): default "Family", #32B99B. */
  familyCalendar?: CalendarSetup;
}

export interface CreateInviteInput {
  /** Default 1440 (24 h); allowed 5..10080 (7 days). */
  ttlMinutes?: number;
}

export interface InviteTicket {
  /** Single-use code (100 random bits, `XXXXX-XXXXX-XXXXX-XXXXX`) to give to the partner out of band. Shown once; stored only as a hash. */
  code: string;
  expiresAt: Instant;
}

export interface AcceptInviteInput {
  code: string;
  workCalendar: CalendarSetup;
}

/** Returned by sign-up and sign-in. The token goes straight into secure storage; it never crosses the AuthAdapter. */
export interface AuthGrant {
  token: AccessToken;
  session: AuthSession;
}

/**
 * Stable machine-readable reasons. Carried as `ContractError.reason` (v0.2) and, for
 * v0.1 callers, as `issues: [{ path: 'auth' | 'invite', message: <reason> }]`.
 */
export type AuthFailureReason = 'invalid_token' | 'not_a_member' | 'membership_revoked' | 'household_not_paired' | 'invalid_credentials';
export type InviteFailureReason =
  | 'invite_not_found'
  | 'invite_expired'
  | 'invite_used'
  | 'invite_revoked'
  | 'self_invite'
  | 'already_member'
  | 'household_full'
  | 'household_not_pending';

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

export interface BackendApi {
  getAccount(token: AccessToken): Result<AccountInfo>;
  getSession(token: AccessToken): Result<Session>;
  listCalendars(token: AccessToken): Result<Calendar[]>;
  listEvents(token: AccessToken, query: unknown): Result<CalendarEvent[]>;
  createEvent(token: AccessToken, draft: unknown, meta: unknown): Result<CalendarEvent>;
  updateEvent(token: AccessToken, id: unknown, patch: unknown, meta: unknown): Result<CalendarEvent>;
  deleteEvent(token: AccessToken, id: unknown, meta: unknown): Result<CalendarEvent>;
  /** v0.2: revives a tombstone, keeping its ID. */
  restoreEvent(token: AccessToken, id: unknown, meta: unknown): Result<CalendarEvent>;
  applyBatch(token: AccessToken, batch: unknown, meta: unknown): Result<BatchResult>;
  /** v0.2: name only; owner for work calendars, either partner for Family. */
  updateCalendar(token: AccessToken, id: unknown, patch: unknown, meta: unknown): Result<Calendar>;
  /** Pages of at most the configured page size; `hasMore` says to pull again from the returned cursor. */
  pullChanges(token: AccessToken, cursor: unknown): Result<ChangeSet>;

  createHousehold(token: AccessToken, input: unknown): Result<AccountInfo>;
  createInvite(token: AccessToken, input?: unknown): Result<InviteTicket>;
  acceptInvite(token: AccessToken, input: unknown): Result<Session>;
  revokeInvite(token: AccessToken, input: unknown): Result<null>;
  /** The caller leaves; their access stops immediately. */
  leaveHousehold(token: AccessToken): Result<null>;
  /** The caller removes their partner; the partner's access stops immediately. */
  removePartner(token: AccessToken): Result<null>;
  /** Revokes this token (sign-out). */
  signOut(token: AccessToken): Result<null>;

  /** v0.2: e-mail + password accounts. Asynchronous because password hashing is. */
  signUp(input: unknown): Promise<Result<AuthGrant>>;
  signIn(input: unknown): Promise<Result<AuthGrant>>;
  /** JSON backup of the caller's household. */
  exportHousehold(token: AccessToken): Result<HouseholdBackup>;
  /** Brings the calendars the caller may write back to a backup of their own household (non-destructive: tombstones only). */
  restoreHousehold(token: AccessToken, backup: unknown, meta: unknown): Result<RestoreSummary>;
}

export interface SeedUser {
  id: UserId;
  displayName: string;
  initials: string;
}

export interface SeedHousehold {
  id: HouseholdId;
  name: string;
  createdAt: Instant;
  memberIds: UserId[];
}

export interface SeedInvite {
  code: string;
  householdId: HouseholdId;
  createdBy: UserId;
  expiresAt: Instant;
}

/** Initial state, loaded without authorisation checks (like a migration seed). Synthetic data only. */
export interface BackendSeed {
  users: SeedUser[];
  households: SeedHousehold[];
  calendars: Calendar[];
  events: CalendarEvent[];
  invites?: SeedInvite[];
}

export interface MemoryBackendOptions {
  /** Server clock. Tests move it freely (including backwards) to prove ordering never depends on it. */
  clock?: () => Instant;
  seed?: BackendSeed;
  /** ID generator for server-created rows (households, calendars, users). */
  newId?: () => string;
  /** Default: PBKDF2-SHA256 through WebCrypto. */
  passwordHasher?: PasswordHasher;
  /** Change-feed page size. Default 500. */
  pageSize?: number;
}

export interface SyncCoreOptions extends MemoryBackendOptions {
  store: SyncStore;
  /** SHA-256 hex of a UTF-8 string. Default: the package's pure implementation (the server injects node:crypto). */
  sha256?: (input: string) => string;
  /** Session lifetime. Default 30 days. */
  sessionTtlMinutes?: number;
  /** Largest backup accepted by restoreHousehold. Default 20 000 events. */
  maxBackupEvents?: number;
  /** Idempotency-log retention used by maintenance(). Default 30 days. */
  operationLogRetentionDays?: number;
}

/** Identity resolved from a token (for the HTTP layer: streams, rate limits). */
export interface Principal {
  userId: UserId;
  expiresAt: Instant;
}

export interface SyncCore extends BackendApi {
  readonly auth: {
    /** Seeds/tests: creates an account without a password. */
    registerUser(user: SeedUser): void;
    /** Seeds/tests: a fresh session token for an existing user (simulated sign-in). */
    issueToken(userId: UserId): AccessToken;
  };
  /** Change-feed page from an explicit page size (clamped to the configured maximum). */
  pullPage(token: AccessToken, cursor: unknown, limit?: number): Result<ChangeSet>;
  /** Valid, unrevoked, unexpired session -> its user. */
  authenticate(token: AccessToken): Result<Principal>;
  /** For realtime streams: the caller's household and its current feed position. */
  feedPosition(token: AccessToken): Result<{ householdId: HouseholdId; cursor: string; userId: UserId; expiresAt: Instant }>;
  /** True if `cursor` (any household) is behind `current`. */
  cursorBehind(cursor: string | null, current: string): boolean;
  /** Realtime hint (no data): fires after a commit that changed the household's feed or membership. */
  onChange(listener: (householdId: HouseholdId) => void): Unsubscribe;
  /** Housekeeping: purge old sessions and idempotency-log entries. */
  maintenance(): { sessions: number; operations: number };
  /** Test-only inspection that bypasses authorisation. Never exposed through a transport. */
  readonly inspect: {
    event(id: string): CalendarEvent | undefined;
    eventCount(householdId?: HouseholdId): number;
    feedPosition(householdId: HouseholdId): number;
    operationLogSize(): number;
    calendars(householdId: HouseholdId): Calendar[];
    householdOf(userId: UserId): HouseholdId | null;
  };
}

/** The in-process backend is the core over an in-memory store. */
export type MemoryBackend = SyncCore;
