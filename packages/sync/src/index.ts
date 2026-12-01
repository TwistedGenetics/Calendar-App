// @synclife/sync - Stream C. Public API (documented in packages/sync/README.md).
//
//  Backend (authoritative, in-process simulation of the hosted server):
//    createMemoryBackend({ seed, clock })   -> MemoryBackend (token-authenticated BackendApi)
//    createFixtureSeed()                     -> BackendSeed built from @synclife/contracts/fixtures
//  Client (implements RepositoryAdapter from @synclife/contracts):
//    createSyncClient({ transport, store })  -> SyncClient
//    createInProcessTransport(backend, { getToken })
//    createMemoryKeyValueStore()
//  Convenience:
//    connectLocalClient(backend, userId)     -> { client, transport, store, token }
import type { UserId } from '@synclife/contracts';
import { createInProcessTransport } from './client/transport';
import type { InProcessTransport } from './client/transport';
import { createMemoryKeyValueStore } from './client/kv';
import type { KeyValueStore, MemoryKeyValueStore } from './client/kv';
import { createSyncClient } from './client/sync-client';
import type { SyncClient, SyncClientOptions } from './client/sync-client';
import type { AccessToken, MemoryBackend } from './backend/types';

export const SYNC_PACKAGE_STATUS = 'implemented' as const;

export { createMemoryBackend } from './backend/memory-backend';
export { createFixtureSeed, SYNC_IDS } from './backend/fixture-seed';
export type {
  AcceptInviteInput,
  AccessToken,
  AccountInfo,
  AuthFailureReason,
  BackendApi,
  BackendSeed,
  CalendarSetup,
  CreateHouseholdInput,
  CreateInviteInput,
  HouseholdStatus,
  InviteFailureReason,
  InviteTicket,
  MemoryBackend,
  MemoryBackendOptions,
  SeedHousehold,
  SeedInvite,
  SeedUser,
} from './backend/types';

export { createSyncClient } from './client/sync-client';
export type { QueuedOperationKind, RejectedOperation, SyncClient, SyncClientOptions } from './client/sync-client';
export { createInProcessTransport } from './client/transport';
export type { InProcessTransport, InProcessTransportOptions, SyncTransport, TransportFault, TransportMethod, TransportMethods } from './client/transport';
export { createMemoryKeyValueStore } from './client/kv';
export type { KeyValueStore, MemoryKeyValueStore } from './client/kv';

export { CLEARABLE_KEYS, PATCHABLE_KEYS, decodePatch, encodePatch } from './validation';
export type { WireBatch, WireBatchOperation, WirePatch } from './validation';

export interface LocalClientBundle<S extends KeyValueStore = MemoryKeyValueStore> {
  client: SyncClient;
  transport: InProcessTransport;
  store: S;
  token: AccessToken;
}

/**
 * Wires a SyncClient to an in-process backend as `userId` (simulated sign-in).
 * The UI and rota streams can use this as their repository until a hosted backend is approved.
 */
export function connectLocalClient<S extends KeyValueStore = MemoryKeyValueStore>(
  backend: MemoryBackend,
  userId: UserId,
  options: Partial<Omit<SyncClientOptions, 'transport' | 'store'>> & { online?: boolean; store?: S } = {},
): LocalClientBundle<S> {
  const token = backend.auth.issueToken(userId);
  let current: AccessToken | null = token;
  const transport = createInProcessTransport(backend, { getToken: () => current, online: options.online ?? true });
  const store = (options.store ?? createMemoryKeyValueStore()) as S;
  const { online: _online, ...rest } = options;
  void _online;
  const client = createSyncClient({ ...rest, transport, store });
  const originalSignOut = client.signOut.bind(client);
  client.signOut = async () => {
    await originalSignOut();
    current = null;
  };
  return { client, transport, store, token };
}
