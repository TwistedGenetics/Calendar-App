# ui-001: Calendar rename (and optional shared colour) through the repository

Stream A (UI), against contract v0.1.0. Status: **proposed**, needs lead review. Nothing in `packages/contracts` was changed.

## Problem
The Calendars screen lets the owner of a work calendar (or either partner, for Family) rename it. In Phase 1 the new name was saved as a per-device preference, which is wrong: a name is shared household data and the partner should see it. `RepositoryAdapter` v0.1 has no calendar write, so the UI cannot do this through the contract.

## Proposed change
Add one method to `RepositoryAdapter` (and a matching server operation):

```ts
export interface CalendarPatch {
  name?: string;      // 1-40 characters after trimming (same rule as calendarSchema)
  color?: HexColor;   // only if the owner decides colours are shared (ISS-006)
}

updateCalendar(id: CalendarId, patch: CalendarPatch, meta: RevisionedWriteMeta): Promise<Result<Calendar>>;
```

Rules (as implemented by the UI mock in `apps/ui/src/adapters/mockRepository.ts`, `MockServer.updateCalendar`):
- Authorisation from the authenticated identity: work calendar -> owner only; Family -> either partner; anyone else -> `unauthorized`.
- Only `name` and `color` may be patched; any other key (for example `ownerId`, `kind`) -> `invalid`.
- `expectedRevision` mismatch -> `conflict` with the current calendar in `error.current`.
- Idempotent per `operationId`, like event writes.
- The result is delivered through the existing change feed (`ChangeSet.calendars`).

## Impact
- Contract: new type and method, version bump (0.2.0).
- Stream C: server operation plus RLS/policy test for the owner-only rule; include in the authorisation matrix tests.
- Stream A: already uses it when the adapter has it (`supportsCalendarUpdates()`); otherwise the UI shows "Renaming calendars isn't available with this connection yet" and keeps the old name.
- Colour: the UI keeps colour as a per-device viewer preference until the owner decides ISS-006; `color` in the patch is optional so that decision does not block this.
