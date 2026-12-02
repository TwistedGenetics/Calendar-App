# ui-006: Rota import follow-ups found while moving the UI onto the real pipeline

Stream A (UI), against contract v0.2.0. Status: **proposed**. Nothing in `packages/rota-import` or `packages/contracts` was changed.

## 1. Rest-day markers in `compare()` (completes ui-004)
v0.2 adopted kind `rest`, but `compare()` still proposes nothing for `off` entries, and `checkProposal()` only accepts `shift`/`leave` additions. The approved Review Shifts screen says "This will … mark 1 rest day", so the UI currently appends marker creates (and deletes of markers a new shift replaces) to the **same** atomic batch through a repository wrapper passed to `approve()`, and extends the receipt's `applied` and `inverse` (`apps/ui/src/domain/rota.ts` `planRestMarkers`, `state/controller.ts` `importRota`).
**Proposal:** `compare()` proposes an all-day `rest` draft for each resolved `off` entry (duplicate if an identical marker exists), treats an existing marker on a date that now has a shift or leave as an update/replacement (never a possible cancellation), and `checkProposal()` accepts `rest`. The UI then deletes its workaround.

## 2. Day-per-row personal rotas
The extractor reads grids (dates across, people down). The owner's mockup sample is a personal sheet with one row per day (date | code | times). The UI feeds the pipeline a one-row grid of the same entries and keeps the photographed thumbnail.
**Proposal:** support personal day-per-row sheets in `layout.ts` (no person row needed; `personRow` = the sheet).

## 3. Machine-readable provenance on `FieldEvidence`
The review must show problems but not provenance. The UI filters notes by text ("Printed on the rota.", "From your template for X.", "Entered by you.").
**Proposal:** optional `FieldEvidence.source?: 'printed' | 'template' | 'user' | 'inferred'`, so the UI stops matching wording.

## 4. Inverse for removed events
Undo still re-creates removed shifts as copies (new IDs). With v0.2 `restore` in batches, `approve()` can emit `{ op: 'restore' }` (rota-002). The UI already emits `restore` for its own marker deletions when the repository restores natively.
