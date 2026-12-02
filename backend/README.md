# backend/ — self-hosted sync server, PostgreSQL migrations, RLS policies and test harnesses

**Owner:** Stream C (Sync). **Status: not provisioned.** Hosting is an owner decision (see [server/README.md](server/README.md#hosting-options-for-the-owner-to-decide-nothing-is-set-up)). Nothing here has been applied to any hosted database, and no cloud project, credentials or costs exist. Synthetic data only.

- **[`server/`](server/README.md)**: the working self-hosted sync server (Node built-ins only: `node:http`, `node:sqlite`, `node:crypto`) over the shared core in `packages/sync`. Tests: `backend/tests/server-*.test.ts`.
- **`migrations/`**: the same rules for PostgreSQL with row level security (for a Supabase/Postgres option), tested on a throwaway local cluster.

## Contents

| Path | What it is |
| --- | --- |
| `migrations/0001_init.sql` | Versioned schema: households, members, invites, calendars, events, operation log; constraints, triggers, row level security, column-level grants, write/pull RPCs and pairing RPCs. |
| `migrations/0002_contract_v02.sql` | Contract v0.2, additive and non-destructive: kind `rest`; updating a tombstone is a conflict and restore is explicit (`sync_restore_event`, batch `restore`); calendar rename (`sync_update_calendar`, owner/partner rules, revision-checked); paged feed `sync_pull_page(since, limit)`. |
| `local/supabase-emulation.sql` | **Local harness only.** Creates the roles (`anon`, `authenticated`, `authenticator`), `auth.users` and `auth.uid()` that Supabase provides. Never applied to a hosted project. |
| `tests/pg-harness.ts` | Starts a throwaway cluster (initdb + pg_ctl) in a fresh temp directory, unix socket only (`listen_addresses=''`, no TCP), and removes it afterwards. |
| `tests/rls.test.ts` | node:test suite run as Jamie, Sam, the outsider and other synthetic users. |

## Running the RLS tests

Needs the PostgreSQL server binaries (`initdb`, `pg_ctl`; found under `/usr/lib/postgresql/<version>/bin` or `PG_BIN`) and `psql`. Under root, the server runs as the `postgres` OS user (PostgreSQL refuses to run as root). If the binaries are missing the suite is skipped, not failed. It is not part of `npm test` or CI.

```sh
# from the repository root
node --import tsx --test backend/tests/rls.test.ts       # applies every migration in order
node_modules/.bin/tsc --noEmit -p backend/tsconfig.json   # typecheck the harness and the server
```

## Security model (same rules as `createMemoryBackend` in packages/sync)

- **Identity:** `auth.uid()` only. Clients never send a role or author; `created_by`, `updated_by`, `household_id`, `revision` on insert, timestamps and `change_seq` are set by triggers and have no insert/update column grant, so supplying them fails with `42501`.
- **Reads:** a user reads only the paired household of their active (non-revoked) membership. Outsiders and revoked members see nothing. `invites` has RLS with no policies (only the SECURITY DEFINER pairing functions touch it); `operation_log` rows are private to their user.
- **Writes:** events in a work calendar only by its owner; family events by either member. No hard deletes for anyone (no DELETE grant); deletion is a tombstone (`deleted_at`, set to server time).
- **Concurrency:** every event and calendar update must set `revision = old.revision + 1` (trigger), so a direct table write cannot silently overwrite a newer row (`SL409`). Since 0002, editing a tombstone is `SL409` (`event_deleted`); a restore clears `deleted_at` without changing anything else (`SL422` otherwise), then a normal update may follow.
- **Change feed:** a per-household `change_seq`, bumped under the household row lock, orders the feed; clocks never do. `sync_pull(since)` returns events (including tombstones) and calendars after `since`.
- **Pairing:** single-use invites, stored as SHA-256 hashes, default 24 h expiry (5 min to 7 days), one live invite per household; expired, revoked, used, self, already-member and third-member cases are refused (`SL401` with the reason as the message). A household never has more than two member rows; a paired household must have two members, two owner work calendars and one family calendar (deferred constraint trigger).
- **Revocation:** `remove_partner()` / `leave_household()` set `revoked_at`; access stops at the next statement. The remaining partner keeps read access to the removed partner's work calendar history (nobody can write it). See the limitations in docs/sync/REPORT.md.
- **RPCs:** `sync_create_event`, `sync_update_event`, `sync_delete_event`, `sync_restore_event`, `sync_apply_batch` (atomic), `sync_update_calendar` are SECURITY INVOKER, so RLS, column grants and triggers apply; they add the per-user operation-ID idempotency log. Pairing functions are SECURITY DEFINER with `search_path = ''` and check `auth.uid()` themselves.

Error codes: `42501` unauthorised, `SL409` conflict (DETAIL holds the current event as JSON), `SL422` invalid input, `SL404` not found (also for rows hidden by RLS, so there is no existence oracle), `SL401` pairing refusal, `23xxx` constraint violations.

## Threat-model boundary

`auth.uid()` reads `request.jwt.claim.sub`. On Supabase that is set by PostgREST from a verified JWT and clients cannot run SQL. The harness sets it directly to act as each user. Anyone with a raw SQL connection could set it too; that is outside the model (no client ever gets a database login).
