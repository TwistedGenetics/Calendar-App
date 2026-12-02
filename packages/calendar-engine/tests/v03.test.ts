// Contract v0.3 (item 5): the engine conforms to CalendarEngineV3; v0.2 and v0.1
// callers keep working unchanged; reason eventTime/absenceEventId (ISS-049).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENGINE_DEFAULT_RULES,
  type AvailabilityInput,
  type CalendarEngine,
  type CalendarEngineV2,
  type CalendarEngineV3,
  type CalendarEvent,
  type FreeWindow,
  type RankedWindow as ContractRankedWindow,
  type TimedEvent,
  type WindowReason,
} from '@synclife/contracts';
import { ALL_EVENTS, CALENDARS, COVERAGE, IDS } from '@synclife/contracts/fixtures';
import * as pkg from '@synclife/calendar-engine';
import { engine, expandEvents, type AbsenceEffect, type RankedWindow } from '@synclife/calendar-engine';
import { local, timed } from './helpers';

const DAY = 86_400_000;
const ALWAYS = [
  { userId: IDS.jamie, knownUntil: null },
  { userId: IDS.sam, knownUntil: null },
];
function input(events: CalendarEvent[], startDate: string, endDate: string, extra: Partial<AvailabilityInput> = {}): AvailabilityInput {
  const window = {
    start: new Date(Date.parse(`${startDate}T00:00:00Z`) - 2 * DAY).toISOString(),
    end: new Date(Date.parse(`${endDate}T00:00:00Z`) + 2 * DAY).toISOString(),
  };
  return { range: { startDate, endDate }, zone: 'Europe/London', occurrences: expandEvents(events, window), calendars: CALENDARS, coverage: ALWAYS, rules: ENGINE_DEFAULT_RULES, ...extra };
}
const office = (start: string, end: string, extra: Partial<TimedEvent> = {}) =>
  timed(start, end, { calendarId: IDS.jamieWork, kind: 'work', title: 'Office', location: 'Canal Street office', ...extra });
const leave = (start: string, end: string, extra: Partial<TimedEvent> = {}) => timed(start, end, { calendarId: IDS.jamieWork, kind: 'leave', title: 'Annual leave', shiftCode: 'AL', ...extra });

test('v0.3: engine satisfies CalendarEngineV3; every member is the named export', () => {
  const v3 = engine satisfies CalendarEngineV3;
  const members = Object.keys(v3).sort();
  assert.deepEqual(members, [
    'calculateAvailability',
    'calculateWorkHours',
    'detectClashes',
    'detectShiftPattern',
    'expandEvents',
    'expandEventsDetailed',
    'explainAbsences',
    'exportCalendarIcs',
    'findNextTogetherWindow',
    'importIcs',
    'projectPattern',
    'rankTogetherWindows',
    'resolveLocalDateTime',
    'validateEvent',
  ]);
  for (const m of members) assert.equal((v3 as unknown as Record<string, unknown>)[m], (pkg as unknown as Record<string, unknown>)[m], m);
});

test('v0.3 compatibility: a caller written against CalendarEngineV2 (and v0.1 CalendarEngine) runs unchanged', () => {
  // Only the V2 / V1 surface is used here, exactly as a sprint 2 caller would.
  const v2Caller = (e: CalendarEngineV2) => {
    const detailed = e.expandEventsDetailed(ALL_EVENTS, { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' });
    const days = e.calculateAvailability({ range: { startDate: '2026-12-07', endDate: '2026-12-15' }, zone: 'Europe/London', occurrences: detailed.occurrences, calendars: CALENDARS, coverage: COVERAGE, rules: ENGINE_DEFAULT_RULES });
    return { n: detailed.occurrences.length, statuses: days.map((d) => d.status), free: days.map((d) => d.totalFreeMinutes) };
  };
  const v1Caller = (e: CalendarEngine) => e.calculateWorkHours(e.expandEvents(ALL_EVENTS, { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' }), IDS.samWork, { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' });
  type UiLike = Pick<CalendarEngine, 'expandEvents' | 'calculateAvailability' | 'resolveLocalDateTime'>;
  const ui: UiLike = engine;
  const r = v2Caller(engine);
  assert.deepEqual(r.statuses, ['good', 'good', 'good', 'good', 'good', 'good', 'good', 'unknown']);
  assert.equal(r.free[1], 510); // Tue 8: 14:00-22:30 after Sam's night (unchanged since sprint 1)
  assert.equal(v1Caller(engine).count, 2);
  assert.equal(typeof ui.resolveLocalDateTime, 'function');
  // The fixtures (no absences) produce v0.2-shaped reasons only: no eventTime / absenceEventId keys.
  const reasons = pkg.calculateAvailability(input(ALL_EVENTS, '2026-12-01', '2026-12-15', { coverage: COVERAGE })).flatMap((d) => d.windows.flatMap((w) => [w.startReason, w.endReason]));
  assert.ok(reasons.length > 20);
  assert.ok(reasons.every((x) => !('eventTime' in x) && !('absenceEventId' in x)));
});

test('v0.3 compatibility: types re-exported by the engine are the contract types', () => {
  const fromEngine: RankedWindow = { start: 'a', end: 'b', minutes: 1, startReason: { code: 'wake-start', at: '08:00' }, endReason: { code: 'wake-end', at: '22:30' }, date: '2026-12-01', weekday: 'TU', score: 0, reasons: [] };
  const fromContract: ContractRankedWindow = fromEngine;
  const back: RankedWindow = fromContract;
  const effect: AbsenceEffect[] = pkg.explainAbsences(input([], '2026-12-01', '2026-12-02'));
  assert.deepEqual([back.score, effect], [0, []]);
});

const reasonAt = (w: FreeWindow, side: 'start' | 'end'): WindowReason => (side === 'start' ? w.startReason : w.endReason);
const times = (r: WindowReason) => (r.code === 'event-ends' || r.code === 'event-starts' ? [r.eventTime ?? null, r.absenceEventId ?? null] : null);

test('ISS-049 reasons: a boundary cut by leave carries eventTime and absenceEventId; own boundaries do not', () => {
  // Office 08:00-17:00 with leave 10:00-14:00: work 08:00-10:00 and 14:00-17:00 remain.
  const work = office('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const al = leave('2026-12-02T10:00:00Z', '2026-12-02T14:00:00Z');
  const [d] = pkg.calculateAvailability(input([work, al], '2026-12-02', '2026-12-03'));
  const [mid, evening] = d!.windows;
  assert.equal(`${local(mid!.start).slice(11)}-${local(mid!.end).slice(11)}`, '10:30-13:30');
  assert.deepEqual(times(reasonAt(mid!, 'start')), ['2026-12-02T10:00:00Z', al.id], 'Office ends 10:00 (leave from 10:00) + 30 min travel');
  assert.deepEqual(times(reasonAt(mid!, 'end')), ['2026-12-02T14:00:00Z', al.id], 'Office resumes 14:00 (leave until 14:00) - 30 min travel');
  // The evening starts after the office's own end (17:00): v0.2 shape, no extra keys.
  assert.deepEqual(evening!.startReason, { code: 'event-ends', eventId: work.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 30, restMinutes: 0 });
});

test('ISS-049 reasons: with overlapping absences each boundary names the absence that made it (ties: smallest id)', () => {
  const work = office('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const a = leave('2026-12-02T10:00:00Z', '2026-12-02T13:00:00Z');
  const b = timed('2026-12-02T12:00:00Z', '2026-12-02T15:00:00Z', { calendarId: IDS.jamieWork, kind: 'rest' });
  const [d] = pkg.calculateAvailability(input([work, a, b], '2026-12-02', '2026-12-03'));
  assert.deepEqual(times(d!.windows[0]!.startReason), ['2026-12-02T10:00:00Z', a.id]);
  assert.deepEqual(times(d!.windows[0]!.endReason), ['2026-12-02T15:00:00Z', b.id]);
  // Two absences starting at the same time: the smaller event id is named.
  const c = leave('2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z');
  const [first] = [a.id, c.id].sort();
  const [d2] = pkg.calculateAvailability(input([work, a, c], '2026-12-02', '2026-12-03'));
  assert.deepEqual(times(d2!.windows[0]!.startReason), ['2026-12-02T10:00:00Z', first]);
});
