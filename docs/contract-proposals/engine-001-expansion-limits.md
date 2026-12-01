# engine-001: report truncated recurrence expansion

**Stream:** B (Engine). **Contract:** v0.1.0. **Status:** proposed, not merged. **Priority:** low (no current caller hits the limit).

## Problem
`CalendarEngine.expandEvents(events, window): Occurrence[]` cannot tell the caller that a result is incomplete. The engine has to guard against runaway output (an unbounded daily series expanded over a century), so v0.1 of the engine stops emitting a series after `MAX_OCCURRENCES_PER_SERIES` (20,000) occurrences in one call. Today that cut is silent: the caller only sees fewer occurrences. No current UI view comes close (a month view of a daily series is about 31; two years is 730), but a future export or backup feature could.

## Proposed change (additive, backwards compatible)
```ts
export interface ExpandOptions {
  /** Per-series cap for this call. Default: the engine's MAX_OCCURRENCES_PER_SERIES. */
  maxPerSeries?: number;
}
export interface ExpansionResult {
  occurrences: Occurrence[];
  /** Series whose expansion hit the cap in this window (their later occurrences are missing). */
  truncated: EventId[];
}
interface CalendarEngine {
  // unchanged
  expandEvents(events: CalendarEvent[], window: TimeWindow): Occurrence[];
  // new
  expandEventsDetailed(events: CalendarEvent[], window: TimeWindow, options?: ExpandOptions): ExpansionResult;
}
```
`expandEvents` stays as it is (it returns `expandEventsDetailed(...).occurrences`).

## Impact
- **UI (A):** none required. It could show "showing the first N occurrences" for very long ranges.
- **Sync (C), rota import (D):** none. ICS/JSON export (later) should use the detailed form so it never exports a silently truncated series.
- **Engine (B):** small change. The current cap and the `truncated` bookkeeping already sit in one loop.

## Workaround in v0.1
The engine exports the `MAX_OCCURRENCES_PER_SERIES` constant. Callers that need a complete expansion over very long windows can split the window into chunks.
