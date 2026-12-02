# ui-005: Engine functions the UI calls for Together Time and calendar export

Stream A (UI), against contract v0.2.0. Status: **proposed**. Nothing in `packages/contracts` was changed.

## Problem
Stream B is adding `findNextTogetherWindow`, `rankTogetherWindows` and an ICS export to `@synclife/calendar-engine`, but their signatures are not in the contract (`CalendarEngine` / `CalendarEngineV2`). The UI must call them without guessing.

## What the UI does now
`apps/ui/src/services/engineExtras.ts` feature-detects these exports and validates every result; anything missing, throwing or malformed falls back to the current behaviour (windows from `calculateAvailability`). Today none exist, so nothing changes.

## Proposed change (add to `CalendarEngineV2`, all pure, `now` passed in)
```ts
/** First free window ending after `after` (a window already running at `after` counts), or null when none is known in input.range. */
findNextTogetherWindow(input: AvailabilityInput, after: Instant): FreeWindow | null;
/** Free windows in input.range, longest first (ties: earlier first). */
rankTogetherWindows(input: AvailabilityInput, options?: { limit?: number }): FreeWindow[];
/** RFC 5545 text for one calendar: VEVENTs for live events (recurrence as RRULE/EXDATE, all-day as VALUE=DATE, TZID = event zone); tombstones excluded. */
exportIcs(input: { calendar: Calendar; events: CalendarEvent[]; generatedAt: Instant }): string;
```
Semantics the UI relies on: same `minWindowMinutes`, buffers and unknown-coverage rules as `calculateAvailability`; windows carry the existing structured `WindowReason`s (the UI words them).

## Impact
- Engine: signatures only (implementation already planned).
- UI: if Stream B lands different shapes, only `engineExtras.ts` changes.
