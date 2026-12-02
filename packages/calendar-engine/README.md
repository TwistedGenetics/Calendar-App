# @synclife/calendar-engine

**Owner:** Stream B (Engine), branch `feature/calendar-engine`. Only this stream edits this folder.

Pure, deterministic calendar engine: validation, DST-safe local time resolution, recurrence expansion, clash detection, availability (Together Time), work hours, Together Time suggestions, ICS export and import, and rota pattern detection.

Implements `CalendarEngineV3` from `@synclife/contracts` v0.3.0 (so also `CalendarEngineV2` and `CalendarEngine`; earlier callers compile and behave unchanged). Do not redefine shared types; propose contract changes as described in [docs/WORKSTREAMS.md](../../docs/WORKSTREAMS.md).

Synthetic data only. No network calls, cloud services or real personal data.

The engine never reads the clock, never mutates its inputs and has no dependencies beyond the contract. Time-zone maths uses the platform tz database through `Intl.DateTimeFormat`, because Temporal is not available.

## API

```ts
import { engine } from '@synclife/calendar-engine'; // typed CalendarEngineV3
// or: import { expandEvents, findNextTogetherWindow, exportCalendarIcs, ... } from '@synclife/calendar-engine';
```

Every function is also exported by name. Since v0.3 the functions below are part of `CalendarEngineV3`, and their types (`RankedWindow`, `NextTogetherResult`, `IcsImportResult`, `ShiftPattern`, `AbsenceEffect` and the rest) live in `@synclife/contracts`. The engine re-exports them under the same names, so `import type { RankedWindow } from '@synclife/calendar-engine'` still works.

| Function | Short signature |
| --- | --- |
| `expandEventsDetailed` | `(events, window, { maxPerSeries? }) => { occurrences, truncated: EventId[] }` |
| `findNextTogetherWindow` | `(input: AvailabilityInput, after: Instant, { preferences?, maxDays?, allowInProgress? }) => NextTogetherResult` |
| `rankTogetherWindows` | `(days: DayAvailability[], preferences?) => RankedWindow[]` |
| `exportCalendarIcs` | `(calendar, events, { timeFormat?, prodId?, extensions? }) => { text, eventCount, skipped }` |
| `importIcs` | `(text, { calendarId, zone?, ids?, untitled?, defaultKind?, maxEvents? }) => { drafts: EventDraft[], issues: IcsIssue[], calendarName? }` |
| `detectShiftPattern` | `(occurrences, calendarId, { minPeriodDays?, maxPeriodDays?, minCycles?, minConfidence?, zone?, range? }) => PatternDetection` |
| `projectPattern` | `(pattern, range: DateRange, { existing?, minConfidence?, minDayAgreement?, maxDays? }) => Projection` |
| `stableUuid` | `(...parts: string[]) => string` (deterministic version-8 UUID; not a security primitive) |
| `explainAbsences` | `(input: AvailabilityInput) => AbsenceEffect[]` (engine-004; all-day confirmed leave from sprint 4) |

The package also exports these constants:

| Constant | Value |
| --- | --- |
| `MAX_OCCURRENCES_PER_SERIES` | 20,000 |
| `MAX_AVAILABILITY_DAYS` | 3,660 |
| `GOOD_DAY_MINUTES` | 180 |
| `LIMITS` | Field limits; they mirror the contract's zod schemas |
| `WORK_KINDS` | `shift`, `work` |
| `ABSENCE_KINDS` | `rest`, `leave`: the only absence kinds, and only on work calendars (see [Absence semantics](#absence-semantics-iss-043-iss-060)) |
| `MAX_ICS_LENGTH` | 10,000,000 characters |
| `DEFAULT_PROD_ID` | `-//SYNC LIFE//Calendar Engine//EN` |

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
- At most `MAX_OCCURRENCES_PER_SERIES` occurrences are emitted per series per call.

### `expandEventsDetailed(events, window, { maxPerSeries? })`
Same occurrences as `expandEvents`, plus `truncated`: the series (in input order, once each) that had at least one more occurrence in the window than the cap allowed. A series with exactly `maxPerSeries` occurrences is not truncated. `maxPerSeries` must be a whole number >= 1 and is clamped to `MAX_OCCURRENCES_PER_SERIES`. Single events and moved occurrences are never capped.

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

### `detectClashes(occurrences, { ignoreAllDay?, sameCalendarOnly?, acrossCalendarsOnly? })`
- Finds all overlapping pairs using a sweep line.
- `a` never starts after `b`. `overlapMinutes` is elapsed time.
- Touching, zero-length and duplicate occurrences never clash.
- `ignoreAllDay` defaults to `false`. Clash warnings should pass `true`.
- `sameCalendarOnly` / `acrossCalendarsOnly` keep pairs on the same / different calendars. Options combine with AND, so both together give `[]`.

### `calculateAvailability(input)`
Produces one entry per local date in `[startDate, endDate)` in `input.zone`.

- **Waking hours:** taken from `rules`. A `wakeEnd` at or before `wakeStart` means the next day. A time in a DST gap moves forward; an ambiguous time takes the earlier instant.
- **Waking window:** every day (unknown days too) has `wake: { start, end }` as instants, correct on DST days.
- **Coverage:** a partner's rota is *confirmed* up to local midnight (in `input.zone`) at the end of their `knownUntil`, and *unknown* from then on. `knownUntil: null` is always confirmed. A work-calendar owner with no coverage entry, or with an unparsable date, is never confirmed. With duplicate entries the earliest date wins.
- **Unknown days:** a day is `unknown` for every partner whose unknown period starts before the day's waking hours end. It has no windows and is never free, whatever events or absences it contains (busy blocks are still listed). With waking hours that end by midnight this is simply "every day after `knownUntil`". With waking hours that run past midnight, the last confirmed day is unknown too, because its last hours are on an unknown date (sprint 3).
- **Busy time:** only timed occurrences on calendars in `calendars` count.
  - All-day occurrences never block. They never free either, except a confirmed all-day leave (`leaveCoversWork: true`; sprint 4, ISS-060). Unconfirmed rota day markers change nothing.
  - Explicit absences (timed `rest`/`leave` on a work calendar, and confirmed all-day leave) follow the [absence semantics](#absence-semantics-iss-043-iss-060) below.
  - `shift` and `work` occurrences on work calendars are busy where no trusted absence on the same calendar covers them, plus buffers. Work recorded on a confirmed leave date is not busy at all.
  - Every other timed occurrence is busy as it stands, with no buffers. That includes family plans, meetings, a `holiday` or `other` event coded "AL", and `rest`/`leave` on the family calendar.
- **Buffers:** each remaining piece of a `shift`/`work` occurrence gets `travelMinutes` before and after, unless the occurrence's location matches `travelExemptPattern` (case-insensitive; an invalid pattern exempts nothing). It also gets `restAfterNightMinutes` after it when the piece ends on a later local day than the occurrence began (ending exactly at local midnight is not later). Without absences the piece is the whole occurrence, which is the sprint 1 rule.
- **Windows and status:** windows shorter than `minWindowMinutes` are dropped. Status is `good` (at least 180 minutes), `limited` or `none`.
- **Reasons and busy blocks:** reasons are structured `WindowReason` codes. Busy blocks include their buffers. A work occurrence trimmed by an absence is listed as one busy block per remaining piece: two for leave in the middle, none when it is wholly on leave. The reasons at its boundaries carry the work event's id and that piece's own travel and rest.
- **Reason times (v0.3, ISS-049):** an `event-ends` or `event-starts` reason carries `eventTime` only when its boundary is not the occurrence's own end or start. That happens when the boundary was cut by an absence, or when an absence's busy part starts at a coverage cut-off. `eventTime` is the boundary before buffers, and `absenceEventId` names the absence that made it. Every other reason is exactly as in v0.2, with no new keys. The UI can word "Office ends 13:00 (leave from 13:00)" from `reason.eventTime ?? <the occurrence's own time>`. When overlapping absences share a boundary, the one with the smallest event id is named.
- **Input:** pass occurrences expanded at least one day beyond each end of the range. The same occurrence (event id and start) passed twice counts once.
- **Errors:** an invalid zone, dates, times, negative minutes, or a range of more than 3,660 days throws `RangeError`.

### Absence semantics (ISS-043, ISS-060)
Rulings:
- Review 01: *"Unknown rota coverage stays unknown. Timed absence may count as free only with confirmed coverage and absence semantics."*
- Review 02: *"Preserve conservative availability semantics. All-day leave should only override shifts when explicitly confirmed; unknown coverage must remain unknown."*

1. **What is an absence.** It must have kind `rest` or `leave` (`ABSENCE_KINDS`) and be on a work calendar. The absent person is that calendar's owner. The engine never infers an absence from a title or shift code.
2. **All-day absences** (rota day markers) never block. They free nothing unless confirmed (rule 7): work recorded on the same day stays busy. That data conflicts, so the engine stays conservative; rota import never writes both (ADR-015).
3. **Timed absences** are split at the owner's coverage cut-off:
   - the **trusted** part (inside confirmed coverage) is not busy. It removes its overlap from `shift`/`work` occurrences **on the same calendar** and nothing else. Meetings and other kinds on that calendar, the owner's other work calendars, family plans and the partner's events all stay busy;
   - the **untrusted** part (from the cut-off on) is an ordinary busy event, with no buffers.
4. **Overlapping absences** act as their union. Touching absences join up.
5. **Remaining work** is split into pieces, and each piece gets its buffers as above. Leave at the end of an office day moves the travel to the new end. Leave over a whole night shift removes the shift, its travel and its post-night rest. Leave over only part of a night keeps rest after any remaining piece that ends after midnight.
6. **Unknown coverage wins.** A day that is unknown for anyone stays unknown, whatever absences exist. An absence never turns unknown time into free time.
7. **Confirmed all-day leave** (sprint 4, ISS-060; contract v0.3 item 12). The rule applies to an all-day occurrence with kind `leave`, on a work calendar, with `leaveCoversWork: true` (exactly `true`).
   - **What it replaces:** the work recorded on its dates, i.e. every `shift`/`work` occurrence on the **same calendar** whose local start date, in its own zone, is one of the leave's dates, in the leave's own zone. That work is removed whole, with its travel and post-night rest.
   - **Only confirmed dates count:** a leave date counts only when the owner's coverage confirms it (date ≤ `knownUntil`, or `knownUntil: null`). Later dates stay unknown, and their work stays busy.
   - **A night shift belongs to its start date.** Leave on Tuesday does not free Monday's night shift, which ends on Tuesday morning, nor its rest into Tuesday. Leave on Monday removes Monday's night shift completely.
   - **What it never frees:** flag absent or `false`, kinds other than `leave` (even with the flag), the family calendar, the partner's calendar, the owner's other work calendars, and anything other than `shift`/`work` (meetings, family plans).
   - **Timed leave:** the flag has no effect; rules 3-5 apply.

| Example (Wed 2 Dec, GMT, default rules, both rotas confirmed) | Free windows |
| --- | --- |
| Office 08:00-17:00 | 17:30-22:30 |
| Office 08:00-17:00 + timed `leave` 13:00-17:00 on the same work calendar | 13:30-22:30 |
| Office 08:00-17:00 + timed `leave` 10:00-14:00 | 10:30-13:30, 17:30-22:30 |
| Office 08:00-17:00 + timed `leave` 11:00-12:00 (travel fills the gap) | 17:30-22:30 |
| Timed `leave` 13:00-17:00, no work that day | 08:00-22:30 |
| Office 08:00-17:00 + `other` "AL" 13:00-17:00, or `leave` on the family calendar | 17:30-22:30 |
| Office 08:00-17:00 + all-day `leave` marker | 17:30-22:30 |
| Sam's night Mon 21:00 → Tue 07:30 + timed leave for the whole night | Mon 08:00-22:30, Tue 08:00-22:30 |
| Same night + leave Tue 03:00-07:30 (work 21:00-03:00 remains) | Mon 08:00-20:30, Tue 09:30-22:30 |
| Sam's rota known until Sun 13; timed leave on Mon 14 | Mon 14 `unknown`; the leave is listed in `busy` |
| Office 08:00-17:00 + all-day `leave`, `leaveCoversWork: true` | 08:00-22:30 |
| Sam's night Mon 7 + confirmed all-day leave on Mon 7 | Mon 08:00-22:30, Tue 08:00-22:30 |
| Sam's night Mon 7 + confirmed all-day leave on Tue 8 (and a Tue shift 15:00-19:00) | Mon 08:00-20:30, Tue 14:00-22:30 (the night's rest stays) |
| Sam known until Sun 13; confirmed leave Sat 12 to Tue 15 | Sat and Sun free of Sam's work; Mon 14 and Tue 15 `unknown` |

`explainAbsences(input)` lists, in input order, each explicit timed absence (`allDay: false`) and each confirmed all-day leave (`allDay: true`). Each entry gives:
- a status: `applied`, `partly-applied` or `not-applied`;
- the trusted part. For all-day leave this runs from its first date to the end of its last confirmed date;
- the work it removes per work occurrence, before buffers. For all-day leave this is each whole occurrence recorded on a confirmed date.

The UI can use it to say "free because Jamie is on leave" or "leave not counted: Sam's rota isn't confirmed". Unconfirmed all-day leave is not listed. The function validates `range` but does not use it.

### `calculateWorkHours(occurrences, calendarId, window, { kinds? })`
- Counts occurrences of `kinds` (default `shift` and `work`) whose start is in the window. Each is counted whole, so an overnight shift counts once.
- All-day occurrences never count, whatever `kinds` says, so rota day markers never count as work. `kinds: []` counts nothing.
- Durations are elapsed time, so DST nights come out at 9 h and 11 h.
- Breaks are capped at the shift length, and `worked = total - breaks`.

## Together Time suggestions
For "Find Next Together Time" (right rail) and "Find Next Slot" / "Suggested Together Time" (Availability). Nothing is ever booked.

### `findNextTogetherWindow(input, after, options?)`
The next window in time order after `after` (the UI passes "now", then the previous window's `end` for each "Find Next").
- Result `found` (`window: RankedWindow`, `skippedUnknown`), `unknown` (no window on known days; `unknownFrom`, `unknownFor`: show "Sam's rota isn't published after ..."), or `none` (every searched day is known and full).
- **Unknown days are never free.** They are passed over, and the result is `unknown`, not `none`.
- Minimum length: `preferences.minMinutes` or its weekday override (`minMinutesByWeekday`), never below `rules.minWindowMinutes`.
- A window already open at `after` is shortened to start then (rounded up to the minute) and carries an `in-progress` reason with its original start. `allowInProgress: false` skips it.
- The search starts the day before `after` (waking hours can run past midnight) and stops at `range.endDate` or after `maxDays`. Pass occurrences covering the searched days plus a day either side.

### `rankTogetherWindows(days, preferences?)`
Ranks the windows of `calculateAvailability` output, best first.
- Score (whole points) = length (linear up to `idealMinutes`, default 240; weight 40) + evening (free minutes in `eveningStart`-`eveningEnd`, default 17:00-22:30, full at `eveningFullMinutes` = 120; weight 25) + weekend (`weekendDays`, default SA/SU; weight 25) + optional `soon` (weight 0 by default; falls to zero over `soonDays` from `from`).
- `reasons` lists each contribution (`length`, `evening`, `weekend`, `soon`; `in-progress` from Find Next). `score` is their sum. `startReason`/`endReason` are the engine's window reasons ("after Sam's shift + 30 min travel").
- Unknown days are skipped. Windows below the weekday minimum are dropped. Ties: earlier start, longer, earlier end, date.
- Pass `zone` (the availability zone) so evenings are judged on the right wall clock; it defaults to `DEFAULT_ZONE`.

## ICS export and import
### `exportCalendarIcs(calendar, events, options?)`
One VCALENDAR for one calendar. Returns `{ text, eventCount, skipped }`.
- Live events of that calendar only. Tombstones and moved occurrences of a deleted series are excluded.
- `UID` is the event ID. A moved occurrence is written as an override: the series UID plus `RECURRENCE-ID`, and its date is left out of `EXDATE`.
- Timed events: `TZID` local times with one generated `VTIMEZONE` per zone (default), or `timeFormat: 'utc'` for single events. Recurring events always use `TZID`. A single event on the second of two identical wall times (fall back) is written in UTC.
- `VTIMEZONE`: transitions found from the tz database and compressed into yearly `RRULE` observances (`BYMONTH`, `BYDAY=-1SU` etc.), exact for the years the events cover; checked against the tz database for nine zones in the tests.
- All-day: `VALUE=DATE`, exclusive `DTEND`, `TRANSP:TRANSPARENT`. Rest and leave on work calendars are transparent too.
- `RRULE`: `FREQ`, `INTERVAL`, `BYDAY`, `COUNT` or `UNTIL` (UTC end of the local `until` day for timed series; a DATE for all-day series), `WKST=MO` for weekly rules with an interval. `EXDATE` uses the series' start time.
- Lines are folded at 75 octets without splitting UTF-8 characters, CRLF line endings, RFC 5545 text escaping.
- Deterministic: `DTSTAMP`/`LAST-MODIFIED` = `updatedAt`, `CREATED` = `createdAt`, `SEQUENCE` = revision - 1. No clock.
- Extensions (on by default, ignored by other apps): `X-SYNCLIFE-KIND`, `-SHIFT-CODE`, `-BREAK-MINUTES`, `-ZONE` (when DTSTART has no TZID), `-EVENT-ID` (moved occurrences), `-LEAVE-COVERS-WORK` (`TRUE`/`FALSE`, when the event has `leaveCoversWork`; v0.3). With them, export then import gives back identical drafts. Without them the leave confirmation is not written, and import never infers it.

### `importIcs(text, { calendarId, ... })`
Tolerant parser. Returns `EventDraft`s for `calendarId` plus structured `issues` (`severity`, `code`, `line`, `uid`, English `message`). Nothing is saved; the UI previews first.
- VEVENTs only; VTODO, VALARM, unknown properties and `X-` parameters are ignored. CRLF, LF or CR line endings; folded lines; any letter case.
- Times: `VALUE=DATE` (all-day; default length one day), UTC, `TZID` and floating. Local times are resolved DST-safely: a time in a gap moves forward and an ambiguous time takes the earlier instant, each with a `dst_adjusted` warning.
- `TZID`: IANA names, the IANA tail of prefixed names (`/mozilla.org/.../Europe/London`), the VTIMEZONE's `X-LIC-LOCATION`, and a few common Windows names (`timezone_mapped` warning). Anything else is `unknown_timezone` and the event is skipped: zones are never guessed.
- Zone of the draft: the `TZID` zone; for all-day and single UTC events `X-SYNCLIFE-ZONE` or `options.zone` (default `DEFAULT_ZONE`); a recurring UTC series keeps zone `UTC`, as RFC 5545 expands it.
- Recurrence: the contract subset (`FREQ`, `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY` without ordinals, `WKST`, and `BYMONTH`/`BYMONTHDAY` only when they repeat DTSTART's). Anything else (`BYDAY=2TU`, `BYSETPOS`, ...) imports the first occurrence with `unsupported_recurrence`. `RDATE` is reported and ignored. `EXDATE` becomes `exceptions`; `RECURRENCE-ID` overrides become moved occurrences and their dates join the exceptions; a cancelled override becomes an exception.
- Never invented: no `SUMMARY` -> skipped (`missing_title`) unless the caller passes `untitled`; no end on a timed event -> `zero_duration`; cancelled events -> `cancelled`. Over-long text is truncated to the contract limits with a warning. Instruction-like text is just text.
- Ids: `ids: 'preserve'` (default) keeps a UUID `UID` (and `X-SYNCLIFE-EVENT-ID`) as the id, so re-importing an export keeps identities; other UIDs, or `ids: 'derive'`, give stable ids from calendarId + UID (+ original date). A repeated identity is `duplicate_uid`.
- Imported drafts carry no `source` yet. Contract v0.3 has `EventSource.type: 'ics-import'`, but setting it needs an import batch id and file fingerprint from the caller (options not yet in `IcsImportOptions`; see engine-004, status of engine-003 item 2).

## Rota patterns
### `detectShiftPattern(occurrences, calendarId, options?)`
Finds a repeating cycle in one partner's shifts. Returns `{ status: 'found', pattern }` or `{ status: 'none', reason: 'no_shifts' | 'not_enough_data' | 'no_repeating_cycle', ... }`.
- Each local day between the first and last shift/rest/leave entry gets a label: its shifts (code, wall-clock start and end, kind), rest (no shift, or a rest marker) or leave (ignored when comparing).
- Every period from 1 to 56 days with at least two whole cycles is scored: agreement between days one period apart, corrected for chance (Cohen's kappa), times an evidence factor (2 cycles 0.6, 3 cycles 0.8, 4+ 1.0). A result that is a multiple of a shorter repeating part is reduced to it (two identical weeks -> 7 days).
- `pattern.days[i]` is the usual entry for cycle day `i` (majority, ties to the most recent) with `observed` and `agreement`. `evidence` has the kappa, cycles, mismatching dates (swaps, overtime) and leave days. `alternatives` lists the next best periods.

### `projectPattern(pattern, range, options?)`
Proposes shifts for `[startDate, endDate)`; **never creates anything**. Each item is a `PredictedShift` (`prediction: true`, `date`, `cycleDay`, `confidence`, `draft`, `adjusted`).
- Nothing below `minConfidence` (0.5; `status: 'low_confidence'`). Dates with an existing shift/work/rest/leave entry (`existing`), cycle days never observed, for example always on leave (`unobserved`: unknown, not rest), and cycle days below `minDayAgreement` (0.5; `low_agreement`) are listed in `skipped`.
- Wall-clock times are resolved in the pattern zone, so a 21:00-07:30 night is 9.5 h or 11.5 h on clock-change nights; a start in a DST gap moves forward with `adjusted: true`.
- Draft ids are stable for the same pattern, date and shift.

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
- Sprint 2: `rest` and `leave` on work calendars never blocked Together Time, timed or all-day. **Replaced in sprint 3 (ISS-043):** a timed absence counts only inside the owner's confirmed coverage. There it frees only its overlap with the owner's own work on the same calendar, and buffers are recomputed from the work that remains. Outside confirmed coverage it is busy. All-day markers are unchanged.
- Sprint 3: a day whose waking hours reach into an unknown date (waking hours past midnight) is unknown, so no window ever runs into unknown coverage.
- Sprint 4 (ISS-060): an all-day `leave` with `leaveCoversWork: true` replaces the work recorded on its confirmed dates. Without the flag nothing changes.

The tests that pin each of these are named:
- `ISS-022 (1)` to `(3)` (`tests/iss-022.test.ts`);
- `ISS-043 ...` (`tests/absence.test.ts`);
- `ISS-060 ...` (`tests/leave-covers-work.test.ts`);
- `ISS-049 ...` (`tests/v03.test.ts`).

## Known limitations
- tz data comes from the runtime's ICU.
- No ordinal weekdays ("first Monday"), BYMONTH, BYSETPOS or RDATE (also in ICS import: such series import their first occurrence with a warning).
- `validateEvent` sees one event at a time, so it cannot check that a series lists a moved occurrence's date as an exception.
- ICS: a recurring series whose first start is the second of two identical wall times (fall back) comes back on the first one, because RFC 5545 TZID times cannot say which. Other apps may show overnight series 1 h longer or shorter on the two clock-change nights (RFC 5545 keeps the exact duration; the engine keeps wall-clock end times). Unknown non-IANA TZIDs are rejected rather than evaluated from their VTIMEZONE.
- Rota patterns: shifts are compared by code and wall-clock times, so a rota whose shift times drift is not periodic. Leave is ignored, so a cycle day seen only on leave is never predicted.
- Validation and ICS issue messages are English. Key on `code` and `path`.
- Absences: an all-day `leave` on a day that also has a recorded shift frees the shift only when the owner confirmed it (`leaveCoversWork: true`). With mixed zones, the leave's dates are read in the leave's zone and the work's start date in the work's zone.

Contract proposals: [engine-001](../../docs/contract-proposals/engine-001-expansion-limits.md), [engine-002](../../docs/contract-proposals/engine-002-semantics-and-options.md) (both adopted in v0.2.0), [engine-003](../../docs/contract-proposals/engine-003-sprint2-apis.md), [engine-004](../../docs/contract-proposals/engine-004-absence-semantics-and-v03.md) (absence semantics and v0.3 input; supersedes engine-003 item 3).

## Tests
```sh
node_modules/.bin/tsc --noEmit -p tsconfig.json                          # from the repository root
node --import tsx --test "packages/calendar-engine/tests/**/*.test.ts"
node --import tsx --test "packages/contracts/tests/*.test.ts"
```
The suite covers:
- shared fixtures (`DST_CASES`, `RECURRENCE_CASES`, `COVERAGE`, `MARKER_EVENTS`, overnight and DST shifts, `AUTHZ_MATRIX`);
- other zones;
- absence semantics (`tests/absence.test.ts`): overlap at the start, middle and end, overlapping absences, absences longer than the shift, absences spanning midnight and the coverage cut-off, absences with no work, all-day versus timed, ambiguous kinds and calendars, unknown coverage, travel and rest buffers, and DST days in Europe/London;
- the ISS-022 decisions, one named test each (`tests/iss-022.test.ts`);
- confirmed all-day leave (`tests/leave-covers-work.test.ts`, ISS-060). It covers:
  - confirmed versus unconfirmed leave, and neighbouring days;
  - night shifts on either side of the leave;
  - a week of a recurring series;
  - leave spanning `knownUntil`, and no coverage entry;
  - the family and partner calendars, another work calendar, and other kinds;
  - timed leave with the flag;
  - both DST days;
  - `expandEvents` and `validateEvent`;
- contract v0.3 conformance (`tests/v03.test.ts`): the engine satisfies `CalendarEngineV3`, V2 and V1 callers run unchanged, and ISS-049 reason times are tested;
- a seeded property test for availability (`tests/absence-property.test.ts`). It runs 80 rounds, using `prng(20261203 + round)`, and a failure message names its seed. Random events, coverage, timed absences and confirmed or unconfirmed all-day leave must never give a window inside unknown coverage, over a blocking event, negative or overlapping, or outside waking hours. Windows and busy lists must also equal a minute-by-minute reference. Every window side must also match its reason's boundary (`eventTime` or the occurrence's own time) plus the stated buffers. It takes about 0.9 s;
- property-style checks with fixed seeds against brute-force references (resolution, expansion, availability, clash filters, Find Next stepping, seven-zone ICS round trips, rota recovery with and without noise);
- VTIMEZONE output against the tz database for nine zones, 2025-2028;
- performance sanity tests (timings printed as diagnostics).
