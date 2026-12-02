# rota-004: the "leave replaces work" decision, and the time undo is checked at

Stream D, sprint 4. Status: **proposed** (additive; implemented in `@synclife/rota-import` behind its own extended types until the lead decides).

## 1. `ApprovalDecisions.leaveCoversWork?: Uuid[]`

**Problem.** Contract v0.3 adds the event field `leaveCoversWork` (ISS-060, review 02): `true` only when the calendar's owner explicitly confirmed that an all-day leave replaces the work recorded on those days; never inferred. A rota import is where most leave enters a work calendar, and the review screen is where the owner looks at each leave day. `ApprovalDecisions` has no way to carry that confirmation into the one atomic import batch, so today the UI would need a second write after the import (not atomic, and not covered by the import's undo).

**Proposal (additive).**

```ts
export interface ApprovalDecisions {
  excluded: Uuid[];
  removeCancelled: string[];
  /** rota-004: draft IDs of all-day leave the user explicitly confirmed replaces their work on those days. */
  leaveCoversWork?: Uuid[];
}
```

**Rules (as implemented in `approve()`).**
1. Every ID must be the draft ID of an all-day `leave` entry in the proposal (an addition, an update, or a duplicate of leave already in the calendar) that is not excluded. Anything else (a shift, an excluded entry, an unknown ID, a non-array) is `invalid` and nothing is written.
2. Addition: the created event gets `leaveCoversWork: true`. Update: the patch also sets `leaveCoversWork: true` unless the event already has it. Duplicate: a one-field update `{ leaveCoversWork: true }` (skipped when already true). All in the import's single atomic batch.
3. Absent from the list: the field is not written at all. An earlier confirmation on an existing event (made in the event editor) is left as it is; the import never clears it.
4. Never inferred: `compare()` never puts the field in a draft, and `approve()` refuses a proposal whose drafts carry it (`invalid`), so it cannot be smuggled in through a proposal.
5. Undo is exact: the inverse clears it with `null` (it is in `CLEARABLE_EVENT_FIELDS`), and a removed event's restore patch includes it.

**Why not a `DraftShift` field.** A `DraftBatch` is extraction output: it describes what the document says. Whether leave replaces work is the owner's decision about their calendar, not something the rota states, so it belongs with the other decisions.

**Impact.** No schema change elsewhere (`ApprovalDecisions` has no validator in `schemas.ts`; `approve()` validates it). UI (A): a "this leave replaces my shifts on these days" choice on all-day leave rows in the review, off by default. Engine (B): reads the event field as specified in v0.3.

**Today.** `@synclife/rota-import` exports `RotaApprovalDecisions extends ApprovalDecisions { leaveCoversWork?: Uuid[] }` and `RotaImportAdapter.approve()` accepts it. Tests: `packages/rota-import/tests/v03-rota.test.ts`.

## 2. `RotaAdapter.undo(receipt, repo, meta: WriteMeta & { now?: Instant })`

**Problem.** ADR-021: undo of an import older than `Session.retention.deletedEventDays` (default 30) is unavailable. `undo()` checks this before writing anything and answers `not_found` with reason `restore_expired`. That needs the current time. The contract's `undo()` has only `WriteMeta`, so the adapter would fall back to the device clock, which a host with an injected clock (the UI's tests run at a fixed `NOW`) does not expect.

**Proposal (additive).** `meta.now?: Instant` on `undo()`, as `approve()` already has. When absent, the adapter uses its `now` option and then the device clock. `RepositoryAdapter.applyBatch` receives only `{ operationId }`.

**Integration note for the UI (A).** `apps/ui/src/state/controller.ts` calls `rota.undo(receipt, repo, { operationId })` and approves with its injected clock. Please pass `now: toInstant(now())` to `undo()` too (or create the adapter with `now`). Otherwise tests that approve at a fixed `NOW` of 1 December 2026 and undo with the device clock start failing with `restore_expired` once the real date is more than 30 days later (from 31 December 2026).

**Helpers.** `undoAvailableUntil(receipt, session)` tells the UI when to stop offering undo; `deletedEventDays(session)` applies the ADR-021 default.
