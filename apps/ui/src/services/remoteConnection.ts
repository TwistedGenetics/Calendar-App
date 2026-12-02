// "Household server": a self-hosted SYNC LIFE server reached over HTTPS.
//
// @synclife/sync's createRemoteConnection({ baseUrl, secureStorage, fetch?, now? })
// returns { auth, pairing, repository, backup, close }: the contract adapters over
// HTTP + server-sent events. The UI wraps the repository (repositoryV2) and treats
// it exactly like the demo's. Tests can supply their own factory.
import { createRemoteConnection } from '@synclife/sync';
import { err, ok } from '@synclife/contracts';
import type { AuthAdapter, PairingAdapter, RepositoryAdapter, Result, SecureStorage } from '@synclife/contracts';
import type { AppConnection } from './connection';
import { upgradeRepository, type UiRepository } from './repositoryV2';

export interface RemoteConnectionOptions {
  baseUrl: string;
  secureStorage: SecureStorage;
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

/** Household servers are supported in this build (kept for the account form's hint). */
export function remoteConnectionAvailable(): boolean {
  return true;
}

export function createServerConnection(baseUrl: string, secureStorage: SecureStorage, now: () => Date = () => new Date()): Result<AppConnection> {
  const factory = findFactory();
  let remote: RemoteConnection;
  try {
    remote = factory({ baseUrl, secureStorage, now });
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
