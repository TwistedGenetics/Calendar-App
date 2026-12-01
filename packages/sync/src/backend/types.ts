// The authoritative server API (what a hosted backend would expose over HTTPS).
// Every call is authenticated by an opaque access token; identity and household
// membership are resolved from the token on the server. No request carries a
// user ID or role.
import type {
  BatchResult,
  Calendar,
  CalendarEvent,
  ChangeSet,
  HexColor,
  HouseholdId,
  Instant,
  Result,
  Session,
  Unsubscribe,
  UserId,
} from '@synclife/contracts';

/** Opaque bearer token issued by the identity provider. Never logged or cached by sync. */
export type AccessToken = string;

export type HouseholdStatus = 'pending' | 'active';

export interface AccountInfo {
  userId: UserId;
  displayName: string;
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
  familyCalendar: CalendarSetup;
}

export interface CreateInviteInput {
  /** Default 1440 (24 h); allowed 5..10080 (7 days). */
  ttlMinutes?: number;
}

export interface InviteTicket {
  /** Single-use, high-entropy code to give to the partner out of band. Shown once. */
  code: string;
  expiresAt: Instant;
}

export interface AcceptInviteInput {
  code: string;
  workCalendar: CalendarSetup;
}

/**
 * Stable machine-readable reasons, carried as `issues: [{ path: 'auth' | 'invite', message: <reason> }]`
 * on `unauthorized` errors so clients can react (re-authenticate, clear cache, explain an invite problem).
 */
export type AuthFailureReason = 'invalid_token' | 'not_a_member' | 'membership_revoked' | 'household_not_paired';
export type InviteFailureReason =
  | 'invite_not_found'
  | 'invite_expired'
  | 'invite_used'
  | 'invite_revoked'
  | 'self_invite'
  | 'already_member'
  | 'household_full'
  | 'household_not_pending';

export interface BackendApi {
  getAccount(token: AccessToken): Result<AccountInfo>;
  getSession(token: AccessToken): Result<Session>;
  listCalendars(token: AccessToken): Result<Calendar[]>;
  listEvents(token: AccessToken, query: unknown): Result<CalendarEvent[]>;
  createEvent(token: AccessToken, draft: unknown, meta: unknown): Result<CalendarEvent>;
  updateEvent(token: AccessToken, id: unknown, patch: unknown, meta: unknown): Result<CalendarEvent>;
  deleteEvent(token: AccessToken, id: unknown, meta: unknown): Result<CalendarEvent>;
  applyBatch(token: AccessToken, batch: unknown, meta: unknown): Result<BatchResult>;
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
  /** ID generator for server-created rows (households, calendars). */
  newId?: () => string;
}

export interface MemoryBackend extends BackendApi {
  readonly auth: {
    /** Simulates the identity provider creating an account. */
    registerUser(user: SeedUser): void;
    /** Simulates a successful sign-in: returns a fresh opaque token for the user. */
    issueToken(userId: UserId): AccessToken;
  };
  /** Realtime hint (no data): fires after a commit that changed the household's feed. */
  onChange(listener: (householdId: HouseholdId) => void): Unsubscribe;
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

