// How the UI reaches a household: "Demo (on this device)" runs the real sync stack
// (@synclife/sync in-process backend + sync client) with synthetic data; "Household
// server" talks to a self-hosted server through @synclife/sync's createRemoteConnection
// (see remoteConnection.ts). The UI consumes only contract interfaces from here on:
// AuthAdapter, PairingAdapter and RepositoryAdapterV2 (as UiRepository).
import type { AccountInfo, AuthAdapter, PairingAdapter, Result } from '@synclife/contracts';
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

export interface AppConnection {
  readonly mode: ConnectionMode;
  /** Short description for Settings, e.g. "Demo (on this device)" or the server's host name. */
  readonly label: string;
  readonly auth: AuthAdapter;
  readonly pairing: PairingAdapter;
  /** Repository for the signed-in member of a paired household, started (cache loaded, first sync). */
  openRepository(): Promise<Result<UiRepository>>;
  readonly demo?: DemoControls;
  close(): void;
}

export const DEMO_LABEL = 'Demo (on this device)';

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
