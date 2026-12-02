# Stream B (Calendar engine) report

Written by the lead from the Stream B agent's hand-back report and package README, because the agent's tool environment did not allow it to write report files. Figures marked "lead re-run" were reproduced independently.

| | |
| --- | --- |
| Branch | `feature/calendar-engine` (from integration `087056e`) |
| Package | `packages/calendar-engine` (API reference: its [README](../../packages/calendar-engine/README.md)) |
| Status | Complete for contract v0.1; no blockers |

## Delivered
All six `CalendarEngine` functions, pure and deterministic, with no clock access and no dependencies beyond the contract. Time-zone maths uses the platform tz database via `Intl.DateTimeFormat` (Temporal is unavailable), with civil (zone-less) and instant values kept separate and converted in one module (`src/tz.ts`).

- `resolveLocalDateTime`: explicit DST policies; ambiguous times return both candidates on `reject`; gap times shift forward by the gap length when requested; malformed input returns `invalid` and never throws.
- `expandEvents`: RRULE subset with RFC 5545 semantics (first instance counts towards `count`; `count` applied before exceptions; Monday week start; months without the 29th-31st skipped); wall-clock times kept across DST; all-day occurrences are local midnight to midnight (23 h / 25 h on DST days); moved occurrences replace the original; tombstones skipped; 20,000-occurrence guard per series.
- `validateEvent`: every issue at once with dotted paths matching the zod schemas; ownership (`not_owner`), unknown calendar, field limits, recurrence sanity.
- `detectClashes`: sweep line; touching and zero-length occurrences never clash.
- `calculateAvailability`: per local day; travel and post-night rest buffers; family plans subtract; all-day events never block; unknown days after coverage (and for any work-calendar owner without a coverage entry); structured reasons.
- `calculateWorkHours`: elapsed-time durations (9 h / 11 h on DST nights), breaks capped at the shift length.

## Commits
`c4d2cdc` resolveLocalDateTime · `7dc5993` expandEvents · `241450b` validateEvent · `3055378` detectClashes and calculateWorkHours · `75f085b` calculateAvailability · `c944008` seeded property tests and performance checks · `91072ed` tolerate malformed exceptions · `59a903d` README API notes and contract proposals

## Tests
| Command (worktree root) | Result |
| --- | --- |
| `node_modules/.bin/tsc --noEmit -p tsconfig.json` | 0 errors (lead re-run) |
| `node --import tsx --test "packages/calendar-engine/tests/**/*.test.ts" "packages/contracts/tests/*.test.ts"` | **70 passed, 0 failed** (60 engine + 10 contract; lead re-run) |

Coverage includes every shared DST and recurrence fixture, the 10.5 h / 9 h / 11 h shift fixtures, Mon 14 Dec 2026 unknown for Sam, and seeded property tests against brute-force reference implementations. Agent-measured performance: 1,586 occurrences over two years expand in 66 ms; a year of availability takes 28 ms.

## Decisions (for review)
1. The `remote|home` travel exemption applies to shifts as well as work blocks (the prototype applied it to work only).
2. Post-night rest also applies to overnight `work` blocks, not only `shift`.
3. Travel, rest and work hours apply to `shift` and `work` kinds only, so meetings inside an office day are not double counted.
4. A partner with a work calendar but no coverage entry is unknown on every day.
5. `ignoreAllDay` defaults to `false`; clash warnings should pass `true`.

## Limitations
- tz results depend on the runtime's ICU data version.
- No ordinal RRULE parts (for example "first Monday") or other advanced RRULE features.
- Expansion is truncated at 20,000 occurrences per series without signalling it (proposal engine-001).
- Validation messages are English only.

## Contract proposals (non-blocking)
- `docs/contract-proposals/engine-001-expansion-limits.md`: report truncated expansions.
- `docs/contract-proposals/engine-002-semantics-and-options.md`: document the semantics above in contract comments; optional work-hours kinds, waking-window overrides and clash filters.

## Integration notes
Expand occurrences at least one day beyond each end of an availability range, and pass tombstones to `expandEvents` so deleted series hide their moved occurrences.

---

# Sprint 2 (2 Dec 2026)

Written by the lead from the agent's hand-back; "lead re-run" figures were reproduced independently.

Branch `feature/calendar-engine` from `9ea9369`. Commits: `18bade0` CalendarEngineV2 · `49b61ba` Together Time intelligence · `c7ffb34` ICS export/import · `5f37176` rota pattern detection · `746bb48` performance (whole-year Find Next 300 ms -> 26 ms) · `e52bba1` README API, proposal engine-003.

**Tests (lead re-run):** typecheck 0 errors; `node --import tsx --test "packages/calendar-engine/tests/**/*.test.ts" "packages/contracts/tests/*.test.ts"` **123 passed, 0 failed** (engine 109 = 60 sprint 1 + 49 new; contracts 14).

**New API** (`engine` typed `CalendarEngineV2`): `expandEventsDetailed`; `findNextTogetherWindow(input, after, { preferences?, maxDays?, allowInProgress? })` -> `found` | `unknown` | `none`; `rankTogetherWindows(days, preferences?)`; `exportCalendarIcs(calendar, events)`; `importIcs(text, { calendarId, zone? })`; `detectShiftPattern(occurrences, calendarId)` and `projectPattern(pattern, range)` returning predictions (`prediction: true`, confidence), never events.

**Decisions:** rest/leave on a work calendar never block Together Time and all-day entries never count as work (a timed "AL 13:00-17:00" now counts as free: changes sprint-1 behaviour); unknown days are never free, and Find Next returns `unknown` rather than `none` when only unknown days remain; ICS UIDs are event IDs, with `X-SYNCLIFE-*` properties for exact round trips; import never guesses (missing title, unknown zone or missing end skips the event with an issue); pattern scoring is chance-corrected and weighted by cycles seen.

**Bugs fixed:** `validateEvent` rejected kind `rest`; a cycle day only seen on leave was treated as rest (now `unobserved`, never predicted).

**Limitations:** an ICS series starting at the second 01:30 of the autumn change returns on the first; other apps may show overnight series on clock-change nights an hour different; ordinal rules, BYSETPOS and RDATE import only the first occurrence (with a warning); imported drafts carry no `source` (no ICS source type in the contract yet).

**Proposal engine-003:** `CalendarEngineV3`; `EventSource.type: 'ics-import'`; document rest/leave never block; record `X-SYNCLIFE-*` names; later make `DayAvailability.wake` required; predictions never become events without user confirmation.

---

# Sprint 3 (2 Dec 2026)

Written by the Stream B agent. Branch `feature/calendar-engine` from integration `70eda15`. Scope: ISS-043 (ChatGPT ruling in Review 01), the ISS-022 semantics re-confirmed by name, engine input for contract v0.3 (ISS-035), and a seeded property test.

**Commits:**
- `e4afdb4`: timed absences free time only with confirmed coverage (ISS-043), plus 24 tests;
- `4bdab84`: named ISS-022 tests;
- `1a41087`: seeded property test;
- `d176905`: tidy-up, no behaviour change;
- a docs commit with this report, the README and proposal engine-004.

**Files:** `src/availability.ts` (rewritten classification and busy blocks, instant coverage cut-off, `explainAbsences`), `src/intervals.ts` (new), `src/kinds.ts` (comment), `src/index.ts` (exports), `tests/absence.test.ts`, `tests/iss-022.test.ts`, `tests/absence-property.test.ts` (new), `README.md`, `docs/contract-proposals/engine-004-absence-semantics-and-v03.md`.

## Semantics (ISS-043)
The full statement is in the package README, under "Absence semantics".
1. **Absence.** Kind `rest` or `leave`, on a work calendar. The owner is the absent person. Titles and codes are never read.
2. **All-day absence.** Never blocks and never frees (unchanged).
3. **Timed absence.** Split at the owner's coverage cut-off, which is local midnight after `knownUntil`.
   - The trusted part is not busy. It removes its overlap from `shift`/`work` occurrences on the same calendar only.
   - The untrusted part is an ordinary busy event.
4. **Overlaps.** Overlapping absences act as their union.
5. **Buffers.** Travel goes around each remaining work piece. Rest follows a piece that ends on a later local day than its occurrence began.
6. **Unknown days.** A day whose waking hours reach into anyone's unknown period is unknown, whatever absences exist.

## Behaviour changes from sprint 2
These were measured by running the sprint 2 and sprint 3 functions side by side on the same inputs (Europe/London, default rules).

| # | Situation | Sprint 2 | Sprint 3 |
| --- | --- | --- | --- |
| 1 | Office 08:00-17:00 + timed AL 13:00-17:00, same work calendar, confirmed | 17:30-22:30 | 13:30-22:30 |
| 2 | Office 08:00-17:00 + timed AL 10:00-14:00 | 17:30-22:30, 1 busy block | 10:30-13:30, 17:30-22:30, 2 busy blocks |
| 3 | Night Mon 21:00 → Tue 07:30 + timed leave over all of it | Mon 08:00-20:30, Tue 14:00-22:30 | both days 08:00-22:30 |
| 4 | Timed leave after the owner's `knownUntil` (or owner without coverage) | unknown, leave not in `busy` | unknown, leave in `busy` |
| 5 | Waking hours 10:00-01:00, Sam known until 13 Dec | 13 Dec `good`, window 10:00-01:00 | 13 Dec `unknown` |

Unchanged:
- timed absence with no overlapping work;
- office 08:00-13:00 + AL 13:00-17:00;
- `other`/`holiday` coded "AL" (busy);
- leave on the family calendar (busy);
- all-day markers;
- ordinary unknown days;
- every pre-existing test: all 123 earlier engine and contract tests still pass, none edited.

## UI impact
- **No approved screen can change.** The demo seed (`apps/ui/src/data/seed.ts`) writes only all-day rest and leave markers. Settings require `wakeEnd > wakeStart`, so changes 1-5 cannot occur.
- **UI unit tests:** 95/95 pass, both on the baseline engine source and on this branch. The outcomes are identical line for line.
- **Wording (Stream A, future data).** `describeReason` shows the stored start or end of a non-recurring event. For office 08:00-17:00 with AL 13:00-17:00, it would say "Jamie's Office ends 17:00 (+30 min travel)" for a window starting at 13:30. Recurring events read correctly. engine-004 §2 B proposes the fix.
- **Creating timed leave (Stream A).** The event editor cannot create timed leave. `draftFromEditor` sets `kind: 'work'` on work calendars, so a typed "AL 13:00-17:00" is busy work with travel. That is conservative, but it over-blocks (engine-004 §1).

## Tests
All commands run from the worktree root (`/home/claude/wt/engine`).

| Command | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.json` | 0 errors |
| `node --import tsx --disable-warning=ExperimentalWarning --test "packages/calendar-engine/tests/**/*.test.ts" "packages/contracts/tests/*.test.ts"` | **153 passed, 0 failed** (engine 139 = 109 before + 24 absence + 4 ISS-022 + 2 property; contracts 14), 46 s |
| `node --import tsx --disable-warning=ExperimentalWarning --test "apps/ui/tests/unit/*.test.ts"` | 95 passed, 0 failed (identical on the baseline engine) |
| `npm run typecheck` (all five tsconfigs), at `c4a6fa7` | exit 0 |
| `npm test` (whole repository), at `c4a6fa7` | **609 passed, 0 failed, 0 skipped** (1 min 48 s) |

**Property test** (`tests/absence-property.test.ts`):
- **Scale:** 80 rounds with `prng(20261203 + round)`, about 0.6 s, covering 360 windows, 239 unknown days and 858 absences.
- **Find Next:** it also steps Find Next through 12 random weeks.
- **Mutation check:** six wrong engines were tried. Each was caught, by the property test, by the named tests, or by both:
  - absences ignore coverage;
  - absences never trim work;
  - rest judged on the remaining piece;
  - the old day-level unknown rule;
  - leave frees the owner's other calendars;
  - the untrusted part is not busy.

## Contract proposal engine-004 (summary)
- **No type change needed.** The rules rely on `EventKind` and calendar ownership; no `absence` flag (it would duplicate the kind). New comment text is proposed for `RotaCoverage`, `restAfterNightMinutes` and `EventKind`, which supersedes engine-003 item 3.
- **Optional, additive:** `explainAbsences` / `AbsenceEffect` in `CalendarEngineV3`, so the UI can show "free because of leave" and "leave not counted". Optional `eventTime` and `absenceEventId` on the `event-starts` and `event-ends` reasons.
- **Unknown and busy:** need nothing new.
- **engine-003 items:** 1, 2, 4, 5 and 6 are still proposed; item 3 is superseded.

## Open issues
1. **Owner or reviewer decision:** should an all-day `leave` free a work occurrence recorded on the same day? Today it does not, because the data conflicts and the engine stays conservative.
2. **Stream A:** add a kind (Leave) choice for work-calendar events, and fix reason wording for trimmed work (see above).
3. **ChatGPT:** confirm the rest rule for partial night leave. Rest follows any remaining piece that ends after midnight, even a short one, which is conservative.
4. **ChatGPT:** confirm the stricter unknown-day rule for waking hours past midnight.

---

# Sprint 4 (2 Dec 2026)

Written by the Stream B agent. Branch `feature/calendar-engine` from the sprint 4 kickoff `26a345d`. `integration` was merged at `36010a1` (contract v0.3.0), as the lead instructed. Scope:
- v0.3 item 5, `CalendarEngineV3` in contracts;
- ISS-049, reason `eventTime`/`absenceEventId`;
- ISS-060, all-day leave with explicit confirmation;
- a side-by-side comparison with the integration engine.

**Commits:**
- `80b4647`: contracts, `CalendarEngineV3` and its types;
- `127c6c6`: the engine adopts V3; reason fields;
- `67c0309`: merge of integration `36010a1`;
- `eb23e28`: V3 conformance and ISS-049 tests;
- `21c2dbe`: ISS-060 with 13 tests;
- `9add169`: property test and reference model;
- `f740125`: ICS keeps the leave confirmation;
- a docs commit with this report, the README and the engine-004 status.

**Files (Stream B):**
- contracts (ownership exception): `packages/contracts/src/engine.ts` and `packages/contracts/tests/engine-v03.test.ts`;
- engine source: `src/availability.ts`, `src/expand.ts`, `src/validate.ts`, `src/leaveFlag.ts` (new), `src/index.ts`, `src/together.ts`, `src/pattern.ts`, `src/ics/export.ts`, `src/ics/import.ts`;
- engine tests: `tests/v03.test.ts` and `tests/leave-covers-work.test.ts` (new); `tests/absence.test.ts`, `tests/absence-property.test.ts` and `tests/ics.test.ts` (extended);
- docs: `README.md`, `docs/contract-proposals/engine-004-absence-semantics-and-v03.md`.

## 1. CalendarEngineV3 (v0.3 item 5)
- **Types moved:** the types of `findNextTogetherWindow`, `rankTogetherWindows`, `exportCalendarIcs`, `importIcs`, `detectShiftPattern` and `projectPattern` were moved into `contracts/src/engine.ts` verbatim, with their doc comments. A script checked each block against the engine source. `AbsenceEffect` was added too.
- **V3 interface:** `CalendarEngineV3 extends CalendarEngineV2` adds those six functions and `explainAbsences`.
- **Engine imports:** the engine now imports these types and re-exports them under the same names.
- **Engine type:** `engine` is typed `CalendarEngineV3`.
- **Reason fields:** `event-starts` and `event-ends` gain optional `eventTime` and `absenceEventId`. The engine fills them only where a boundary is not the occurrence's own start or end (a cut by an absence). Everything else is byte-identical to v0.2. That matters because three UI unit tests deep-compare reasons (`apps/ui/tests/unit/engine.test.ts` lines 63 and 74, `together.test.ts` line 67).
- **Compatibility proof:**
  - `contracts/tests/engine-v03.test.ts`: a v0.2 engine still satisfies V2 but not V3 (`@ts-expect-error`), and v0.2-shaped reasons still type-check.
  - `tests/v03.test.ts`: `engine satisfies CalendarEngineV3`; V2, V1 and UI-`Pick` callers run unchanged; fixture reasons carry no new keys.

## 2. All-day leave with explicit confirmation (ISS-060)
**Rule** (my interpretation, approved by the lead and flagged for ChatGPT):
- **What is replaced:** an all-day `leave` on a work calendar with `leaveCoversWork: true` replaces the `shift`/`work` occurrences on the same calendar recorded on its dates, i.e. whose local start date, in their own zone, is a leave date. They are removed whole, with their travel and rest.
- **Confirmation per date:** each date must be confirmed by the owner's coverage. Unknown coverage stays unknown.
- **Night shifts:** a night shift belongs to its start date, so Tuesday leave keeps Monday night and its rest.
- **When it never frees:** flag absent or `false`; other kinds; the family calendar; the partner's calendar; another work calendar; timed events (the flag is ignored there).
- **Propagation:**
  - `expandEvents` copies the flag to `Occurrence.leaveCoversWork` only when it is true;
  - `validateEvent` accepts booleans only;
  - `explainAbsences` lists confirmed all-day leave with `allDay: true` and the whole work occurrences it replaces;
  - ICS export writes `X-SYNCLIFE-LEAVE-COVERS-WORK` and import reads it back. It is never inferred.

## 3. Behaviour compared with the integration engine (`36010a1`, the sprint 3 engine)
The integration `calculateAvailability` was run side by side with this branch's (throwaway files, deleted afterwards).

| Input | Result |
| --- | --- |
| Fixtures + markers, Dec 2026, `COVERAGE` and always-known | identical |
| **UI demo seed** (`buildSeedEvents` at the screenshot clock, Tue 1 Dec 2026 10:30: 82 events, no all-day leave, no timed absences, no flag), 105 days, two coverage settings | **identical** |
| Office 08:00-17:00 + all-day AL, flag absent or `false` | identical (17:30-22:30) |
| Office 08:00-17:00 + all-day AL, `leaveCoversWork: true` | **changed:** 17:30-22:30 → 08:00-22:30 |
| Sam's night Mon 7 + confirmed leave Mon 7 | **changed:** Mon 08:00-20:30 / Tue 14:00-22:30 → both 08:00-22:30 |
| Sam's night Mon 7 + confirmed leave Tue 8 | identical (start-date rule) |
| Confirmed leave on an unknown date; confirmed leave on the family calendar | identical |
| Office 08:00-17:00 + timed AL 13:00-17:00 | same windows (13:30-22:30); the reason at 13:30 gains `eventTime` 13:00 and `absenceEventId` |
| 300 seeded random inputs | 263 identical, 22 differ only by the new reason fields, 15 changed windows (all contain confirmed all-day leave), **0 changed without confirmed leave** |

**UI impact:**
- **Approved screens:** none can change, because the demo has no flagged leave and no timed absences.
- **UI unit tests:** 127 tests, 126 pass, 0 fail and 1 TODO (the ISS-031 test waiting for Stream C). The outcomes are identical line for line on the integration engine and on this branch.
- **For Stream A:** use `reason.eventTime ?? <the occurrence's own time>` in `describeReason` (ISS-049), and show the leave confirmation in the editor and the ICS import preview.

## Tests
All commands were run from the worktree root.

| Command | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.json` | 0 errors |
| `node --import tsx --disable-warning=ExperimentalWarning --test "packages/calendar-engine/tests/**/*.test.ts" "packages/contracts/tests/*.test.ts"` | **183 passed, 0 failed** (engine 158 = 139 + 13 ISS-060 + 5 V3 + 1 ICS; contracts 25, of which 3 are `engine-v03`), 68 s |
| `node --import tsx --disable-warning=ExperimentalWarning --test "apps/ui/tests/unit/*.test.ts"` | 127 tests: 126 passed, 0 failed, 1 TODO (identical on the integration engine) |
| `npm run typecheck` (all tsconfigs), at `1cd53e5` | exit 0 |
| `npm test` (whole repository), at `1cd53e5` | **774 tests: 771 passed, 0 failed**, 1 TODO (ISS-031, UI, waits for Stream C), 2 skipped (rota-import pdf.js tests: optional tools `pdfjs`, `napi-canvas` not installed). 3 min 14 s |

**Property test:**
- **Size:** 80 seeded rounds in about 0.9 s.
- **Coverage:** 386 windows, 239 unknown days, 1,092 absences, 57 work occurrences replaced by confirmed leave, 42 kept under unconfirmed leave, and 65 reasons with `eventTime`.
- **Twelve injected bugs** (engine restored from git after each); the property test file catches every one:
  1. timed absences ignore coverage;
  2. timed absences never trim work;
  3. rest judged on the remaining piece;
  4. the day-level unknown rule;
  5. timed leave frees the owner's other calendars;
  6. the untrusted part is not busy;
  7. the flag is ignored;
  8. a night shift belongs to its end date;
  9. coverage is ignored for all-day leave;
  10. any absence kind frees;
  11. `eventTime` appears on the occurrence's own boundaries;
  12. the wrong absence is named.

## Open issues
1. **ChatGPT:** confirm the start-date rule for confirmed leave (engine-004, "Questions for the reviewer").
2. **ChatGPT:** should ICS import honour the confirmation from a file?
3. **Stream A:** reason wording from `eventTime`; a `leaveCoversWork` control and a leave kind in the editor (ISS-049, ISS-060).
4. **v0.4:** `IcsImportOptions` batch id and fingerprint so that `importIcs` can set `source: 'ics-import'`.
5. **Still open from sprint 3:** the rest rule for partial nights, and the unknown-day rule for waking hours past midnight.
