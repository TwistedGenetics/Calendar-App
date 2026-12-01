# rota-002: exact, revision-aware undo of rota imports

**Stream:** D (rota import) · **Status:** proposed · **Contract:** v0.1.0 → v0.2.0 (additive)

## Problem
`ImportReceipt.inverse` must undo an import exactly. With the v0.1 `BatchOperation` and `EventPatch` it cannot in two cases:
1. **Removed shifts (tombstones) cannot be revived.** When the user chose to remove a possible cancellation, the only inverse is a `create` of a copy with a **new ID**. Sync clients see a different event, and any reference to the old ID (notifications, a recurrence link) is lost.
2. **Optional fields cannot be cleared.** `EventPatch` is `Partial<...>`, so an update that added `breakMinutes`, `shiftCode` or `source` to an event that had none cannot be reversed.

## Workaround in v0.1 (local to packages/rota-import)
- The inverse of a removal is a create of a copy with a deterministic new ID (`restoredEventIdFor(batchId, eventId)`). Content, zone, location and notes are preserved.
- Updates never add `source` to an event that had none, so duplicate detection is not polluted after undo. `breakMinutes` and `shiftCode` can still be added and then stay after undo. This is rare, because it needs a manual event without those fields that the rota then changes.
- Before sending the inverse, `undo()` checks revisions. If any imported event changed since the import, it returns a `conflict` that lists `{ eventId, expectedRevision, actualRevision, deleted }`, and nothing is undone.

## Proposed change
```ts
type BatchOperation =
  | ...existing
  /** Revive a tombstone created by this client's batch; conflict if revision moved on. */
  | { op: 'restore'; id: EventId; expectedRevision: number };

/** null clears an optional field (location, notes, breakMinutes, shiftCode, source, recurrence). */
type EventPatch = Partial<...> & { [K in OptionalEventField]?: T[K] | null };
```
Server rules: `restore` is allowed only for the calendar owner (work calendars) or household members (family), with the same revision check as `update`. It produces revision + 1 with `deletedAt` cleared, and syncs as an update.

## Impact
- **Sync (C):** implement `restore` in the repository adapter, queue and RLS policies, and accept `null` in patches. This is the main cost.
- **UI (A):** none. Undo just becomes exact.
- **Engine (B):** none.
- **Contracts:** schema and types updated, plus a contract test: create → delete → restore keeps the ID.
