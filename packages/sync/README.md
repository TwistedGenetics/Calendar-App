# @synclife/sync

**Owner:** Stream C (Sync), branch `feature/sync`. Only this stream edits this folder.

Implements contract **v0.2** (`@synclife/contracts`): `RepositoryAdapterV2`, `AuthAdapter` and `PairingAdapter`, as a client with a local persistent cache and a durable operation queue, plus the **one** domain core that enforces every rule. The same core runs in-process (demo backend, tests) and inside the self-hosted server ([`backend/server`](../../backend/server/README.md)), so they cannot drift. Browser-safe: no Node built-ins in this package. Synthetic data only.

```
 UI / rota import          (AuthAdapter, PairingAdapter, RepositoryAdapterV2 from @synclife/contracts)
        |
 createRemoteConnection / createLocalConnection   (token only in PlatformServices.secureStorage)
        |
 createSyncClient ── KeyValueStore        (cache: server snapshot + ordered queue + conflicts; IndexedDB in browsers)
        |
   SyncTransport                          (HTTP + Server-Sent Events, or in-process)
        |
 createSyncCore ── SyncStore              (identity from the token, AUTHZ_MATRIX, revisions, idempotency,
                                           change feed with paging, atomic batches, pairing, backups)
    memory store (demo)   |   node:sqlite store (backend/server)
```

## Quick start

Against the self-hosted server (the factory the UI codes against):

```ts
import { createRemoteConnection } from '@synclife/sync';

const { auth, pairing, repository, backup, close } = createRemoteConnection({
  baseUrl: 'https://synclife.home.example',      // http:// only for this machine, private addresses and *.local
  secureStorage: platform.secureStorage,          // session tokens live only here (namespaced per server)
});
const resumed = await auth.resumeSession();      // at start-up: a "stay signed in" session, or null
await auth.signUp({ email, password, displayName, persist: true });   // or auth.signIn({ email, password, persist })
await pairing.createHousehold({ name: 'Jamie & Sam', workCalendar: { name: 'Jamie Work', color: '#4389EE' } });
const { code } = (await pairing.createInvite()).value; // partner: pairing.acceptInvite({ code, workCalendar })
repository.onSyncState((s) => render(s.status, s.pendingOperations, s.conflicts, s.rejected, s.authProblem));
```

Demo mode (no server), same shape: `createLocalConnection(createMemoryBackend(), { secureStorage })`. For the v0.1 style with fixtures: `connectLocalClient(createMemoryBackend({ seed: createFixtureSeed() }), IDS.jamie)` still works.

## Public API

| Export | Purpose |
| --- | --- |
| `createRemoteConnection({ baseUrl, secureStorage, deviceKeys?, fetch?, now?, store?, syncIntervalMs?, allowInsecureHttp?, onContractMismatch? })` | `{ auth, pairing, repository, backup, close }` over HTTP. Realtime through Server-Sent Events read with `fetch` (the token goes in the `Authorization` header, never in a URL), reconnect with backoff and `Last-Event-ID` resume; connectivity probe while offline; background retry every 60 s. Default cache store: IndexedDB where available, otherwise memory. |
| `createLocalConnection(backend, { secureStorage, store?, now?, deviceKeys? })` | The same connection over the in-process backend. |
| `createMemorySecureStorage({ protection? })` | In-memory `SecureStorage` for tests and the web demo (`protection` lets tests act as a durable store). |
| `createIndexedDbDeviceKeyStore()`, `createMemoryDeviceKeyStore({ persistent? })`, `DeviceKeyStore` | Where a persistent session's non-extractable device key is kept (ADR-020). |
| `serverNamespace(url)`, `namespacedKey`, `cacheDatabaseName`, `SESSION_KEY`, `DEVICE_KEY_ID` | Per-server storage names (ui-008). |
| `DEFAULT_SESSION_POLICY`, `checkSessionPolicy`, `createRefreshProof`, `verifyRefreshProof`, `jwkThumbprint` | The session protocol, shared by client and server ([docs/sync/SESSIONS.md](../../docs/sync/SESSIONS.md)). |
| `createSyncClient({ transport, store, clock?, ... })` | `SyncClient`: `RepositoryAdapterV2` plus `start`, `sync`, `whenIdle`, `getRejectedOperations`, `getLastError`, `signOut`, `dispose`. |
| `createMemoryBackend({ seed?, clock?, newId?, passwordHasher?, pageSize? })` | The core over a memory store (`BackendApi` with `auth.registerUser`, `auth.issueToken`, `onChange`, `inspect`). |
| `createSyncCore({ store, ... })`, `createMemoryStore()`, `SyncStore` | The shared core and its storage interface (synchronous, transactional). |
| `createHttpTransport`, `createInProcessTransport`, `createEventStream` | Transports and the SSE reader. |
| `createMemoryKeyValueStore()`, `createIndexedDbKeyValueStore()` | Cache stores. |
| `ROUTES`, `encodeRequest`, `decodeArgs`, `statusFor` | HTTP protocol v1, shared with the server. |
| `sha256Hex`, `constantTimeEqual`, `createPbkdf2Hasher`, `newInviteCode`, `normalizeInviteCode` | Browser-safe crypto helpers used by the core. |
| `encodePatch` / `decodePatch`, `PATCHABLE_KEYS`, `CLEARABLE_KEYS` | Kept for v0.1 callers (see below). |

**Changed for v0.2 (behaviour visible to callers):**
- Patches: `null` clears a clearable field; `undefined` or an absent key leaves it unchanged (v0.1 used `undefined` to clear). `encodePatch` now drops `undefined` keys; `decodePatch` is the identity.
- `updateEvent` on a tombstone is a `conflict` (reason `event_deleted`); bring it back with `restoreEvent` (or the batch `restore` op). "Keep my edit" after the partner deleted (`resolveConflict(id, { choose: 'local' })`) sends an atomic restore + update.
- `applyBatch`, `restoreEvent`, `updateCalendar` and `resolveConflict` (except `{ choose: 'remote' }`) need the server: offline they return `offline` and queue nothing. Batch conflicts are returned, not recorded.
- Every `conflict` from `createEvent`/`updateEvent`/`deleteEvent` is recorded in `SyncState.conflicts` under the call's operation ID, including conflicts found against the local view. A plain `restoreEvent` conflict is only returned (there is no `ConflictRecord` form for it; proposal sync-003).
- `SyncState.rejected` and `SyncState.authProblem` are filled; `ConflictRecord.base` is set for replayed conflicts when the confirmed version the edit started from is known.
- A rejected optimistic create is retracted: subscribers get a tombstone for it.
- Errors carry `ContractError.reason` (`invalid_token`, `membership_revoked`, `household_not_paired`, `not_a_member`, `invalid_credentials`, `signup_refused`, `invite_*`, `event_deleted`, `not_deleted`, `revision_mismatch`, `id_in_use`, `operation_id_reused`, `invalid_cursor`, `rate_limited`, `forbidden`, `body_too_large`, `origin_not_allowed`, ...). The v0.1 `issues: [{ path: 'auth' | 'invite' }]` form is still sent.
- `pullChanges` returns pages (default 500 rows) with `hasMore`; `sync()` follows them to the end.
- Invite codes are `XXXXX-XXXXX-XXXXX-XXXXX` (Crockford base32, 100 random bits; case, spaces and hyphens are ignored when typed).

**Changed for v0.3 (sprint 4):**
- `restoreEvent` works offline (sync-004). It is checked and authorised against the cache, applied optimistically, queued durably under its operation ID, and returns the optimistic event. A replay that meets a newer revision becomes a `ConflictRecord` with `local: { kind: 'restore' }`; it never overwrites. `resolveConflict(id, { choose: 'local' })` restores at the current revision, or writes nothing if the event is already back; `'remote'` keeps the server's version. An event that is already live gives `conflict` with `not_deleted` and `current`, and nothing is queued. `applyBatch` stays online-only.
- Transport failures carry `reason` (`device_offline`, `network`, `timeout`, `server_error`, `bad_response`) and, for a response that arrived, `status` (ui-008). The codes are unchanged.
- One session and one cache per server. `createRemoteConnection` derives `synclife.session.v1:<ns>` and the IndexedDB name `synclife-sync-<ns>` from the normalised `baseUrl` (`<ns>` = 32 hex characters of SHA-256). The session stored under the old un-namespaced key is moved once (`migrateLegacySession`).
- Persistent sign-in (ADR-020). `signIn`/`signUp` take `persist`, which is honoured only when `secureStorage.protection` is not `'memory'` and the device-key store is durable. `resumeSession()` exists, and `AuthSession` has `persistent` and `renewableUntil`. Renewal is silent. **Without "stay signed in", recreating the connection or restarting the app needs a new sign-in.** `signOut` ends this device's session family on the server.
- Retention (ADR-021). `Session.retention` gives the period. Cached tombstones older than it are dropped. Restoring one gives `not_found` / `restore_expired`. An expired cursor triggers a full re-pull, and cached events the server no longer mentions are dropped, so a purged event never comes back.
- The v0.3 event fields (`leaveCoversWork`, source `ics-import`) are stored, cleared with `null` and synced like the other optional fields.
- `onContractMismatch` is called (default: `console.warn`) when the server's `contractVersion` (from `/v1/health`) has a different major version.

## Behaviour

**Reads** (`listEvents`, `listCalendars`, `getSession`) come from the cache, so they work offline. `listEvents` window filtering is a conservative superset for all-day and recurring events; exact expansion is the calendar engine's job. Tombstones only with `includeDeleted: true`.

**Single writes** (`createEvent`, `updateEvent`, `deleteEvent`) are validated with the contract validators, checked against cached permissions (presentation only; the server re-checks everything) and the visible revision, written to the durable queue, applied optimistically and sent in order. Online: the server's answer. Offline or after a transient failure: the optimistic event, replayed later with the same operation ID. The server keeps a per-user idempotency log, so a retry after a lost response never applies twice.

**Conflicts** are never resolved silently. Resolve with `resolveConflict(operationId, { choose: 'local' } | { choose: 'remote' } | { merged: patch })`; local and merged are written against the remote revision you were shown, so if it changed again you get a new conflict.

**Sign-out and revocation:** `auth.signOut()` revokes the token on the server (when reachable), then deletes it from secure storage and wipes the cache and queue. `membership_revoked` wipes the cache automatically and sets `authProblem`. An expired token (`invalid_token`) keeps queued writes until the same account signs in again; a different account on the device wipes the previous cache instead of replaying it.

## Cache and queue

Keys (prefix `synclife.sync.v1:`): `meta` (cursor, user and household IDs, last sync, queue sequence), `session` (names and initials), `calendars`, `event:<id>` (last confirmed version; tombstones keep every field, so restore and undo are exact: SL-DATA-001), `meta.format` (2; a cache without it is re-pulled once to replace older, redacted tombstones), `queue`, `conflicts` (with `base` when known), `rejected` (IDs, error code, message and reason only). Never cached: tokens, passwords, invite codes, other households' data. Everything loaded is re-validated; unreadable entries are dropped and a full re-pull is forced. The cache is not encrypted by this package: platform stores should use OS-protected storage.

## Tests

From the repository root:

```sh
node --import tsx --test "packages/sync/tests/**/*.test.ts"                                    # core, in-process backend and client
node --import tsx --disable-warning=ExperimentalWarning --test "backend/tests/server-*.test.ts" # real HTTP server (random port, temp SQLite)
node --import tsx --test backend/tests/rls.test.ts                                             # PostgreSQL RLS (needs local PostgreSQL)
```
