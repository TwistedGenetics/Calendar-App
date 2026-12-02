// "Household server": a self-hosted SYNC LIFE server reached over HTTPS.
//
// @synclife/sync's createRemoteConnection({ baseUrl, secureStorage, fetch?, now? })
// returns { auth, pairing, repository, backup, close }: the contract adapters over
// HTTP + server-sent events. The UI wraps the repository (repositoryV2) and treats
// it exactly like the demo's. Tests can supply their own factory.
//
// Since sprint 4 (ui-008), createRemoteConnection keeps each server's session key, device
// key and cache and queue in that server's own namespace, and moves a session saved under
// the UI's sprint 3 key names once; the UI passes the platform's secure storage as it is.
//
// "Stay signed in" (ADR-020, docs/sync/SESSIONS.md §6) needs BOTH protected secure storage and a
// durable device-key store. The UI creates the key store it passes (IndexedDB in browsers and
// WebViews, the database @synclife/sync would choose; memory elsewhere), so it knows which it is.
//
// Failures are explained from the transport's reasons (ui-008, ISS-032): device_offline,
// network (DNS, TLS, refused, or blocked by the page's connect-src), timeout, server_error and
// bad_response (an answer that is not the protocol's JSON).
import { createIndexedDbDeviceKeyStore, createMemoryDeviceKeyStore, createRemoteConnection, normaliseBaseUrl, serverNamespace, type DeviceKeyStore } from '@synclife/sync';
import { err, ok } from '@synclife/contracts';
import type { AuthAdapter, ContractError, PairingAdapter, RepositoryAdapter, Result, SecureStorage } from '@synclife/contracts';
import type { AppConnection, ConnectionProblem } from './connection';
import { upgradeRepository, type UiRepository } from './repositoryV2';

export interface RemoteConnectionOptions {
  baseUrl: string;
  secureStorage: SecureStorage;
  /** Where a persistent session's device key is kept (ADR-020). */
  deviceKeys: DeviceKeyStore;
  fetch?: typeof fetch;
  now?: () => Date;
}

export interface RemoteConnection {
  auth: AuthAdapter;
  pairing: PairingAdapter;
  repository: RepositoryAdapter;
  close(): void;
}

export type RemoteConnectionFactory = (options: RemoteConnectionOptions) => RemoteConnection;

const defaultFactory: RemoteConnectionFactory = (options) => createRemoteConnection(options);
let override: RemoteConnectionFactory | null = null;

/** Tests can supply the factory explicitly (null restores @synclife/sync's). */
export function setRemoteConnectionFactory(factory: RemoteConnectionFactory | null): void {
  override = factory;
}

function findFactory(): RemoteConnectionFactory {
  return override ?? defaultFactory;
}

/** This device's key store for a server: IndexedDB (durable) where the runtime has it, else memory. */
export type DeviceKeyStoreFactory = (baseUrl: string) => DeviceKeyStore;

const defaultDeviceKeys: DeviceKeyStoreFactory = (baseUrl) => {
  if (!(globalThis as { indexedDB?: unknown }).indexedDB) return createMemoryDeviceKeyStore();
  try {
    // The same per-server database @synclife/sync uses when it is not given a store.
    return createIndexedDbDeviceKeyStore(`synclife-keys-${serverNamespace(normaliseBaseUrl(baseUrl))}`);
  } catch {
    return createMemoryDeviceKeyStore();
  }
};
let keysOverride: DeviceKeyStoreFactory | null = null;

/** Tests can supply the device-key store (null restores the platform's). */
export function setDeviceKeyStoreFactory(factory: DeviceKeyStoreFactory | null): void {
  keysOverride = factory;
}

/**
 * Whether a sign-in can be kept across restarts here (docs/sync/SESSIONS.md §6): protected secure
 * storage, a device-key store that survives a restart, and WebCrypto to make the key.
 */
export function keepsSignIn(secureStorage: SecureStorage, deviceKeys: DeviceKeyStore): boolean {
  const webCrypto = typeof (globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle === 'object';
  return (secureStorage.protection ?? 'memory') !== 'memory' && deviceKeys.persistent === true && webCrypto;
}

/** Household servers are supported in this build (kept for the account form's hint). */
export function remoteConnectionAvailable(): boolean {
  return true;
}

// ---------------------------------------------------------------- failure diagnosis (ISS-032)

const deviceOffline = () => (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;

/**
 * Why a request to a household server failed, from the transport's own reason (ui-008), or
 * null when the error is the server's answer (wrong password, invalid input, conflict ...)
 * or carries no transport reason.
 */
export function diagnose(error: Partial<Pick<ContractError, 'code' | 'reason' | 'status'>>, offline: boolean = deviceOffline()): ConnectionProblem | null {
  const fromReason = problemFromReason(error, offline);
  if (fromReason !== undefined) return fromReason;
  // The server's own answer with no reason, but a 5xx status (v0.3 ContractError.status): it had a problem.
  if (error.code === 'unknown' && !error.reason && (error.status ?? 0) >= 500) return 'server-error';
  return null;
}

/**
 * The transport's own reason (contract v0.3 KnownErrorReason, ui-008), or undefined when it gave
 * none of these. `network` and `timeout` while the device reports no network are the device's.
 */
export function problemFromReason(error: Pick<ContractError, 'reason' | 'status'>, offline: boolean = deviceOffline()): ConnectionProblem | null | undefined {
  switch (error.reason) {
    case 'device_offline':
      return 'device-offline';
    case 'network':
    case 'timeout':
      return offline ? 'device-offline' : 'unreachable';
    case 'server_error':
      return 'server-error';
    case 'bad_response':
      return 'not-synclife';
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------- connection

export function createServerConnection(baseUrl: string, secureStorage: SecureStorage, now: () => Date = () => new Date()): Result<AppConnection> {
  const factory = findFactory();
  let remote: RemoteConnection;
  let deviceKeys: DeviceKeyStore;
  try {
    deviceKeys = (keysOverride ?? defaultDeviceKeys)(baseUrl);
    remote = factory({ baseUrl, secureStorage, deviceKeys, now });
  } catch {
    return err('invalid', 'That server address can’t be used.');
  }
  let repo: UiRepository | null = null;
  const host = (() => {
    try {
      return new URL(baseUrl).host;
    } catch {
      return baseUrl;
    }
  })();
  return ok({
    mode: 'server',
    label: host,
    keepsSignIn: keepsSignIn(secureStorage, deviceKeys),
    auth: remote.auth,
    pairing: remote.pairing,
    async openRepository() {
      repo ??= upgradeRepository(remote.repository, { now });
      await repo.start();
      const session = await repo.getSession();
      return session.ok ? ok(repo) : session;
    },
    diagnose: (error) => diagnose(error),
    close() {
      repo?.dispose();
      remote.close();
    },
  });
}
