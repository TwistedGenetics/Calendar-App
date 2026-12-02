# backend/ — self-hosted sync server, PostgreSQL migrations, RLS policies and test harnesses

**Owner:** Stream C (Sync). **Status: not provisioned.** Hosting is an owner decision (see [server/README.md](server/README.md#hosting-options-for-the-owner-to-decide-nothing-is-set-up)). Nothing here has been applied to any hosted database, and no cloud project, credentials or costs exist. Synthetic data only.

- **[`server/`](server/README.md)**: the working self-hosted sync server (Node built-ins only: `node:http`, `node:sqlite`, `node:crypto`) over the shared core in `packages/sync`. Tests: `backend/tests/server-*.test.ts`.
- **`migrations/`**: the same rules for PostgreSQL with row level security (for a Supabase/Postgres option), tested on a throwaway local cluster.

## Contents

| Path | What it is |
| --- | --- |
| `migrations/0001_init.sql` | Versioned schema: households, members, invites, calendars, events, operation log; constraints, triggers, row level security, column-level grants, write/pull RPCs and pairing RPCs. |
| `migrations/0002_contract_v02.sql` | Contract v0.2, additive and non-destructive: kind `rest`; updating a tombstone is a conflict and restore is explicit (`sync_restore_event`, batch `restore`); calendar rename (`sync_update_calendar`, owner/partner rules, revision-checked); paged feed `sync_pull_page(since, limit)`. |
| `migrations/0003_contract_v03.sql` | Contract v0.3, ADR-020 and ADR-021, additive and non-destructive: `leave_covers_work` column (stored, cleared with `null`, kept by tombstones and restore); `source` shape check allowing `ics-import` (validated against existing rows, else left `NOT VALID`); retention settings (default 30 days, 7-365), ID-only `purged_events`, `households.purged_seq`, `restore_expired` / `id_in_use` / `cursor_expired`, `sync_retention()`, operator-only `sl_maintenance()`; `session_families` and `refresh_tokens` (RLS on, no client access), revoked by `leave_household()` and `remove_partner()`. |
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
- **Retention (0003, ADR-021):** tombstones keep every field for the period in `sync_settings` (default 30 days, 7-365; one row, no client access). The operator runs `select public.sl_maintenance();` (cron or server housekeeping; not executable by `authenticated` or `anon`), which deletes older tombstones, keeps an ID-only marker in `purged_events` and raises `households.purged_seq`. A tombstone still named as `recurrenceOf.seriesId` by a remaining event is kept until that event goes too. Restore, update, delete or batch on a purged ID from the same household: `SL404` with `restore_expired` in the message (others get the plain not-found). Creating with a purged ID: `SL422` `id_in_use`. `sync_pull` / `sync_pull_page` with `0 < since < purged_seq`: `SL422` `cursor_expired` (HINT `cursor`); the client pulls from 0 and drops what the full pull no longer mentions. `sync_retention()` returns `{ "deletedEventDays": N }` for `Session.retention`.
- **Sessions (0003, ADR-020):** `session_families` (bound to a device-key thumbprint) and `refresh_tokens` (SHA-256 hex only, cascade with their family) are for a token-issuing server on PostgreSQL; see docs/sync/SESSIONS.md. RLS is on with no policies and no grants, so no client role can read or write them. `leave_household()` revokes the leaver's families and `remove_partner()` the partner's (`membership_revoked`); `sl_maintenance()` removes families expired or revoked over a day ago. With Supabase Auth instead, its own refresh-token rotation applies and these tables stay empty.
- **RPCs:** `sync_create_event`, `sync_update_event`, `sync_delete_event`, `sync_restore_event`, `sync_apply_batch` (atomic), `sync_update_calendar` are SECURITY INVOKER, so RLS, column grants and triggers apply; they add the per-user operation-ID idempotency log. Pairing functions are SECURITY DEFINER with `search_path = ''` and check `auth.uid()` themselves.

Error codes: `42501` unauthorised, `SL409` conflict (DETAIL holds the current event as JSON), `SL422` invalid input (`id_in_use`, `cursor_expired` as message prefixes), `SL404` not found (also for rows hidden by RLS, so there is no existence oracle; `restore_expired` prefix for a purged event of the caller's household), `SL401` pairing refusal, `23xxx` constraint violations.

## Threat-model boundary

`auth.uid()` reads `request.jwt.claim.sub`. On Supabase that is set by PostgREST from a verified JWT and clients cannot run SQL. The harness sets it directly to act as each user. Anyone with a raw SQL connection could set it too; that is outside the model (no client ever gets a database login).
