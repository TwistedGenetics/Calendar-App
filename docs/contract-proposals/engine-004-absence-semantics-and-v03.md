# engine-004: Absence semantics (ISS-043) and engine input for contract v0.3

**Stream:** B (Engine). **Contract:** v0.2.0. **Status:** proposed, not merged. **For:** the lead's consolidated v0.3 plan (ISS-035) and ChatGPT review.

Everything below is additive and versioned. Nothing blocks another stream: the engine implements the semantics within v0.2 today, and exports the extra function by name.

## 1. Type changes the absence semantics need: none required

The ruling (Review 01, ISS-043) is implemented without changing a type. The semantics use only what v0.2 already has:
- `EventKind`;
- `Calendar.kind` and `ownerId`;
- `RotaCoverage`.

An absence has kind `rest` or `leave` and is on a work calendar. The absent person is the calendar's owner.

**No `absence` flag is proposed.** A separate flag would duplicate `EventKind` and allow contradictions such as `kind: 'shift', absence: true` or `kind: 'leave', absence: false`, which every stream would then have to resolve. Rota import (D) already writes `kind: 'leave'` and `'rest'` for its (all-day) markers. ICS import keeps `X-SYNCLIFE-KIND`. The ruling asks for *explicit* absence semantics, and a kind is explicit. The engine never infers an absence from `title` or `shiftCode`: an `other` or `holiday` event coded "AL" stays an ordinary busy event.

**Gap in the UI (Stream A, not a contract change).** The event editor has no kind control: `apps/ui/src/model/mapping.ts` `draftFromEditor` sets `kind: 'work'` for every manual event on a work calendar. A user who types "AL 13:00-17:00" on their work calendar therefore creates a `work` event. That event is busy, with travel buffers on both sides. This is conservative, but it over-blocks. To let users record partial-day leave, the editor needs a kind choice for work-calendar events, for example a "Leave" option that writes `kind: 'leave'`. That is a UI change and needs owner approval if it changes an approved screen. Until then, timed absences reach the engine only through ICS import or synced data.

**Documentation changes to the contract comments** (proposed text for v0.3):

- `RotaCoverage`: replace the engine-003 §3 sentence ("`rest` and `leave` occurrences on work calendars never block") with:
  > A partner's rota is confirmed up to local midnight (in `AvailabilityInput.zone`) at the end of `knownUntil`. A day whose waking hours reach into anyone's unknown period is `unknown` for them: no windows, never free, whatever absences it contains. All-day occurrences never block and never free. A timed `rest` or `leave` occurrence on a work calendar is an absence. Its part inside the owner's confirmed coverage never blocks, and removes its overlap from `shift`/`work` occurrences on the same calendar only. Its part outside confirmed coverage is busy. Buffers are computed from the work that remains.
- `AvailabilityRules.restAfterNightMinutes`: "Rest added after `shift`/`work` time that ends on a later local day than its occurrence began (after removing absences)."
- `EventKind`: "`rest` and `leave` are the only absence kinds, and only on work calendars."
- Optional: move `WORK_KINDS` and `ABSENCE_KINDS` into the contract as `readonly EventKind[]` constants, so the UI and rota import use the same lists as the engine. This is additive.

## 2. What the UI needs for "unknown", "busy" and "free because of leave"

| UI state | v0.2 today | Needed |
| --- | --- | --- |
| Unknown | `status: 'unknown'`, `unknownFor` | Nothing. Document the cut-off rule (§1). |
| Busy | `busy: BusyBlock[]` | Nothing new. Document that one event can give several busy blocks (leave in the middle) or none (wholly on leave). |
| Free because of leave | Not expressible | Proposals A and B below (optional, additive) |
| Leave not counted (rota unknown) | Not expressible | Proposal A (`status: 'not-applied'` or `'partly-applied'`) |

**A. `explainAbsences` in `CalendarEngineV3`.** It is implemented engine-locally now, so the contract would only move its types:
```ts
export interface AbsenceEffect {
  eventId: EventId;
  calendarId: CalendarId;
  /** Owner of the work calendar: the person who is absent. */
  userId: UserId;
  kind: EventKind;
  start: Instant;
  end: Instant;
  /** applied: inside confirmed coverage; partly-applied: the part after the cut-off is busy; not-applied: all busy. */
  status: 'applied' | 'partly-applied' | 'not-applied';
  trusted: { start: Instant; end: Instant } | null;
  /** Work time removed per shift/work occurrence on the same calendar, before buffers. */
  freed: { workEventId: EventId; start: Instant; end: Instant; minutes: number }[];
  freedMinutes: number;
}
export interface CalendarEngineV3 extends CalendarEngineV2 {
  // ...engine-003 item 1, plus:
  explainAbsences(input: AvailabilityInput): AbsenceEffect[];
}
```
The UI clips `freed` to a day to show "Jamie on leave 13:00-17:00". It uses `status` to show "leave not counted: Sam's rota isn't confirmed".

**B. Two optional fields on the `event-starts` and `event-ends` reasons:**
```ts
| { code: 'event-ends'; ...; eventTime?: Instant; absenceEventId?: EventId }
| { code: 'event-starts'; ...; eventTime?: Instant; absenceEventId?: EventId }
```
- `eventTime` is the instant the event, or its remaining piece, ends or starts, before buffers.
- `absenceEventId` is set when that boundary was made by an absence.

This fixes a wording problem in the UI (Stream A). `apps/ui/src/domain/together.ts` `describeReason` takes the stored start or end of a **non-recurring** event. Take an office day 08:00-17:00 with timed leave 13:00-17:00: the window starts at 13:30, but the text would say "Jamie's Office ends 17:00 (+30 min travel)". Recurring events already derive the time from the window and read correctly. Until B is adopted, the UI can derive the time from the window for every event. The window's start minus (travel + rest) is the end; its end plus travel is the start.

Considered and rejected: a `coverage-ends` window reason, for windows clipped at a coverage cut-off. Instead, the engine makes any day whose waking hours reach into unknown coverage `unknown`, so no window needs one.

## 3. Status of engine-003 items

| engine-003 item | Status |
| --- | --- |
| 1. `CalendarEngineV3` with the sprint 2 functions | Still proposed. Add `explainAbsences` (§2 A). |
| 2. `EventSource.type: 'ics-import'` | Still proposed, unchanged. |
| 3. "Absence kinds never block" (documentation) | **Superseded** by §1 of this proposal (ruling ISS-043). Do not adopt the engine-003 text. |
| 4. `X-SYNCLIFE-*` ICS properties in INTERFACES.md | Still proposed, unchanged. |
| 5. `DayAvailability.wake` required | Still proposed (low priority). The engine still sets it on every day. |
| 6. Predictions are not events | Still proposed, unchanged. |

## 4. Behaviour changes from sprint 2 (for the v0.3 changelog)

Measured by running the sprint 2 and sprint 3 `calculateAvailability` side by side. Europe/London, default rules, both rotas confirmed unless stated.

| # | Situation | Sprint 2 | Sprint 3 |
| --- | --- | --- | --- |
| 1 | Office 08:00-17:00 + timed AL 13:00-17:00 on the same work calendar | 17:30-22:30 (AL ignored, office fully busy) | 13:30-22:30 |
| 2 | Office 08:00-17:00 + timed AL 10:00-14:00 | 17:30-22:30, 1 busy block | 10:30-13:30, 17:30-22:30, 2 busy blocks |
| 3 | Sam's night Mon 7 21:00 → Tue 8 07:30 + timed leave over all of it | Mon 08:00-20:30, Tue 14:00-22:30 | Mon and Tue 08:00-22:30, no busy blocks |
| 4 | Timed leave after the owner's `knownUntil`, or owner without coverage | Day unknown; leave not in `busy` | Day unknown; leave listed in `busy` |
| 5 | Waking hours 10:00-01:00, Sam known until 13 Dec | 13 Dec `good`, window 10:00-01:00 | 13 Dec `unknown` for Sam |

Unchanged:
- timed AL with no overlapping work (not busy);
- office 08:00-13:00 + AL 13:00-17:00 (13:30-22:30);
- `other` coded "AL" (busy);
- leave on the family calendar (busy);
- all-day markers (never block, never free);
- days after `knownUntil` with ordinary waking hours.

**UI impact:** none on the approved Together Time screens. The demo seed writes only all-day rest and leave markers, and no timed absences. Settings require `wakeEnd > wakeStart`, so changes 1-5 cannot appear there. The UI unit tests were run unchanged against this engine (see `docs/engine/REPORT.md`).

## 5. Versioning, migration and tests
- **Versioning:** v0.3, additive: new optional reason fields, a new interface method and new types. No field changes meaning, except in comments that document behaviour.
- **Migration:** none. Availability is computed, never stored.
- **Contract tests:** optionally, shared fixtures `ABSENCE_EVENTS` with expected windows, so the UI and engine pin the same cases. For example, a timed AL 13:00-17:00 over the fixture office day, and leave over `EVENTS.samNight`.

**Impact by stream:**
- A UI: wording fix (§2 B); optional "free because of leave" annotations.
- C Sync: none.
- D Rota import: none. If it ever writes partial-day leave, it should use timed `leave` on the work calendar.
- E Platform: none.

---

## Status after sprint 4 (contract v0.3.0)

Stream B landed the engine part of v0.3 in `packages/contracts/src/engine.ts`, under the sprint 4 ownership exception. The lead landed every other contracts file at integration `36010a1`.

| Item | Status |
| --- | --- |
| §1 comment text (`RotaCoverage`, `restAfterNightMinutes`) | **Adopted** in `engine.ts`, extended with the `leaveCoversWork` rule. The `EventKind` comment lives in `model.ts`, which is lead-owned, and was not changed. Moving `WORK_KINDS`/`ABSENCE_KINDS` into contracts was not done (optional). |
| §2 A `explainAbsences` / `AbsenceEffect` in `CalendarEngineV3` | **Adopted.** `AbsenceEffect` gains `allDay: boolean` for confirmed all-day leave (ISS-060). |
| §2 B `eventTime` / `absenceEventId` on `event-starts`/`event-ends` | **Adopted, with one refinement:** the fields appear only when the boundary is not the occurrence's own start or end. Every other reason keeps the exact v0.2 shape, with no new keys, so existing outputs stay byte-identical. Three UI unit tests deep-compare reasons and keep passing. The UI rule is `reason.eventTime ?? <the occurrence's own time>`. |
| engine-003 item 1 `CalendarEngineV3` | **Adopted.** The types were moved verbatim (checked against the engine sources). The engine imports them from contracts and re-exports them by name. |
| engine-003 item 2 `EventSource.type: 'ics-import'` | The type was **adopted by the lead**. `importIcs` does not set `source` yet, because that needs a batch id and a file fingerprint from the caller (new optional `IcsImportOptions` fields; proposed for v0.4). |
| engine-003 item 3 | Superseded (unchanged). |
| engine-003 item 4 `X-SYNCLIFE-*` in INTERFACES.md | Lead (documentation). Add `X-SYNCLIFE-LEAVE-COVERS-WORK:TRUE\|FALSE`, written by export with extensions on and read by import, never inferred. |
| engine-003 item 5 `DayAvailability.wake` required | Not in v0.3; still proposed (low priority). |
| engine-003 item 6 predictions are not events | Lead (documentation). |
| v0.3 item 12 `leaveCoversWork` (ISS-060) | **Engine implemented.** See the next section. |

### ISS-060 semantics as implemented (approved by the lead; for ChatGPT)
An all-day occurrence with kind `leave`, on a work calendar, with `leaveCoversWork: true`:
- **What it replaces:** every `shift`/`work` occurrence **on the same calendar** whose local start date, in its own zone, is one of the leave's dates, in the leave's zone. That work is removed whole, with its travel and rest.
- **Dates count only when confirmed:** each date needs the owner's coverage (date ≤ `knownUntil`). Unknown days stay unknown.
- **A night shift belongs to its start date.** Leave on Tuesday leaves Monday's night shift, and its rest into Tuesday, busy. That is conservative: trimming by time overlap would free Tuesday morning after a night that was actually worked.
- **Never applies:** flag absent or `false`; kinds other than `leave`; the family calendar; the partner's calendar; the owner's other work calendars; timed events (where the flag has no effect).
- **How it travels:** `expandEvents` copies the flag to `Occurrence.leaveCoversWork` only when it is `true`. `validateEvent` accepts only booleans and ignores the flag where it has no meaning. ICS round trips keep it.

### Questions for the reviewer
1. Is "work recorded on the leave dates" (start-date rule) the intended reading of "overrides shifts", rather than trimming by time overlap?
2. Should `importIcs` honour `X-SYNCLIFE-LEAVE-COVERS-WORK:TRUE` from a file? It is never inferred, and the import is previewed before saving; files from other apps never carry it.
3. Sprint 3 items still open: rest after even a short remaining piece of a night shift, and the unknown-day rule for waking hours past midnight.
