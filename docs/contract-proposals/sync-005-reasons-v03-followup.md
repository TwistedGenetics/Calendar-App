# sync-005: error reasons still missing from `KnownErrorReason` (v0.3 follow-up)

Stream C (Sync), sprint 4, against contract v0.3.0. Status: **proposed**. Every change is additive (union members and doc comments only). `ContractError.reason` stays `string`, so nothing breaks before adoption. Nothing in `packages/contracts` was edited.

The lead offered to add `not_deleted` (coordinator note on sync-004 at 64936d7). **Please add it**, together with the reasons below. The sync server and the sync client already return all of them, and the UI may already meet them.

## 1. Data and restore (high priority: the UI meets these)

| `reason` | `code` | HTTP | When | Client / UI behaviour |
| --- | --- | --- | --- | --- |
| `not_deleted` | `conflict` | 409 | `restoreEvent` (or batch `restore`) on an event that is live. `current` carries the live event. | **Local check (online or offline):** the cache already knows the event is live, so nothing is queued or recorded. The UI shows `current` and treats this as "already restored", not as an error. **Replay of a queued restore** (the partner restored it first): recorded as a `ConflictRecord` with `local: { kind: 'restore' }`. Resolving with `'local'` writes nothing because the event is already back; `'remote'` keeps the server's version. |
| `event_deleted` | `conflict` | 409 | `updateEvent` (or batch `update`) on a tombstone. `current` carries the tombstone. | Offer "Restore", then edit (v0.2 rule: restore is explicit). On replay, a `ConflictRecord` with `local: { kind: 'update' }`. |
| `id_in_use` | `conflict` (same household, `current` given) or `invalid` (another household's ID, or a purged one; nothing about it disclosed) | 409 / 400 | `createEvent` with an ID that exists, or that was purged after the retention period (ADR-021) | Programming error or a stale replay. The queue rejects it (`SyncState.rejected`); a purged event is never resurrected. |
| `revision_mismatch` | `conflict` | 409 (client only) | Local optimistic check: the cache has a newer revision than `expectedRevision`. | As any revision conflict: the `ConflictRecord` is recorded locally without sending. |
| `operation_id_reused` | `invalid` | 400 | An operation ID sent again with a different request | Programming error; rejected. |

## 2. Sync cursor (ADR-021)

| `reason` | `code` | HTTP | When | Client behaviour |
| --- | --- | --- | --- | --- |
| `cursor_expired` | `invalid` (`issues[0].path` = `'cursor'`) | 400 | The cursor predates the last tombstone purge. PostgreSQL: `SL422` with HINT `cursor`. | The sync client re-pulls from the start and drops cached events the full pull no longer mentions. Never shown to the UI. |
| `invalid_cursor` | `invalid` (path `'cursor'`) | 400 | The cursor belongs to another household, or is malformed | The same full re-pull. |

## 3. Sessions (ADR-020; protocol in docs/sync/SESSIONS.md)

| `reason` | `code` | HTTP | When | Client behaviour |
| --- | --- | --- | --- | --- |
| `invalid_token` | `unauthorized` | 401 | The access token is unknown, expired or revoked | The session manager renews once and retries; otherwise signed out. |
| `invalid_credentials` | `unauthorized` | 401 | Wrong e-mail or password | UI: the message. |
| `proof_stale` | `unauthorized` | 401 | The refresh proof's `iat` is outside the skew window; `current: { serverTime }` | The session manager corrects its clock offset and retries once. The UI never sees it. |
| `proof_replayed` | `unauthorized` | 401 | The refresh proof was already used | The local session ends (fail-safe). |
| `refresh_rotated` | `conflict` | 409 | Another tab renewed with the same refresh token moments ago | Re-read storage. The UI never sees it. |

## 4. Accounts, pairing, backup and HTTP (documentation only; already returned since sprint 2/3)

- **Accounts and pairing:** `not_a_member`, `signup_refused`, `invite_not_found`, `self_invite`, `already_member`, `household_not_pending`.
- **Backup:** `backup_format`, `backup_other_household`.
- **HTTP, all `invalid` / 400 or 415:** `malformed_json`, `body_too_large`, `unsupported_media_type`.

## 5. Proposed change

1. Extend `KnownErrorReason`, grouping the new members under the same comments as today:
   - `'not_deleted' | 'event_deleted' | 'id_in_use' | 'revision_mismatch' | 'operation_id_reused'` (data);
   - `'cursor_expired' | 'invalid_cursor'` (sync);
   - `'invalid_token' | 'invalid_credentials' | 'proof_stale' | 'proof_replayed' | 'refresh_rotated'` (sessions);
   - `'not_a_member' | 'signup_refused' | 'invite_not_found' | 'self_invite' | 'already_member' | 'household_not_pending'` (pairing);
   - `'backup_format' | 'backup_other_household'` (backup);
   - `'malformed_json' | 'body_too_large' | 'unsupported_media_type'` (HTTP).
2. Add to the `restoreEvent` doc comment: *"An event that is not deleted: `conflict` with reason `not_deleted` and `current`; nothing is queued."*

**Impact:**
- **UI (Stream A):** handle `not_deleted` as "already restored" on the undo path, and `event_deleted` as "restore first".
- **Sync:** none (already emitted and tested: `packages/sync/tests/offline-restore.test.ts`, `retention.test.ts`, `sessions-client.test.ts`; `backend/tests/server-sessions.test.ts`, `server-v03.test.ts`, `rls.test.ts`).
- **Rota import:** none.
