# sync-004: restore fidelity as a contract rule, new error reasons, and an option for offline restore

Stream C (Sync), sprint 3, against contract v0.2.0. Status: **proposed**, for the v0.3 plan (ISS-035). All changes are additive. Nothing in `packages/contracts` was edited.

## 1. Restore fidelity as a repository rule (SL-DATA-001, ISS-031)
**Problem.** `RepositoryAdapterV2` says how `restoreEvent` checks revisions, but not what comes back. Until sprint 3, the sync client cached tombstones without `notes` and `location`, so a restore applied from the cache (queued, or after a restart) was incomplete. The server and PostgreSQL always kept tombstones complete.

**Proposal.** Add rule 6 to the `RepositoryAdapterV2` doc comment: *"A tombstone keeps every field of the deleted event. `restoreEvent` (and the batch `restore` operation) returns the event exactly as it was deleted: only `revision`, `updatedBy` and `updatedAt` change, and `deletedAt` is removed. Caches keep tombstones whole."* Add a contract test: create an event with every optional field, delete it, restore it, and compare every field except those three.

**Impact.** Sync: already true (client, core, SQLite and PostgreSQL; tests in `packages/sync/tests/restore-integrity.test.ts`, `cross-rota-undo.test.ts`, `backend/tests/server-restore.test.ts` and `rls.test.ts`). UI: the mock repository must keep tombstones whole too. Rota import: none (its inverse already relies on this). Privacy note: deleted content stays in device caches until sign-out, as it does on the server; a tombstone retention period is an owner decision (ISS-025).

## 2. Reason registry additions (extends sync-003 section 2)
| `reason` | HTTP | `code` | Meaning | Client behaviour |
| --- | --- | --- | --- | --- |
| `server_busy` | 503 + `Retry-After` | `unknown` | Server-wide capacity reached: password-hashing queue full (SL-SEC-003), or the global realtime stream cap (SL-SEC-004). | Transient: retry later; queued writes are kept. UI copy: the message ("The server is busy. Try again in a moment."). |
| `https_required` | 403 | `unknown` | A production server received a request that did not arrive over HTTPS (SL-SEC-001). | Transient for the queue (a server or proxy configuration problem, not a problem with the operation). UI copy: "This server only accepts HTTPS. Use its https:// address." |

`code: 'unknown'` is deliberate: the client keeps queued operations for `unknown` and drops (rejects) them for `unauthorized`/`invalid`. A misconfigured proxy must not cause permanent loss of queued edits.

## 3. Option for review: queue `restoreEvent` while offline
Contract v0.2 rule 2 makes `restoreEvent` return `offline` when offline, so a user who deletes an event while offline cannot undo it until they reconnect. The client already persists, replays and reconciles a queued restore: a restore whose send fails stays queued and replays idempotently, and its optimistic view is complete. This is tested with lost requests, lost responses and restarts. A restore is revision-checked, so replaying it later cannot overwrite anything; a conflicting replay is reported in `SyncState.rejected` (kind `restore`) and the partner's version is shown.

**Proposal for v0.3 (owner and reviewer decision):** allow offline `restoreEvent` to be queued like the other single writes (optimistic result returned), and add `{ kind: 'restore' }` to `ConflictRecord.local` (sync-003 section 3) so a conflicting replay can be resolved instead of only reported. Batches (`applyBatch`, so rota-import undo) stay online-only.

**Impact.** UI (Stream A, ISS-031 offline path): an "Undo" toast works offline, and the UI shows the pending state. Sync: remove the offline check in `restoreEvent` and record restore conflicts. Rota import: none.
