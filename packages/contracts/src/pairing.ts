// v0.2 (sync-002): accounts, sign-in and household pairing. Implemented by
// packages/sync (in-process for the demo, HTTP for the self-hosted server).
// Session tokens never cross this interface: the adapter keeps them in the
// platform's secure storage. Identity and membership are always derived on the server.
import type { HexColor, HouseholdId, Instant, Result, UserId } from './primitives';
import type { Session } from './repository';

export interface AccountInfo {
  userId: UserId;
  displayName: string;
  initials: string;
  /** null until the account belongs to a household. */
  householdId: HouseholdId | null;
  /** The other member's display name once paired. */
  partnerName: string | null;
}

export interface AuthSession {
  userId: UserId;
  /** When the current access expires (renewed silently while the session lasts). */
  expiresAt: Instant;
  /** v0.3 (ADR-020): the session survives an app restart on this device. */
  persistent?: boolean;
  /** v0.3 (ADR-020): latest moment the session can be renewed without signing in again (idle/absolute limits). */
  renewableUntil?: Instant;
}

export interface AuthAdapter {
  /** v0.3 (ADR-020): `persist` asks to stay signed in; honoured only where `SecureStorage.protection` is not 'memory'. */
  signUp(input: { email: string; password: string; displayName: string; persist?: boolean }): Promise<Result<AuthSession>>;
  signIn(input: { email: string; password: string; persist?: boolean }): Promise<Result<AuthSession>>;
  /**
   * v0.3 (ADR-020): resume a persisted session at start-up. `null` when there is none or it can no
   * longer be renewed; `offline`-class errors leave the persisted session in place.
   */
  resumeSession?(): Promise<Result<AuthSession | null>>;
  /** Revokes the session on the server and wipes local tokens and caches. */
  signOut(): Promise<Result<null>>;
  currentAccount(): Promise<Result<AccountInfo | null>>;
}

export interface WorkCalendarInput {
  name: string;
  color: HexColor;
}

export interface PairingAdapter {
  /** Creates a household with the caller as its first member, their work calendar and the family calendar. */
  createHousehold(input: { name: string; workCalendar: WorkCalendarInput }): Promise<Result<AccountInfo>>;
  /** Single-use, expiring invite. The code is shown once and stored hashed on the server. */
  createInvite(input?: { ttlMinutes?: number }): Promise<Result<{ code: string; expiresAt: Instant }>>;
  /** Joins as the second member and creates the joiner's work calendar. */
  acceptInvite(input: { code: string; workCalendar: WorkCalendarInput }): Promise<Result<Session>>;
  revokeInvite(code: string): Promise<Result<null>>;
  /** Stops future access for the caller; their local cache is wiped. */
  leaveHousehold(): Promise<Result<null>>;
  /** Stops future access for the partner. */
  removePartner(): Promise<Result<null>>;
}

/** Password policy shared by clients (for messages) and servers (for enforcement). */
export const PASSWORD_MIN_LENGTH = 12;
