// @synclife/sync - Stream C. Public API (documented in packages/sync/README.md).
//
//  Shared domain core (one implementation of every rule, any SyncStore):
//    createSyncCore({ store, clock, passwordHasher, sha256 }) -> SyncCore
//    createMemoryStore()                     -> in-memory SyncStore (the server has a node:sqlite one)
//  Backend (authoritative, in-process):
//    createMemoryBackend({ seed, clock })   -> MemoryBackend = SyncCore over a memory store
//    createFixtureSeed()                     -> BackendSeed built from @synclife/contracts/fixtures
//  Client (implements RepositoryAdapter from @synclife/contracts):
//    createSyncClient({ transport, store })  -> SyncClient
//    createInProcessTransport(backend, { getToken })
//    createMemoryKeyValueStore()
//  Connections (AuthAdapter + PairingAdapter + RepositoryAdapterV2, token in SecureStorage):
//    createRemoteConnection({ baseUrl, secureStorage, fetch?, now? }) -> self-hosted server (HTTP + SSE)
//    createLocalConnection(backend, { secureStorage })                -> in-process backend (demo)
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
  AuthGrant,
  BackendApi,
  BackendSeed,
  CalendarSetup,
  CreateHouseholdInput,
  CreateInviteInput,
  HouseholdBackup,
  HouseholdStatus,
  InviteFailureReason,
  InviteTicket,
  MemoryBackend,
  MemoryBackendOptions,
  Principal,
  RestoreSummary,
  SeedHousehold,
  SeedInvite,
  SeedUser,
  SyncCore,
  SyncCoreOptions,
} from './backend/types';

export { createSyncCore } from './core/core';
export { createMemoryStore } from './core/memory-store';
export type { MemoryStore } from './core/memory-store';
export type { CalendarRecord, EventRecord, HouseholdRow, InviteRow, MemberRow, OperationLogRow, PurgedEventRow, RefreshTokenRow, SessionFamilyRow, SessionRow, SyncStore, UserRow } from './core/store';
export { constantTimeEqual, createPbkdf2Hasher, newInviteCode, newSessionToken, normalizeInviteCode, sha256Hex } from './core/crypto';
export type { PasswordHasher } from './core/crypto';

export { createSyncClient } from './client/sync-client';
export type { QueuedOperationKind, RejectedOperation, SyncClient, SyncClientOptions } from './client/sync-client';
export { createInProcessTransport } from './client/transport';
export { UNAUTHENTICATED_METHODS, dispatchToBackend } from './client/transport';
export { HEALTH_PATH, PROTOCOL_VERSION, ROUTES, STREAM_PATH, decodeArgs, encodeRequest, statusFor } from './http/protocol';
export type { EncodedRequest, HttpVerb, RouteSpec } from './http/protocol';
export type { InProcessTransport, InProcessTransportOptions, SyncTransport, TransportFault, TransportMethod, TransportMethods } from './client/transport';
export { createMemoryKeyValueStore } from './client/kv';
export { createIndexedDbKeyValueStore } from './client/kv-indexeddb';
export { createHttpTransport, normaliseBaseUrl } from './client/http-transport';
export type { HttpTransport, HttpTransportOptions } from './client/http-transport';
export { createEventStream } from './client/event-stream';
export type { EventStream, EventStreamOptions } from './client/event-stream';
export { DEVICE_KEY_ID, SESSION_KEY, cacheDatabaseName, createLocalConnection, createMemorySecureStorage, createRemoteConnection, namespacedKey, serverNamespace } from './client/connection';
export type { Connection, LocalConnectionOptions, RemoteConnectionOptions } from './client/connection';
export { PERSIST_PREFIX, createIndexedDbDeviceKeyStore, createMemoryDeviceKeyStore, parseStoredSession } from './client/session-manager';
export type { DeviceKeyStore, StoredSession } from './client/session-manager';
export { DEFAULT_SESSION_POLICY, checkSessionPolicy, createRefreshProof, jwkThumbprint, parsePublicJwk, verifyRefreshProof } from './core/sessions';
export type { PublicJwk, RefreshProofClaims, SessionPolicy } from './core/sessions';
export { DEFAULT_DELETED_EVENT_RETENTION_DAYS, DELETED_EVENT_RETENTION_BOUNDS, REFRESH_PATH } from './core/core';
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
