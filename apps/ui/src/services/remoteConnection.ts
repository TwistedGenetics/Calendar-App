// "Household server": a self-hosted SYNC LIFE server reached over HTTPS.
//
// INTEGRATION SEAM (lead): Stream C is adding to @synclife/sync
//   createRemoteConnection({ baseUrl, secureStorage, fetch?, now? })
//     -> { auth: AuthAdapter; pairing: PairingAdapter; repository: RepositoryAdapterV2; close() }
// This file compiles against today's package (which does not export it yet) by
// feature-detecting the export at run time. When Stream C lands, replace
// `findFactory()` with a direct import; nothing else in the UI changes.
import * as sync from '@synclife/sync';
import { err, ok } from '@synclife/contracts';
import type { AuthAdapter, Instant, PairingAdapter, RepositoryAdapter, Result, SecureStorage } from '@synclife/contracts';
import type { AppConnection } from './connection';
import { upgradeRepository, type UiRepository } from './repositoryV2';

export interface RemoteConnectionOptions {
  baseUrl: string;
  secureStorage: SecureStorage;
  fetch?: typeof fetch;
  now?: () => Instant;
}

export interface RemoteConnection {
  auth: AuthAdapter;
  pairing: PairingAdapter;
  repository: RepositoryAdapter;
  close(): void;
}

export type RemoteConnectionFactory = (options: RemoteConnectionOptions) => RemoteConnection;

let override: RemoteConnectionFactory | null = null;

/** Tests (and the lead, temporarily) can supply the factory explicitly. */
export function setRemoteConnectionFactory(factory: RemoteConnectionFactory | null): void {
  override = factory;
}

function findFactory(): RemoteConnectionFactory | null {
  if (override) return override;
  // Indirect lookup so the bundler does not warn about an export that does not exist yet.
  const exports = sync as unknown as Record<string, unknown>;
  const name = ['createRemote', 'Connection'].join('');
  const candidate = exports[name];
  return typeof candidate === 'function' ? (candidate as RemoteConnectionFactory) : null;
}

export function remoteConnectionAvailable(): boolean {
  return findFactory() !== null;
}

export function createServerConnection(baseUrl: string, secureStorage: SecureStorage, now: () => Date = () => new Date()): Result<AppConnection> {
  const factory = findFactory();
  if (!factory) {
    return err('unknown', 'Connecting to a household server isn’t available in this version yet. Use the demo for now.', { reason: 'unsupported' });
  }
  let remote: RemoteConnection;
  try {
    remote = factory({ baseUrl, secureStorage, now: () => now().toISOString() });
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
    auth: remote.auth,
    pairing: remote.pairing,
    async openRepository() {
      repo ??= upgradeRepository(remote.repository, { now });
      await repo.start();
      const session = await repo.getSession();
      return session.ok ? ok(repo) : session;
    },
    close() {
      repo?.dispose();
      remote.close();
    },
  });
}
