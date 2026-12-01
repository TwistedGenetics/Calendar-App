# ui-002: Restore a deleted event without changing its identity

Stream A (UI), against contract v0.1.0. Status: **proposed**, needs lead review.

## Problem
Two UI flows must undo a delete:
1. "Deleted 'Dentist' - Undo" after deleting an event.
2. Undoing a rota import that removed shifts the user chose to remove (`ImportReceipt.inverse` must be "revision-aware inverse operations").

`BatchOperation` v0.1 only has `create`, `update` and `delete`. `update` cannot clear `deletedAt` (it is server-managed), and `create` with the tombstone's id is an id collision. So today the only contract-valid inverse of a delete is **re-creating the same content under a new id**, which is what the UI does (`copyAsDraft` in `apps/ui/src/model/mapping.ts`). That loses identity: anything keyed by event id (notifications, links, partner's open dialogs, duplicate detection by id) sees a different event, and the change feed shows a tombstone plus a new event instead of one event coming back.

## Proposed change
Add a restore operation, revision-checked like the others:

```ts
export type BatchOperation =
  | { op: 'create'; draft: EventDraft }
  | { op: 'update'; id: EventId; patch: EventPatch; expectedRevision: number }
  | { op: 'delete'; id: EventId; expectedRevision: number }
  | { op: 'restore'; id: EventId; expectedRevision: number }; // new

restoreEvent(id: EventId, meta: RevisionedWriteMeta): Promise<Result<CalendarEvent>>; // new
```

Semantics: only a tombstone can be restored (`not_found` otherwise); same authorisation as `delete`; `expectedRevision` must equal the tombstone's revision (`conflict` otherwise); the result has `deletedAt` removed, `revision + 1`, `updatedBy`/`updatedAt` set; idempotent per operation ID; delivered through the change feed.

## Impact
- Contract: new union member and method (0.2.0). `RotaAdapter.undo` / `ImportReceipt.inverse` can then use `restore` for removed shifts.
- Stream C: server operation, RLS test, replay support in the offline queue.
- Stream D: inverse batches for removals become `restore` instead of `create`.
- Stream A: switch `undo` (restore) and `applyImport` inverse from "create a copy" to `restore`; tests currently compare content because ids change, and would then compare ids again.
