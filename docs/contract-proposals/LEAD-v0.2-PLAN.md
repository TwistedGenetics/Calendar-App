# Contract v0.2.0: consolidation plan (lead)

**Status:** draft for independent review (ChatGPT). Not implemented: per PARALLEL.md only the lead merges a coordinated version bump, after review. All changes are **additive** unless marked otherwise; v0.1 callers keep compiling.

Source proposals: engine-001, engine-002, sync-001, sync-002, rota-001, rota-002, ui-001, ui-002, ui-003, platform-001 (platform-002 and platform-003 need no contract change).

## 1. Patches and validators (sync-001, rota-002, ui-003 §4)
- **Adopt:** in `EventPatch`, `null` clears an optional field. Clearable: `location`, `notes`, `breakMinutes`, `shiftCode`, `recurrence`, `recurrenceOf`, `source`. Required fields can never be `null`. In-process `undefined` is never used to mean "clear".
- **Adopt:** strict validators `parseEventPatch`, `parseWriteMeta`, `parseRevisionedWriteMeta`, `parseWriteBatch` (1-500 operations), `parseEventQuery` in `schemas.ts`, used by every implementation instead of local copies.

## 2. Restoring deleted events (ui-002, rota-002; supersedes part of sync-001)
- **Adopt:** `restoreEvent(id, meta: RevisionedWriteMeta)` and `BatchOperation { op: 'restore' }`. Only a tombstone can be restored; same authorisation as delete; `expectedRevision` must equal the tombstone's revision; result clears `deletedAt`, revision + 1, and syncs as an update.
- **Lead decision (differs from sync-001):** restore is explicit. `updateEvent` on a tombstone returns `conflict` instead of silently restoring, so "keep my edit after a partner deleted" becomes restore-then-update in the conflict flow. Rationale: one obvious way to bring an event back, auditable in the change feed.
- **Adopt (sync-001):** `deleteEvent` on an existing tombstone is idempotent and returns the tombstone.
- Rota undo and UI undo switch from "create a copy" to `restore`, so identities are kept.

## 3. Observable sync semantics (ui-003, sync-002)
- **Adopt as documented rules in `repository.ts`:**
  1. Online `conflict` results are also recorded in `SyncState.conflicts`; batch conflicts are not (the caller re-plans).
  2. Offline single writes are validated and authorised locally, applied optimistically, queued durably and return the optimistic event. `applyBatch`, `pullChanges`, `resolveConflict` and calendar writes return `offline`.
  3. Replay keeps the original operation IDs and order; afterwards the adapter delivers all differences through `subscribe`.
  4. An optimistic create rejected on replay is retracted by delivering a tombstone.
  5. Online writes return the server's result (no optimistic event).
- **Adopt (sync-002):** `SyncState.rejected: RejectedOperation[]`, `SyncState.authProblem`, `dismissRejected()`, `clear()` (sign-out wipe), `ChangeSet.hasMore`, `ContractError.reason` (stable machine-readable reason such as `invite_expired`).
- **Adopt (ui-003, optional):** `ConflictRecord.base?: CalendarEvent` (the version the local edit started from) for a three-way conflict view.

## 4. Calendars and pairing (ui-001, sync-002)
- **Adopt:** `updateCalendar(id, { name }, meta: RevisionedWriteMeta)`; owner only for work calendars, either partner for Family; only `name` patchable. `color` is **deferred** until the owner decides ISS-006 (shared versus per-device colours).
- **Adopt:** new `pairing.ts` with `PairingAdapter` (account, create household, create/revoke/accept invite, leave, remove partner), as proposed in sync-002. Its UI belongs to Phase 3; the interface is frozen now so streams stop inventing their own.

## 5. Engine (engine-001, engine-002)
- **Adopt:** `expandEventsDetailed(events, window, { maxPerSeries? }) -> { occurrences, truncated }`; `expandEvents` unchanged.
- **Adopt as documentation:** the recurrence semantics (RFC 5545 DTSTART counts towards `count`; `count` before exceptions; Monday week start; months without the day skipped; wall-clock kept, gap shifted forward, overlap takes the earlier instant) and the availability semantics (buffers only for `shift`/`work` on work calendars; overnight evaluated in the input zone; **missing coverage entry = unknown every day**; busy blocks include buffers).
- **Adopt (optional parameters):** `calculateWorkHours(..., { kinds? })`, `DayAvailability.wake?`, `detectClashes(..., { sameCalendarOnly?, acrossCalendarsOnly? })`.

## 6. Rota import (rota-001)
- **Adopt:** `DraftBatch.zone`, `DraftBatch.codes` (template snapshot; never document text), `DraftBatch.coveredDates`; document `dateRange.end` as **inclusive**; `RotaWarning.code` gains `clock_change`; `ImportProposal.unresolvedReasons`.
- DraftBatch remains device-local: it contains rota evidence and is never synced.

## 7. Platform (platform-001)
- **Adopt:** `PlatformErrorCode` and `PlatformErrorShape` in contracts; `NotificationService.deliversWhenClosed`.
- **Lead decisions (no contract change):** platform-002 is a UI build change (in progress in the Stream A fidelity pass). platform-003: the UI takes `PlatformServices` from a root provider; the mobile build is a UI build target with a mobile entry file that imports the Capacitor plugins, owned by Stream E in `apps/mobile`.

## Rollout
1. Review by ChatGPT, then owner awareness (no product-visible change).
2. Lead lands v0.2.0 in `packages/contracts` with updated fixtures and contract tests (create, delete, restore keeps the ID; `null` clears; validator strictness).
3. Streams adopt in parallel, each in its own branch: sync (restore, rejected ops, pairing, calendar update, validators), rota (DraftBatch fields, restore in inverse), engine (detailed expansion, options), platform (error codes, `deliversWhenClosed`), UI (restore-based undo, rejected-ops UI, provider).
4. Lead integrates and re-runs the full suite, including the Postgres RLS suite.
