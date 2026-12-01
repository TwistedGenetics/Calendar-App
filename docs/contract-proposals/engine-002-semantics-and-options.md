# engine-002: engine semantics to record in the contract, plus two small options

**Stream:** B (Engine). **Contract:** v0.1.0. **Status:** proposed, not merged. **Priority:** medium for items 1 to 3 (documentation only), low for items 4 to 6.

The v0.1 contract types are enough for the engine to work. Some behaviour is only implied by the types, so another implementation (a server-side check, for example) could reasonably choose differently. These items fix the meaning in the contract's doc comments. Items 4 to 6 add optional fields without breaking anything.

## 1. `LocalResolution.adjusted` (documentation)
Proposed doc comment: "`adjusted` is true only when the wall-clock time was changed, which means a non-existent time was shifted forward by the length of the DST gap. Picking a candidate for an ambiguous time under `earlier`/`later` is not an adjustment." The engine implements this today.

## 2. Recurrence semantics (documentation)
Add to `Recurrence` in `model.ts`:
- The event's own start (DTSTART) is always the first instance and counts towards `count`, even if it does not match `byWeekday` (RFC 5545).
- `count` is applied before `exceptions` are removed, so cancelling an instance does not extend the series (RFC 5545 EXDATE).
- Weeks start on Monday (WKST=MO) for weekly `interval` > 1.
- Monthly on a day that some months lack (29 to 31) skips those months. Yearly on 29 February happens only in leap years (no clamping).
- `byWeekday` with `monthly`/`yearly` means every such weekday in the month/year (RFC 5545 BYDAY expansion). Ordinals ("2nd Tuesday", "last Friday") are not supported in v0.1.
- Generated instances keep the series' local start and end wall-clock times in its zone. A time in a DST gap is shifted forward and an ambiguous time takes the earlier instant (RFC 5545 section 3.3.5).

## 3. Availability semantics (documentation)
Add to `AvailabilityRules`/`RotaCoverage` in `engine.ts`:
- Travel and rest apply to `shift` and `work` occurrences on work calendars only. Meetings and other kinds block time without buffers. The exemption pattern is matched against the occurrence's location for both kinds.
- "Ends on a later local day" is evaluated in `AvailabilityInput.zone`. An event that ends exactly at local midnight is not overnight.
- A work-calendar owner with **no** `RotaCoverage` entry is unknown on every day (missing coverage is never free). The same applies to an entry whose `knownUntil` cannot be parsed.
- `BusyBlock.start`/`end` include the travel and rest buffers.

## 4. Work-hours kinds (optional field)
`calculateWorkHours` counts only `shift` and `work` occurrences. Counting meetings too would double count the stand-ups that sit inside an office day. A partner whose work calendar holds only meetings would see zero hours. Proposal:
```ts
calculateWorkHours(occurrences, calendarId, window, options?: { kinds?: EventKind[] }): WorkHours; // default ['shift', 'work']
```
Also record in the doc comment that occurrences are counted whole in the window where they **start**, so an overnight shift is counted once.

## 5. Waking window on `DayAvailability` (optional field)
`wake?: { start: Instant; end: Instant }` would let the UI draw the waking-hours band on DST days without resolving the times again. The UI can already compute it with `resolveLocalDateTime(date, rules.wakeStart, zone, { ambiguous: 'earlier', nonexistent: 'shift-forward' })`.

## 6. Clash options (optional field)
`detectClashes(occurrences, { ignoreAllDay?, sameCalendarOnly?, acrossCalendarsOnly? })`. Today the UI can filter on `a.calendarId === b.calendarId` itself. The proposal only records that the default (`ignoreAllDay: false`) includes all-day occurrences.

## Impact
Items 1 to 3 change only comments, so nothing breaks. Items 4 to 6 are optional parameters or fields, and the engine can add them in one small commit after the lead bumps the contract version. UI (A) benefits from 5. Sync (C), rota import (D) and platform (E) are unaffected.
