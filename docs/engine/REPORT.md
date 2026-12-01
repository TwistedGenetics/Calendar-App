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
