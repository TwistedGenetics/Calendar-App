# ui-004: Rota rest-day markers ("Sam – OFF")

Stream A (UI), against contract v0.1.0. Status: **proposed**, needs lead review. Nothing in `packages/contracts` was changed.

## Problem
The owner's mockup shows published rest days as calendar entries ("Sam – OFF", "Jamie – OFF") and its Review Shifts screen imports an "Off" row as one of the "5 Shifts". The contract has no way to say "this all-day event is a rota rest day", so each stream has to guess:

- **UI (this pass):** a rest day is an all-day event on the owner's work calendar with `kind: 'other'`, `title: 'OFF'`, `shiftCode: 'OFF'`; annual leave is the same with `kind: 'leave'`, `shiftCode: 'AL'`. Importing a rota creates these markers, treats an existing marker as a duplicate, replaces a marker when a shift is published for that day, and never removes a timed shift silently (the user still chooses keep or remove).
- **Rota import (Stream D, `compare.ts`):** an OFF entry produces no draft, so an existing OFF marker on that date would be listed as a *possible cancellation* ("Your row shows a rest day on this date."), the opposite of the UI's duplicate.
- **Engine (Stream B):** all-day occurrences never block availability and only `shift`/`work` count towards work hours, so markers are already harmless there. This should be guaranteed, not incidental.

## Proposed change
1. Document the marker shape in `packages/contracts` (model comment plus a zod refinement): an all-day event on a work calendar whose `shiftCode` matches the template's rest or leave code is a **rota day marker**. Optionally add `EventKind` `'rest'` so it no longer relies on `'other'`.
2. Rota import: an `off`/`leave` entry proposes a marker draft; an existing identical marker is a duplicate; a marker on a date that now has a shift is an update or replacement, never a cancellation prompt.
3. Engine: state in `calculateAvailability` and `calculateWorkHours` that markers never block and never count (current behaviour), with a test.
4. Fixtures: add one OFF marker to the shared synthetic fixtures so the streams test against the same shape.

## Impact
- UI: none beyond switching to the agreed kind if `'rest'` is added (one line in `domain/rota.ts` and `data/seed.ts`).
- Rota import: small change in `compare.ts`; benchmark unaffected (it measures extraction, not markers).
- Engine: tests only.
- Owner decision implied: rest days are shown as calendar entries, as in the mockup.
