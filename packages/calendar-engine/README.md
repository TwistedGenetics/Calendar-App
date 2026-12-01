# @synclife/calendar-engine

**Owner:** Stream B (Engine), branch `feature/calendar-engine`. Only this stream edits this folder.

Pure, deterministic calendar engine: validation, DST-safe local time resolution, recurrence expansion, clash detection, availability (Together Time) and work hours.

Consumes `@synclife/contracts` v0.1. Do not redefine shared types; propose contract changes as described in [docs/WORKSTREAMS.md](../../docs/WORKSTREAMS.md).

Synthetic data only. No network calls, cloud services or real personal data.

The engine never reads the clock, never mutates its inputs and has no dependencies beyond the contract. Time-zone maths uses the platform tz database through `Intl.DateTimeFormat`, because Temporal is not available.

## API

```ts
import { engine } from '@synclife/calendar-engine';
// or: import { expandEvents, calculateAvailability, ... } from '@synclife/calendar-engine';
```

The package also exports these constants:

| Constant | Value |
| --- | --- |
| `MAX_OCCURRENCES_PER_SERIES` | 20,000 |
| `MAX_AVAILABILITY_DAYS` | 3,660 |
| `GOOD_DAY_MINUTES` | 180 |
| `LIMITS` | Field limits; they mirror the contract's zod schemas |
| `WORK_KINDS` | `shift`, `work` |

### `resolveLocalDateTime(date, time, zone, policy)`
Converts a local date and time in a zone to a UTC instant.

| Situation | Policy | Result |
| --- | --- | --- |
| Ambiguous (fall back) | `earlier` or `later` | That candidate |
| Ambiguous (fall back) | `reject` | `{ ok: false, reason: 'ambiguous', candidates: [earlier, later] }` |
| Non-existent (spring forward) | `shift-forward` | Moves forward by the gap (01:30 becomes 02:30 BST) with `adjusted: true` |
| Non-existent (spring forward) | `reject` | `nonexistent` |
| Malformed date or time, unknown zone, bad policy | any | `invalid` (never throws) |

- `adjusted` is true only for a gap shift.
- Forms should use `DEFAULT_DST_POLICY` and ask the user when the result is not `ok`.
- Instants are formatted `YYYY-MM-DDTHH:mm:ssZ`. Milliseconds appear only when non-zero.

### `expandEvents(events, window)`
Returns occurrences that intersect `[start, end)`, sorted by start, then end, then eventId.

**Recurrence (RFC 5545 semantics):**
- The first instance (DTSTART) always exists and counts towards `count`.
- `count` is applied before `exceptions`.
- Weeks start on Monday.
- Monthly on the 29th to 31st skips months that lack that day. Yearly on 29 Feb happens only in leap years.
- `byWeekday` limits daily rules and expands weekly, monthly and yearly rules.
- Each instance keeps the series' local start and end times in its zone. Times in a DST gap move forward and ambiguous times take the earlier instant. A Sat 21:00 to Sun 07:00 weekly night is therefore 9 h and 11 h on the two DST nights. The first instance keeps its stored instants.

**All-day occurrences** run from local midnight to local midnight in the event zone, so they last 23 h or 25 h on DST days.

**Tombstones and moved occurrences:**
- Deleted events (tombstones) are skipped. A deleted series hides its moved occurrences, so pass tombstones in.
- A live `recurrenceOf` event replaces the series instance on `originalStartDate`, even if the series forgot to list it as an exception. Tombstoned overrides do not suppress anything.
- Series occurrences have `eventId === seriesId`. Moved occurrences carry the moved event's `eventId` and the series' `seriesId`.

**Errors and limits:**
- Malformed events are skipped. A malformed window throws `RangeError`.
- At most `MAX_OCCURRENCES_PER_SERIES` occurrences are emitted per series per call (see proposal engine-001).

### `validateEvent(event | draft, { calendars, actingUserId? })`
Returns every issue at once as `{ path, code, message }`. Paths are dotted and match the zod paths.

- **Ownership:** `not_owner` is reported for:
  - a work calendar the actor does not own;
  - a family calendar of a household the actor is not a member of. Membership is inferred from the work calendars passed in.
- **Calendar:** `unknown_calendar` is reported for a missing calendar or one from another household.
- **Field limits:**
  - Title: 1 to 200 characters after trimming.
  - Location: up to 300 characters.
  - Notes: up to 5,000 characters.
  - Shift code: 1 to 12 characters.
  - Break: 0 to 1,440 minutes and shorter than the event.
  - Interval: 1 to 366.
  - Count: 1 to 5,000.
- **Recurrence sanity:**
  - `count` and `until` are mutually exclusive.
  - `until` is not before the start.
  - Weekdays and exception dates must be valid.
  - A moved occurrence must not repeat or point to itself.
  - An occurrence must not overlap the next one.

This is a presentation-level check, not a security boundary (ADR-004).

### `detectClashes(occurrences, { ignoreAllDay? })`
- Finds all overlapping pairs, across and within calendars, using a sweep line.
- `a` never starts after `b`. `overlapMinutes` is elapsed time.
- Touching, zero-length and duplicate occurrences never clash.
- `ignoreAllDay` defaults to `false`. Clash warnings should pass `true`.

### `calculateAvailability(input)`
Produces one entry per local date in `[startDate, endDate)` in `input.zone`.

- **Waking hours:** taken from `rules`. A `wakeEnd` at or before `wakeStart` means the next day.
- **Busy time:** every timed occurrence on a known calendar is busy. All-day occurrences never block.
- **Buffers:** `shift` and `work` occurrences on work calendars get travel time before and after, unless their location matches `travelExemptPattern`. If they end on a later local day than they start, they also get rest time after.
- **Windows and status:** windows shorter than `minWindowMinutes` are dropped. Status is `good` (at least 180 minutes), `limited` or `none`.
- **Unknown days:** a day after a partner's `knownUntil` is `unknown`, with no windows. So is every day for a work-calendar owner who has no coverage entry: missing coverage is never free.
- **Reasons and busy blocks:** reasons are structured `WindowReason` codes. Busy blocks include their buffers.
- **Input:** pass occurrences expanded at least one day beyond each end of the range.
- **Errors:** an invalid zone, dates, times, negative minutes, or a range of more than 3,660 days throws `RangeError`.

### `calculateWorkHours(occurrences, calendarId, window)`
- Counts `shift` and `work` occurrences whose start is in the window. Each is counted whole, so an overnight shift counts once.
- Durations are elapsed time, so DST nights come out at 9 h and 11 h.
- Breaks are capped at the shift length, and `worked = total - breaks`.

## How DST is handled
**Two clocks, never mixed.**
- *Civil* values (`src/civil.ts`) are local dates as epoch days and wall-clock readings as "wall ms". They carry no zone.
- *Instants* are UTC epoch ms.
- Recurrence and day iteration happen only in civil space.

**Conversion between them** happens in one place, `src/tz.ts`:
- `offsetAt` formats an instant with a cached `Intl.DateTimeFormat` and subtracts.
- `resolveWall` probes the offsets one day either side and keeps each candidate `wall - offset` only if it reproduces its own offset.
  - Two candidates mean the time is ambiguous. None means it is in a gap, and the shifted time is `wall - offset before the gap`.
  - A slower scan handles rarer cases, such as two transitions within 48 h.
- This covers half-hour DST (Lord Howe), +05:45 and −03:30 offsets, and Apia's skipped day in 2011.

## Decisions that differ from the Phase 1 prototype
- The travel exemption also applies to shifts. The prototype always gave shifts travel time, but the contract says "not for events whose location matches".
- Post-night rest applies to `work` blocks as well as `shift`.
- A work-calendar owner with no coverage entry is unknown on every day.
- Results are UTC instants with structured reasons instead of local `Date` values and English strings.

## Known limitations
- tz data comes from the runtime's ICU.
- No ordinal weekdays ("first Monday"), BYMONTH, BYSETPOS or RDATE.
- `validateEvent` sees one event at a time, so it cannot check that a series lists a moved occurrence's date as an exception.
- A timed `leave` event on a work calendar blocks Together Time.
- Truncation of very long expansions is silent (proposal engine-001).
- Validation messages are English. Key on `code` and `path`.

Contract proposals: [engine-001](../../docs/contract-proposals/engine-001-expansion-limits.md), [engine-002](../../docs/contract-proposals/engine-002-semantics-and-options.md).

## Tests
```sh
node --import tsx --test "packages/calendar-engine/tests/**/*.test.ts"   # from the repository root
```
The suite covers:
- shared fixtures (`DST_CASES`, `RECURRENCE_CASES`, `COVERAGE`, overnight and DST shifts, `AUTHZ_MATRIX`);
- other zones;
- property-style checks with fixed seeds against brute-force references;
- a performance sanity test.
