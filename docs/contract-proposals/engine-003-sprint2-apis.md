# engine-003: Sprint 2 engine APIs, ICS source and marker semantics

**Stream:** B (Engine). **Contract:** v0.2.0. **Status:** proposed, not merged. **Priority:** medium for 1 and 2, low for the rest. Nothing here blocks other streams: the engine exports everything below by name today.

## 1. Contract interfaces for the Sprint 2 functions
**Problem.** `findNextTogetherWindow`, `rankTogetherWindows`, `exportCalendarIcs`, `importIcs`, `detectShiftPattern` and `projectPattern` exist only as engine exports with engine-local types. The UI seam (`apps/ui/src/services/engine.ts`, `UiEngine = Pick<CalendarEngine, ...>`) cannot include them without importing engine types directly, and a second implementation (for example a server-side ICS export) has nothing to conform to.

**Proposal.** Add to `engine.ts` (additive):
```ts
export interface CalendarEngineV3 extends CalendarEngineV2 {
  findNextTogetherWindow(input: AvailabilityInput, after: Instant, options?: FindNextOptions): NextTogetherResult;
  rankTogetherWindows(days: DayAvailability[], preferences?: TogetherPreferences): RankedWindow[];
  exportCalendarIcs(calendar: Calendar, events: CalendarEvent[], options?: IcsExportOptions): IcsExportResult;
  importIcs(text: string, options: IcsImportOptions): IcsImportResult;
  detectShiftPattern(occurrences: Occurrence[], calendarId: CalendarId, options?: DetectOptions): PatternDetection;
  projectPattern(pattern: ShiftPattern, range: DateRange, options?: ProjectOptions): Projection;
}
```
with the types moved verbatim from `packages/calendar-engine/src/{together,ics/export,ics/import,pattern}.ts` (field docs included). The engine would then export `engine: CalendarEngineV3`.

**Impact.** UI: can widen `UiEngine`. Others: none.

## 2. `EventSource.type: 'ics-import'`
**Problem.** `importIcs` drafts carry no `source`, because `EventSource.type` is `'manual' | 'rota-import'`. Without a source, "undo this import" and duplicate detection for a re-imported file have nothing to key on.

**Proposal.** Add `'ics-import'` with `importBatchId` and `sourceFingerprint` (a hash of the file, never its content). The engine would set `source` only when the caller passes a batch id and fingerprint.

**Impact.** Sync (C): schema enum and database check constraint. UI (A): import preview and undo. Rota (D): none.

## 3. Absence kinds never block (documentation)
**Problem.** The v0.2 comment says all-day occurrences, including rota day markers, never block. It does not cover a timed `leave` or `rest` occurrence on a work calendar (for example "AL 13:00-17:00"), which the v0.1 engine treated as busy.

**Proposal.** Record in `RotaCoverage`'s comment: "`rest` and `leave` occurrences on work calendars never block, timed or all-day, and never count as work by default." The engine implements this from commit `18bade0`.

**Impact.** Documentation only. UI strips already treat markers as not busy.

## 4. ICS extension properties (documentation)
Record the engine's `X-SYNCLIFE-KIND`, `X-SYNCLIFE-SHIFT-CODE`, `X-SYNCLIFE-BREAK-MINUTES`, `X-SYNCLIFE-ZONE` and `X-SYNCLIFE-EVENT-ID` in `docs/INTERFACES.md`, so any other exporter (for example a backup tool in Stream C) writes the same names. They are ignored by other calendar apps.

## 5. `DayAvailability.wake` required (later)
The engine now sets `wake` on every day, unknown days included. Making it required in a later version would let the UI drop its own fallback. Not urgent.

## 6. Predictions are not events (documentation, owner awareness)
`projectPattern` returns `PredictedShift { prediction: true, confidence, draft }` and never writes. Proposed rule for INTERFACES.md: a prediction becomes an event only through the normal create flow after the user confirms it, with `source.type: 'manual'`. Predictions are never synced, never shown as real shifts, and never feed Together Time unless the user asks for "what if" availability.
