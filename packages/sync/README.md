# @synclife/sync

**Owner:** Stream C (Sync), branch `feature/sync`. Only this stream edits this folder.

Implements the contract's `RepositoryAdapter` (from `@synclife/contracts` v0.1) as a client with a local persistent cache and a durable operation queue, plus an authoritative in-process backend that simulates the hosted server. Browser-safe (no Node built-ins), so the UI can run the whole stack locally. Synthetic data only; no network calls. The PostgreSQL schema and RLS policies with the same rules live in [`backend/`](../../backend/README.md).

```
 UI / rota import                    (RepositoryAdapter from @synclife/contracts)
        |
 createSyncClient ── KeyValueStore   (cache: server snapshot + ordered queue + conflicts)
        |
   SyncTransport                     (createInProcessTransport today; HTTPS later)
        |
 createMemoryBackend                 (authoritative: token identity, AUTHZ_MATRIX, revisions,
                                      idempotency log, change feed, atomic batches, pairing)
```

## Quick start (UI and rota streams)

```ts
import { connectLocalClient, createFixtureSeed, createMemoryBackend } from '@synclife/sync';
import { IDS } from '@synclife/contracts/fixtures';

const backend = createMemoryBackend({ seed: createFixtureSeed() });      // shared synthetic fixtures
const { client, transport } = connectLocalClient(backend, IDS.jamie);   // simulated sign-in as Jamie

await client.start();                          // load cache, then sync if online
const events = await client.listEvents({ window: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' } });
const created = await client.createEvent(draft, { operationId: crypto.randomUUID() });
client.onSyncState((s) => render(s.status, s.pendingOperations, s.conflicts));
transport.setOnline(false);                    // offline simulation (writes queue; reads use the cache)
```

`client` is a `RepositoryAdapter`, so it can replace the UI's mock adapter one for one. Use one backend and two clients (`IDS.jamie`, `IDS.sam`) to demonstrate sharing and conflicts.

## Public API

| Export | Purpose |
| --- | --- |
| `createSyncClient({ transport, store, clock?, newOperationId?, keyPrefix?, autoSyncOnReconnect?, realtime?, clearOnRevocation? })` | Returns `SyncClient` (a `RepositoryAdapter` plus the methods below). |
| `createInProcessTransport(backend, { getToken, online? })` | Simulated network: JSON round trip, `setOnline()`, `injectFaults('drop-response' \| 'drop-request' \| 'server-error')`, `delivered` counters. |
| `createMemoryKeyValueStore()` | In-memory `KeyValueStore` (`get`, `set`, `delete`, `keys(prefix)`); pass the same instance to a new client to simulate an app restart. |
| `createMemoryBackend({ seed?, clock?, newId? })` | Authoritative backend (`BackendApi`, every call takes an access token) with `auth.registerUser`, `auth.issueToken`, `onChange` and test-only `inspect`. |
| `createFixtureSeed()` | Backend seed from `@synclife/contracts/fixtures` (plus a private second member and family calendar for the outsider's household, `SYNC_IDS`). |
| `connectLocalClient(backend, userId, options?)` | Convenience: issues a token, wires transport + store + client. Returns `{ client, transport, store, token }`. |
| `encodePatch` / `decodePatch`, `PATCHABLE_KEYS`, `CLEARABLE_KEYS` | Wire form of patches (see below). |

`SyncClient` extras beyond `RepositoryAdapter`: `start()`, `sync()`, `whenIdle()`, `getRejectedOperations()`, `dismissRejected(id)`, `getLastError()`, `signOut()`, `clear()`, `dispose()`.

## Behaviour

**Reads** (`listEvents`, `listCalendars`, `getSession`) are served from the cache, so they work offline. On first use while online, the client confirms the signed-in identity with the server and syncs first. `listEvents` window filtering is a conservative superset for all-day and recurring events; exact expansion is the calendar engine's job. Tombstones are returned only with `includeDeleted: true`.

**Writes** (`createEvent`, `updateEvent`, `deleteEvent`, `applyBatch`) are validated with the contract's strict validators, checked against the cached permissions (presentation only; the server re-checks everything) and checked against the visible revision. They are then written to the durable queue, applied optimistically and sent in order.
- Online: the result is the server's answer (server revision and timestamps), or its error.
- Offline (or after a transient failure): `ok` with the optimistic event (predicted revision, placeholder timestamps); `pendingOperations` counts it, and it replays in order on reconnect or the next `sync()`.
- Every write needs a caller-generated `operationId` (UUID). Repeating a call with the same ID returns the original outcome; reusing an ID for a different request is `invalid`. The server keeps a per-user idempotency log, so a retry after a lost response never applies twice.
- Clearing an optional field: pass the key with `undefined` (`{ location: undefined }`); on the wire it is `null`.
- Deleting is a soft delete (tombstone). Deleting an already-deleted event returns the tombstone (not a conflict). Updating a tombstone at its current revision restores it (that is how "keep my edit" works after the partner deleted).

**Conflicts** are never resolved silently. A revision mismatch on the server (or an online write against a stale cache) produces a `ConflictRecord` in `SyncState.conflicts` (an online caller also gets the `conflict` error with `current`). Later queued edits to the same event fold into the record's `local` intent. Resolve with `resolveConflict(operationId, { choose: 'local' } | { choose: 'remote' } | { merged: patch })`; local and merged are written against the remote revision you were shown, so if the remote changed again you get a new conflict.

**Rejected operations:** a queued write the server permanently refuses during background replay (for example permission lost, or a batch whose revisions changed) is removed from the queue, its optimistic effect disappears, and it is listed in `getRejectedOperations()` until dismissed. Batch conflicts are rejected whole (the rota stream should re-run compare and ask again).

**Pull and notifications:** `sync()` replays the queue, then pulls from the stored cursor; `pullChanges(cursor)` exposes the raw feed. Deletes arrive as tombstones. `subscribe()` receives the visible versions of changed events (local and remote; `cursor` is `''` before the first pull). `onSyncState()` fires on status (`online` / `offline` / `syncing`), pending count, conflict and `lastSyncedAt` changes. With `realtime` (default on) the client pulls when the backend signals new changes; with `autoSyncOnReconnect` (default on) it replays and pulls when the transport comes back online.

**Sign-out and revocation:** `signOut()` revokes the token (best effort) and calls `clear()`, which deletes every key under the client's prefix and resets memory, including pending operations (show `pendingOperations` before signing out). If the server reports `membership_revoked`, the cache is wiped automatically (`clearOnRevocation`). An expired token (`invalid_token`) keeps the queue and reports `getLastError()` until the user signs in again.

## Cache and queue design

Keys (prefix `synclife.sync.v1:`):

| Key | Contents |
| --- | --- |
| `meta` | user ID, household ID, change cursor, `lastSyncedAt`, last queue sequence number |
| `session` | user ID, household ID, both members' display names and initials |
| `calendars` | the household's three calendars |
| `event:<id>` | last server-confirmed event; tombstones without `notes` and `location` |
| `queue` | pending operations in order: operation ID, sequence, payload, attempts, enqueue time (informational only) |
| `conflicts` | unresolved conflicts: your intended change and the server version |
| `rejected` | operation ID, kind, event IDs and error only (no payloads) |

Not cached: access or refresh tokens (they belong in `PlatformServices.secureStorage`), invite codes, other households' data, the server's operation log. The visible state is always recomputed as *server snapshot + queue*, so a crash at any point loses nothing and replays nothing twice. Everything loaded from the store is re-validated; unreadable entries are dropped and a full re-pull is forced. The store itself is not encrypted by this package: platform implementations should use OS-protected storage.

## Security notes

- The client never sends a user ID or role. The transport attaches the token; the server derives identity and household membership from it.
- Client-side permission checks only make the UI responsive. The backend (and the RLS policies in `backend/`) enforce `AUTHZ_MATRIX`, cross-household isolation, strict payloads, revisions and server timestamps.
- Queued operations are only sent after the cached identity has been confirmed with the server; a different account on the same device wipes the previous cache instead of replaying it.
- Error messages never contain tokens or event content.

## Tests

From the repository root:

```sh
node --import tsx --test "packages/sync/tests/**/*.test.ts"   # backend + client (in-process)
node --import tsx --test backend/tests/rls.test.ts            # PostgreSQL RLS (needs local PostgreSQL)
```
