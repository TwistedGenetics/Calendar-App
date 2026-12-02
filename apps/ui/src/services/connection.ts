// How the UI reaches a household: "Demo (on this device)" runs the real sync stack
// (@synclife/sync in-process backend + sync client) with synthetic data; "Household
// server" talks to a self-hosted server through @synclife/sync's createRemoteConnection
// (see remoteConnection.ts). The UI consumes only contract interfaces from here on:
// AuthAdapter, PairingAdapter and RepositoryAdapterV2 (as UiRepository).
import type { AccountInfo, AuthAdapter, ContractError, PairingAdapter, Result, SecureStorage, Session } from '@synclife/contracts';
import type { UiRepository } from './repositoryV2';

export type ConnectionMode = 'demo' | 'server';

export interface ConnectionConfig {
  mode: ConnectionMode;
  /** Household server base URL (server mode only). Not a secret; tokens live in secure storage. */
  serverUrl?: string;
}

/** Prototype controls that only exist in the demo (Settings > Prototype). */
export interface DemoControls {
  /** The seeded household's members, in member order (synthetic). */
  readonly members: { userId: string; displayName: string; email: string }[];
  /** Synthetic password of the seeded demo accounts (shown on the sign-in screen). */
  readonly password: string;
  /** True for the seeded synthetic household (its data, rota samples and coverage). */
  isDemoHousehold(householdId: string | null | undefined): boolean;
  /** "Viewing as": sign this device in as a seeded member without typing the password. */
  signInAsMember(userId: string): Promise<Result<AccountInfo>>;
  /** Network simulation for the signed-in member's device. */
  setOnline(online: boolean): Promise<void>;
  isOnline(): boolean;
  /** Runs `fn` as the partner on another device (fresh, online), then disconnects it. */
  asPartner<T>(fn: (repo: UiRepository) => Promise<T>): Promise<Result<T>>;
}

/**
 * Why a household server could not be used (ISS-032):
 *  - device-offline: this device has no network connection;
 *  - unreachable: the device is online but the server can't be reached (DNS, TLS, refused,
 *    timed out, or blocked by the app's connect-src);
 *  - server-error: the server answered with an error of its own (5xx);
 *  - not-synclife: something answered, but not a SYNC LIFE server (a web page, a 404).
 */
export type ConnectionProblem = 'device-offline' | 'unreachable' | 'server-error' | 'not-synclife';

export interface AppConnection {
  readonly mode: ConnectionMode;
  /** Short description for Settings, e.g. "Demo (on this device)" or the server's host name. */
  readonly label: string;
  readonly auth: AuthAdapter;
  /**
   * Household servers: a sign-in can be kept across restarts on this device (protected secure
   * storage AND a durable device-key store; docs/sync/SESSIONS.md §6). Absent: it cannot.
   */
  readonly keepsSignIn?: boolean;
  readonly pairing: PairingAdapter;
  /** Repository for the signed-in member of a paired household, started (cache loaded, first sync). */
  openRepository(): Promise<Result<UiRepository>>;
  readonly demo?: DemoControls;
  /** Household servers: why `error` happened, when it was the connection rather than the server's answer. */
  diagnose?(error: Partial<Pick<ContractError, 'code' | 'reason' | 'status'>>): ConnectionProblem | null;
  close(): void;
}

export const DEMO_LABEL = 'Demo (on this device)';

/** Plain wording for a connection problem; `host` is the server's host name (never a token or path). */
export function connectionProblemText(problem: ConnectionProblem, host: string): string {
  switch (problem) {
    case 'device-offline':
      return 'You’re offline. Connect and try again.';
    case 'unreachable':
      return `Can’t reach ${host}. Check the address or try again later.`;
    case 'server-error':
      return `${host} had a problem and couldn’t finish. Try again later.`;
    case 'not-synclife':
      return `${host} answered, but it doesn’t look like a SYNC LIFE server. Check the address.`;
  }
}

/** Accepts https URLs, and http only for this computer (local test servers). */
export function parseServerUrl(input: string): Result<string> {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: { code: 'invalid', message: 'Enter the full server address, starting with https://', issues: [{ path: 'serverUrl', message: 'Enter the full server address, starting with https://' }] } };
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return { ok: false, error: { code: 'invalid', message: 'The server address must start with https://', issues: [{ path: 'serverUrl', message: 'The server address must start with https://' }] } };
  }
  if (url.username || url.password) {
    return { ok: false, error: { code: 'invalid', message: 'Don’t put a name or password in the address.', issues: [{ path: 'serverUrl', message: 'Don’t put a name or password in the address.' }] } };
  }
  url.hash = '';
  url.search = '';
  return { ok: true, value: url.toString().replace(/\/$/, '') };
}

/** Where an account stands, derived from AuthAdapter.currentAccount(). */
export type AccountStatus = 'signed-out' | 'needs-household' | 'waiting-for-partner' | 'ready';

export function accountStatus(account: AccountInfo | null): AccountStatus {
  if (!account) return 'signed-out';
  if (!account.householdId) return 'needs-household';
  return account.partnerName ? 'ready' : 'waiting-for-partner';
}

/**
 * ADR-020: "Stay signed in" is offered only where the platform keeps secrets protected
 * (Keychain/Keystore/safeStorage, or a non-extractable WebCrypto key), never for memory-only
 * storage (absent `protection` means memory), and only for a household server whose sign-in
 * can resume a session. The demo lasts until the app closes, so it never offers it.
 */
export function offersPersistentSignIn(protection: SecureStorage['protection'], conn: Pick<AppConnection, 'mode' | 'auth' | 'keepsSignIn'>): boolean {
  return conn.mode === 'server' && protection !== undefined && protection !== 'memory' && conn.keepsSignIn === true && typeof conn.auth.resumeSession === 'function';
}

/** The account as the cached session describes it (start-up without the server, ISS-055). */
export function accountFromSession(session: Session): AccountInfo {
  const me = session.members.find((m) => m.userId === session.userId);
  const partner = session.members.find((m) => m.userId !== session.userId);
  return { userId: session.userId, displayName: me?.displayName ?? '', initials: me?.initials ?? '', householdId: session.householdId, partnerName: partner?.displayName ?? null };
}
