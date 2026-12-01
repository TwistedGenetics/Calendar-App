# ui-003: Pin down the observable sync semantics the UI relies on

Stream A (UI), against contract v0.1.0. Status: **proposed**, needs lead review (mostly documentation of behaviour; one optional field).

The UI's mock adapter (`apps/ui/src/adapters/mockRepository.ts`) had to choose behaviour where `repository.ts` is silent. Stream C's real adapter should behave the same way, or the lead should pick different rules and both sides follow them. Each item lists what the mock does today.

## 1. Conflicts from online writes are also recorded
`updateEvent`/`deleteEvent` returning `conflict` while online also add a `ConflictRecord` (keyed by that `operationId`) to `SyncState.conflicts`, so `resolveConflict(operationId, ...)` works the same for immediate and replayed conflicts, and the sync status keeps showing the conflict until the user chooses. Batch conflicts are **not** recorded (the batch is all-or-nothing and the caller re-plans).
*UI fallback:* if a real adapter does not record them, the UI builds the record from `error.current` and resolves by re-issuing the write.

## 2. Writes while offline
- Single writes (`createEvent`, `updateEvent`, `deleteEvent`) are checked locally with the same validation and authorisation rules, applied optimistically, queued durably, and return `ok` with the optimistic event. `pendingOperations` counts them.
- `applyBatch`, `pullChanges`, `resolveConflict` and `updateCalendar` return `offline` (imports need the server to check the whole batch).
- On reconnect: `status` goes `syncing` then `online`; the queue replays in order with the original operation IDs; conflicts are recorded (item 1); the adapter then delivers every difference between its cache and the server through `subscribe`.

## 3. Retracting an optimistic create the server rejected
An optimistic create that fails on replay (for a reason other than conflict) never existed on the server. The mock delivers a **tombstone** for it (`deletedAt` set, `revision + 1`) so subscribers remove it. Proposal: make this the documented rule.

## 4. Clearing optional fields in a patch
`EventPatch` is `Partial<...>`, so there is no way to say "remove the location". The mock treats a key that is present with value `undefined` as "clear", but `undefined` does not survive JSON. Proposal: allow `null` for optional fields in `EventPatch` (`location?: string | null`), meaning "clear", and reject `null` for required fields.

## 5. Optional `base` on `ConflictRecord`
```ts
export interface ConflictRecord {
  // ...existing fields
  /** The version the local change was made against, when known. */
  base?: CalendarEvent;
}
```
With the base, the conflict dialog can say which side changed each field ("Sam changed When", "You changed Notes"). The UI already does this when it knows the base (editor saves, deletes); replayed offline conflicts lack it today.

## 6. Delivery order and authority
Changes delivered through `subscribe` are authoritative for that adapter and arrive in order; the UI replaces its copy with them. Results returned directly by write calls are applied only if their revision is not older than what the UI already has.

## Impact
Stream C: implement or counter-propose items 1-6. Contract: item 4 changes `EventPatch`; item 5 adds an optional field; the rest is documentation in `repository.ts`.
