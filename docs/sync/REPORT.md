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

---

# Sprint 2 (2 Dec 2026)

Written by the lead from the agent's hand-back; "lead re-run" figures were reproduced independently.

Branch `feature/sync` from `9ea9369`. Commits: `7af5099` one shared domain core, contract v0.2 in the client · `bff5a1d` self-hosted sync server (node:http + node:sqlite) and `createRemoteConnection` · `0aead88` SSE resume, stream caps, third member over HTTP · `096be7e` Postgres migration 0002 for v0.2, RLS suite 24 -> 29 · `a8e4bda` malformed path escapes are 400, `createLocalConnection` tested · `1333667` server README, sync v0.2 API, proposal sync-003.

**Tests (lead re-run):** typecheck (root and `backend/`) 0 errors; `packages/sync/tests` **85/85**; `node --import tsx --disable-warning=ExperimentalWarning --test "backend/tests/server-*.test.ts"` **44/44** (real HTTP, random port, temporary SQLite); `backend/tests/rls.test.ts` **29/29** on a throwaway PostgreSQL 16 cluster. Agent mutation check: removing the tombstone rule and the calendar-rename owner rule failed 2 RLS tests; restored, 29/29.

**Public API:** new `createRemoteConnection({ baseUrl, secureStorage, fetch?, now? })` -> `{ auth, pairing, repository, close }` (plus `backup`), `createLocalConnection`, `createMemorySecureStorage`, `createSyncCore`, `createMemoryStore`, `createHttpTransport`, `createEventStream`, `createIndexedDbKeyValueStore`, `ROUTES`. Kept: `createMemoryBackend`, `createSyncClient`, `createInProcessTransport`, `connectLocalClient`. Behaviour: `null` clears; updating a tombstone is a `conflict` (restore is explicit); offline `applyBatch`/`restoreEvent`/`updateCalendar`/`resolveConflict` return `offline`; invite codes `XXXXX-XXXXX-XXXXX-XXXXX`.

**Security (implemented and tested; lead spot-checked scrypt, constant-time compare and SQL parameterisation):** scrypt N=2^17, r=8, p=1, per-user salt (about 0.33 s per sign-up here); 256-bit session tokens stored as SHA-256, 30-day expiry, revoked on sign-out; hashed single-use expiring invites; identity and household from the token only; strict validation; parameterised SQL; per-IP and per-account rate limits on sign-in, sign-up and invites plus a per-IP ceiling; per-route body limits (413), 400 for malformed JSON, 415 for wrong content type; CORS allow-list (no wildcard, no credentials mode); security headers; logs carry only route template, status and duration; generic auth errors; database and backups created 0600; binds to 127.0.0.1 by default.

**Decisions:** one core on a synchronous transactional `SyncStore` (maps to SQLite and Durable Objects; README describes snapshot plus compare-and-swap for D1/Postgres); batches never queued; all single-write conflicts recorded; "keep my edit" after a partner's delete is an atomic restore + update; rate limiting reported as `unknown` with reason `rate_limited`; realtime allowed while waiting for the partner; backup restore is owner-scoped, never deletes, never takes author/timestamps/revision from the file.

**Limitations:** one server process per database (rate limits and streams in memory); IndexedDB cache untested (no IndexedDB in Node); no e-mail verification, password reset/change or account deletion; tokens not rotated within 30 days; plain HTTP on a home network exposes tokens unless TLS is added; browser origins must be listed exactly (a `null` origin cannot be allowed, so shells need real origins); offline sign-out cannot revoke the server token; restore only into the same household.

**Proposal sync-003:** `BackupAdapter`, a catalogue of `reason` values, a `restore` form of `ConflictRecord.local`, later account-lifecycle methods.

**Owner decisions:** hosting (self-host on the Mac with Caddy or Tailscale for HTTPS; Cloudflare Workers Free has a 10 ms CPU limit, too low for this scrypt cost; Supabase free is 0.5 GB and pauses after a week of low activity — figures from provider pages, see `backend/server/README.md`); account lifecycle (password reset needs an e-mail provider; deletion and retention); session lifetime and refresh tokens; whether a removed partner's work-calendar history stays readable.

---

# Sprint 3 (2 Dec 2026)

Written by the Stream C agent. Branch `feature/sync` from integration `70eda15`. Contract v0.2.0 unchanged; proposal sync-004 added.

**Commits:** `bd50070` cached tombstones keep every field (SL-DATA-001) · `cd504e7` cross-stream rota undo test · `e499641` restore fidelity over HTTP/SQLite and PostgreSQL · `77bb8bc` core password bounds · `2d0fda7` IP/proxy parsing, work limiter, validated scrypt records · `3b2dac8` server wiring (SL-SEC-001..004) · `1c5b34a`, `b6e5b79`, `710d34c`, `3f5cfb2` tests for SL-SEC-001..004 · `1d9d774` HOSTING.md, server README, sync-004.

**Tests (agent run, 2 Dec):** typecheck root, `backend/` and `npm run typecheck` 0 errors; `packages/sync/tests` 98/98; `backend/tests/server-*.test.ts` 89/89; `npm run test:rls` 30/30 (PostgreSQL 16 throwaway cluster); `npm test` 637/637, 0 skipped. Mutation checks: each fix was reverted in turn and the tests failed. Reverted were the tombstone redaction, the legacy-cache re-pull, the conflict cache update, the trusted-peer check, HTTPS enforcement, the bounded hashing queue, heartbeat clearing, backpressure and abort-listener removal.

**Security:** SL-SEC-001 deployment modes fail closed (exit 2, all problems listed); production is HTTPS only (TLS here, or a trusted proxy with `X-Forwarded-Proto: https`) and sends HSTS. SL-SEC-002: forwarded headers only from configured proxies, read from the right, validated, with fallback to the peer; IPv6 rate limits per /64. SL-SEC-003: 2 concurrent and 16 queued hashes, `503 server_busy` beyond that; input capped before hashing; stored scrypt records validated. SL-SEC-004: one-chunk stream queue, coalesced notifications, slow clients dropped, global cap of 64, every ending releases timers, subscriptions and listeners (counted in tests).

**Data integrity (SL-DATA-001):** client tombstones are cached whole; legacy caches are re-pulled once; restore and batch restore are exact on the server (core, SQLite over HTTP, PostgreSQL); a restore that conflicts caches the partner's version at once. The rota import (update + remove) then undo is exact everywhere, and is refused whole after a later edit. No rota-import change was needed.

**Hosting (ISS-044):** see [HOSTING.md](HOSTING.md). Recommendation for the owner: an always-on home device with Tailscale; fallback: Oracle Cloud Always Free in London.

**Limitations:** realtime and limits are in memory (one process per database); the TLS certificate is read at start (restart after renewal); offline `restoreEvent` still returns `offline` by contract (sync-004 option 3); deleted content stays in device caches until sign-out (retention is an owner decision).

# Sprint 4 (2 Dec 2026)

Written by the Stream C agent. Branch `feature/sync` from integration `26a345d`, with integration `36010a1` (contract v0.3.0) merged in `66ca0e5`. New proposal: sync-005.

**Commits:**
- `64936d7` sync-004: offline restore
- `974b5bd` ui-008: transport reasons and per-server namespaces
- `66ca0e5` merge of v0.3
- `8ca5ab1` v0.3 adoption, part 1
- `9eb38a0` ADR-020 persistent sign-in, SQLite schema v2
- `5b68ac7` ADR-021 retention in clients and over HTTP
- `0121edf` PostgreSQL 0003
- `611ad26` retention keeps a named series
- `17ae7d6` sync-005
- `e9ace79` lifetime and retention flags
- `1b59fa5` SESSIONS.md

**Tests (agent run, 2 Dec):**

| Command | Result |
| --- | --- |
| `packages/sync/tests` + `backend/tests/server-*.test.ts` | 245/245 |
| `npm run test:rls` | 35/35 |
| `npm run typecheck` | 0 errors |
| `npm test` | 805 passed, 2 failed, 2 skipped, 1 todo out of 810 |

- The two `npm test` failures are `apps/ui/tests/unit/switching.test.ts` ISS-030 and ISS-032. They wait on Stream A's ui-008 adoption: drop the UI's own key namespacing, and read `ContractError.reason` in `diagnose()`.
- The two skipped tests are the optional OCR tools.
- The todo is Stream A's ISS-031.

**Mutation checks:** each change below was reverted and the tests failed:
- reuse revocation, the thumbprint check and the proof replay cache;
- `cursor_expired` and reconciliation;
- the PostgreSQL `restore_expired` check, the `leave_covers_work` restore comparison, the cursor check, the source-shape `coalesce`, the membership revocation of session families, and the series rule;
- the series rule in the memory and SQLite stores.

**Protocol and decisions:** see [SESSIONS.md](SESSIONS.md) (lifetimes are an owner decision) and the server README (retention, upgrades, flags).

## Sprint 4, priority 5 and the beta kit (2 Dec 2026, after the hand-back)

- **Verification:** [SESSION-VERIFICATION.md](SESSION-VERIFICATION.md) maps requirements (a)-(f) to tests. There are 13 new end-to-end tests in `backend/tests/server-session-verification.test.ts`; each was mutation-checked against its guard (M1-M14, P1-P3).
- **Fixes made while verifying:**
  - F1: persistent sessions are stored under the `persist:` key that Stream E's PWA store keeps.
  - F2: leaving the household, or a `membership_revoked` answer, wipes the stored credentials at once.
  - F3: `resumeSession` uses the injected clock.
- **Beta kit:** [BETA-SERVER.md](BETA-SERVER.md) and `backend/beta/`.
  - `synclife-server.sh`, with launchd and systemd templates.
  - Checked backups.
  - A restore that refuses while the server runs, and then fences old cursors (`main.ts fence`).
  - Tests in `backend/tests/server-beta-kit.test.ts`; each guard was mutation-checked (K1-K8).
