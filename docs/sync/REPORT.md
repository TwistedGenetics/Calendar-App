# Stream C (Sync) report

Written by the lead from the Stream C agent's hand-back report, because the agent's tool environment did not allow it to write report files. Figures marked "lead re-run" were reproduced independently. Public API: [packages/sync/README.md](../../packages/sync/README.md).

| | |
| --- | --- |
| Branch | `feature/sync` (from integration `087056e`) |
| Contract | v0.1.0 unchanged |
| Hosting | Nothing provisioned. Supabase proposed, **not approved** |

## Built
1. **`createMemoryBackend()`**: an authoritative, browser-safe, in-process server.
   - Households of exactly two members, with two owner work calendars and one family calendar; events with revisions and tombstones.
   - Per-user operation-ID idempotency log; per-household monotonic change feed with an opaque cursor; atomic batches.
   - Pairing with single-use, expiring invites; revocation (remove partner, leave, sign-out).
   - Identity comes only from the session token (AUTHZ_MATRIX, cross-household isolation). Drafts use the contract's strict validators; patches, metadata, batches and queries are validated strictly too.
2. **`createSyncClient({ transport, store })`**: implements `RepositoryAdapter`.
   - `KeyValueStore` cache and a durable ordered queue with unique operation IDs; optimistic apply; offline/online; ordered replay on reconnect; idempotent retries.
   - Conflicts become `ConflictRecord`s resolved explicitly (local, remote or merged); never last-write-wins.
   - `pullChanges` with tombstones, sync-state notifications, rejected operations, `clear()` and `signOut()`.
   - `createInProcessTransport` simulates the network (JSON hop, offline, lost responses, server errors); `createMemoryKeyValueStore` and `connectLocalClient` complete the local setup.
3. **`backend/`** (PostgreSQL; not deployed): `migrations/0001_init.sql`, `local/supabase-emulation.sql` (test harness only), and a throwaway-cluster harness (`tests/pg-harness.ts`, `tests/rls.test.ts`).
   - Tables, constraints (two members; two work calendars plus one family; owner must be a member; end after start; IANA zone), triggers (server-managed fields, revision +1, server-time tombstones, change sequence), row-level security, column grants, SECURITY INVOKER write/pull RPCs with idempotency and atomic batches, SECURITY DEFINER pairing RPCs.
   - Write policy: `can_write_calendar()` allows a write only for the caller's own household and only for the family calendar or a work calendar they own. No delete policy (deletes are tombstones). Invites have no policies at all.

## Cache (prefix `synclife.sync.v1:`)
`meta` (cursor, user and household IDs, last sync, queue sequence), `session` (names and initials), `calendars`, `event:<id>` (last confirmed version; tombstones without notes or location), `queue`, `conflicts`, `rejected` (IDs and errors only). Never cached: tokens, invite codes, other households' data. The visible view is the confirmed snapshot plus the queue, so a crash is safe; everything is re-validated on load.

## Security
- Requests never carry a role or author; smuggled fields are rejected (`invalid`, `42501`, `SL422`).
- Server checks are proven with direct API calls and a tampered client; client-side checks are presentation only.
- Identity is confirmed before any replay; a different account on the same device wipes the old cache instead of replaying it.
- Revocation takes effect on the next request and wipes the revoked client's cache.
- Invite codes have 122-128 random bits; SQL stores only their SHA-256 hash.
- Hidden rows return `SL404` in SQL (no existence oracle).
- Trust boundary: `auth.uid()` trusts the PostgREST-verified JWT claim.

## Tests
| Command (worktree root) | Result |
| --- | --- |
| `node_modules/.bin/tsc --noEmit -p tsconfig.json` and `-p backend/tsconfig.json` | 0 errors (lead re-run) |
| `node --import tsx --test "packages/sync/tests/**/*.test.ts"` | **71 passed, 0 failed** (authorisation 17, pairing and revocation 10, integrity 17, client 26, smoke 1; lead re-run) |
| `node --import tsx --test backend/tests/rls.test.ts` (PostgreSQL 16 throwaway cluster, unix socket only, deleted afterwards) | **24 passed, 0 failed** (lead re-run) |

Mutation check by the agent: weakening the update policy failed 2 RLS tests and removing the revision rule failed 1, so the suite is not vacuous; the migration was restored and passed 24/24 before commit. The RLS suite is not in `npm test` or CI because it needs PostgreSQL binaries.

## Decisions (for review)
1. Online writes return the server's result; offline writes return the optimistic event and replay in order later.
2. Delete is idempotent; an update at a tombstone's current revision restores it ("keep my edit" after a partner deletes).
3. On the wire, `null` clears an optional field.
4. A queued batch that conflicts is rejected whole (the rota flow should compare again).
5. Memory backend: a foreign row is `unauthorized`, a missing one `not_found`; SQL returns `SL404` for both.
6. The idempotency log stores successes only and re-checks the session on replay.
7. Rejected operations and error reasons live outside the contract for now (proposal sync-002).
8. In SQL, column grants and triggers protect server-managed fields on direct table writes too.

## Limitations
No HTTPS/Supabase transport yet; no automatic retry timer (retries on reconnect, realtime hint or `sync()`); change feed has no paging; no operation-log retention policy; SQL type-checks recurrence fields but not their contents; a signed-out or revoked device keeps its cache until it reconnects or calls `clear()`; `listEvents` window filtering is a conservative superset; at-rest encryption depends on the platform store; the memory backend keeps invite codes in plain text (memory only).

## Commits
`354d059` in-process backend with token-derived authorisation · `a21fc73` pairing, revocation and integrity tests · `e30e131` client RepositoryAdapter with durable queue, cache and conflicts · `d059fbb` PostgreSQL migration with RLS and throwaway-cluster harness · `0c5ccd7` public API docs and contract proposals

## Contract proposals
- sync-001: patch semantics (`null` clears); validators for patch, metadata, batch and query; tombstone rules.
- sync-002: `SyncState.rejected` and `authProblem`, `ContractError.reason`, `ChangeSet.hasMore`, a `PairingAdapter` interface.

## Owner decisions needed
Hosting provider; revocation policy (a removed partner's work calendar stays readable to the remaining partner, and the household cannot re-pair); operation-log retention period.
