# rota-001: make DraftBatch self-contained for compare()

**Stream:** D (rota import) · **Status:** proposed · **Contract:** v0.1.0 → v0.2.0 (additive)

## Problem
`compare(batch, existing)` has no template argument, but turning a draft into an `EventDraft` needs three things the batch does not carry:
1. **Time zone.** Local `start`/`end` must become UTC instants in the template zone. Without the zone, a stored or reloaded batch cannot be compared safely.
2. **Code labels.** Event titles such as "Early" or "Night" come from the user's template. We deliberately never take titles from document text.
3. **Covered dates.** The dates the rota actually covers for the user's row. With only `dateRange` (min..max), the adapter cannot tell a blank cell from an unreadable header column. To stay safe it currently skips every "blank day" cancellation whenever any date is uncertain.

There is also some ambiguity in the contract:
- Whether `dateRange.end` is inclusive. The implementation and UI treat it as **inclusive**.
- Why a draft ID is in `unresolvedDraftIds` when `draft.unresolved` is empty. Today this happens when a wall-clock time falls in a DST gap or overlap, or when the template is unknown.

## Workaround in v0.1 (local to packages/rota-import)
- The adapter caches the template from `extract()`. Callers can also use `createRotaAdapter({ templates })` or `registerTemplate()`. If `compare()` gets a batch whose template is unknown, it marks every draft unresolved and `blocked: true`, so nothing can be imported.
- Blank-day cancellations are skipped when any draft has a null date or any `ambiguous_date` warning exists.
- DST problems produce a `RotaWarning` with code `other` that mentions the clock change, and the draft goes into `unresolvedDraftIds`.

## Proposed change (additive)
```ts
interface DraftBatch {
  // ...existing fields
  /** IANA zone of the template used for extraction. */
  zone: IanaZone;
  /** Snapshot of the template codes used (owner's own data, not document text). */
  codes: { code: string; label: string; kind: 'shift' | 'off' | 'leave' }[];
  /** Every date the user's row covers, including blank cells; excludes unreadable columns. */
  coveredDates: LocalDate[];
}
/** dateRange.end is INCLUSIVE (document it). */

type RotaWarning['code'] = ... | 'clock_change';

interface ImportProposal {
  // ...existing fields
  /** Why each unresolved draft is blocked. */
  unresolvedReasons: Record<Uuid, ('missing_fields' | 'dst_gap' | 'dst_overlap' | 'template_unavailable')[]>;
}
```

## Impact
- **UI (A):** can show "the clocks change during this shift" and explain blocked rows without inferring reasons. No breaking change.
- **Sync (C):** none. DraftBatch is never synced, because it contains rota evidence and stays on the device.
- **Engine (B):** none. It could reuse `zone` for availability coverage (`knownUntil` from `coveredDates`).
- **Contracts:** the zod `draftBatchSchema` gains three fields, and `ImportProposal` gains `unresolvedReasons`.
