# Contract proposal sync-001: patch semantics and missing validators

**Stream:** C (Sync). **Status:** proposed, for lead review. **Contract:** v0.1.0 to v0.2.0 (additive).

## Problem

1. `EventPatch` is `Partial<...>`, so the only way to remove an optional field (for example `location`) is an own key set to `undefined`. JSON drops `undefined`, so over any real transport a client cannot clear a field.
2. The contract exports strict validators for drafts, events, calendars and draft batches, but not for the other trust-boundary inputs: `EventPatch`, `WriteMeta` / `RevisionedWriteMeta`, `WriteBatch` and `EventQuery`. Every implementation (sync, the UI mock, rota import) would otherwise write its own, with different strictness.
3. Two tombstone behaviours are implied but not written down: deleting an already-deleted event, and editing an event the partner deleted ("keep my edit" in the conflict UI).

## Proposed change

- **Wire semantics for patches:** in a serialised patch, `null` means "remove this optional field". Only `location`, `notes`, `breakMinutes`, `shiftCode`, `recurrence`, `recurrenceOf` and `source` may be `null`; required fields may not. In-process, `{ key: undefined }` means the same and is encoded as `null`. Keep the TypeScript type as is, and add `encodePatch` / `decodePatch` helpers.
- **Validators in `schemas.ts`** (strict, unknown keys rejected):
  - `parseEventPatch(value)`: keys limited to the patchable fields (no `id`, `calendarId`, server-managed fields or anything else); non-empty; `null` only for the clearable keys; values validated after merging with the stored event (a timing change must supply the full new timing).
  - `parseWriteMeta`, `parseRevisionedWriteMeta`: exactly `{ operationId }` / `{ operationId, expectedRevision }`.
  - `parseWriteBatch`: `{ batchId, operations }`, 1 to 500 operations, each strictly shaped.
  - `parseEventQuery`: UTC window with end after start, optional `calendarIds`, `includeDeleted`.
- **Tombstone rules** (document in `repository.ts`):
  - `deleteEvent` on a tombstone returns the existing tombstone unchanged, whatever `expectedRevision` is (idempotent; nothing is lost).
  - `updateEvent` on a tombstone with `expectedRevision` equal to the tombstone's revision restores it (clears `deletedAt`, revision + 1). Any other revision is a `conflict`.

## Impact

- **Sync:** already implements all of the above locally (`packages/sync/src/validation.ts`, `events.ts`) and in SQL (`backend/migrations/0001_init.sql`). It would switch to the contract validators.
- **UI:** the mock adapter and edit dialog can use `parseEventPatch` and clear fields with `undefined`.
- **Rota import:** `parseWriteBatch` validates approve batches before they reach the repository.
- **Engine:** none.
