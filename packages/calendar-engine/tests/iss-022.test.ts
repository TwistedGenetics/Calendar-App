// ISS-022: deliberate engine semantics that differ from the Phase 1 prototype,
// re-confirmed in sprint 3 with one named test each, for review. Synthetic data;
// Europe/London is GMT in December, so the instants read as local times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_DEFAULT_RULES, type AvailabilityInput, type CalendarEvent, type DayAvailability, type TimedEvent } from '@synclife/contracts';
import { CALENDARS, EVENTS, IDS, MARKER_EVENTS } from '@synclife/contracts/fixtures';
import { calculateAvailability, calculateWorkHours, expandEvents, findNextTogetherWindow } from '@synclife/calendar-engine';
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
const win = (d: DayAvailability) => d.windows.map((w) => `${local(w.start).slice(11)}-${local(w.end).slice(11)}`);
const on = (calendarId: string, kind: TimedEvent['kind'], start: string, end: string, location?: string) =>
  timed(start, end, { calendarId, kind, ...(location === undefined ? {} : { location }) });

test('ISS-022 (1): the travel exemption applies to shifts as well as work blocks (Phase 1 always gave shifts travel)', () => {
  for (const [calendarId, kind] of [
    [IDS.samWork, 'shift'],
    [IDS.jamieWork, 'work'],
  ] as const) {
    const home = on(calendarId, kind, '2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z', 'Working from home');
    const [d] = calculateAvailability(input([home], '2026-12-02', '2026-12-03'));
    assert.deepEqual(win(d!), ['08:00-09:00', '17:00-22:30'], kind);
    assert.equal(d!.windows[1]!.startReason.code === 'event-ends' && d!.windows[1]!.startReason.travelMinutes, 0, kind);
    const site = on(calendarId, kind, '2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z', 'Ward 7');
    assert.deepEqual(win(calculateAvailability(input([site], '2026-12-02', '2026-12-03'))[0]!), ['17:30-22:30'], kind);
  }
});

test('ISS-022 (2): post-night rest applies to overnight work blocks, not only shifts', () => {
  const nightWork = on(IDS.jamieWork, 'work', '2026-12-07T21:00:00Z', '2026-12-08T07:30:00Z', 'Data centre');
  const nightShift = on(IDS.samWork, 'shift', '2026-12-07T21:00:00Z', '2026-12-08T07:30:00Z', 'Ward 7');
  for (const ev of [nightWork, nightShift]) {
    const [, tue] = calculateAvailability(input([ev], '2026-12-07', '2026-12-09'));
    assert.deepEqual(win(tue!), ['14:00-22:30'], ev.kind);
    assert.deepEqual(tue!.windows[0]!.startReason, { code: 'event-ends', eventId: ev.id, calendarId: ev.calendarId, userId: ev.calendarId === IDS.jamieWork ? IDS.jamie : IDS.sam, travelMinutes: 30, restMinutes: 360 });
  }
  // Other kinds get no rest (or travel), even overnight on a work calendar.
  const lateMeeting = on(IDS.jamieWork, 'meeting', '2026-12-07T21:00:00Z', '2026-12-08T07:30:00Z', 'Data centre');
  assert.deepEqual(win(calculateAvailability(input([lateMeeting], '2026-12-07', '2026-12-09'))[1]!), ['08:00-22:30']);
  // Ending exactly at local midnight is not overnight.
  const toMidnight = on(IDS.jamieWork, 'work', '2026-12-07T16:00:00Z', '2026-12-08T00:00:00Z', 'Office');
  assert.deepEqual(win(calculateAvailability(input([toMidnight], '2026-12-07', '2026-12-09'))[1]!), ['08:00-22:30']);
});

test('ISS-022 (3): a partner with a work calendar but no coverage entry is unknown on every day, never free', () => {
  const jamieOnly = [{ userId: IDS.jamie, knownUntil: null }];
  for (const events of [[], [EVENTS.samEarly], [MARKER_EVENTS.samRestDay]] as CalendarEvent[][]) {
    const days = calculateAvailability(input(events, '2026-12-01', '2026-12-31', { coverage: jamieOnly }));
    assert.equal(days.length, 30);
    for (const d of days) {
      assert.equal(d.status, 'unknown', d.date);
      assert.deepEqual(d.unknownFor, [IDS.sam], d.date);
      assert.deepEqual([d.windows, d.totalFreeMinutes], [[], 0], d.date);
    }
  }
  // Coverage for somebody else (not a work-calendar owner here) does not help.
  const stranger = calculateAvailability(input([], '2026-12-01', '2026-12-02', { coverage: [...jamieOnly, { userId: IDS.outsider, knownUntil: null }] }));
  assert.deepEqual(stranger[0]!.unknownFor, [IDS.sam]);
  // Find Next answers `unknown`, not `none`.
  const r = findNextTogetherWindow(input([], '2026-12-01', '2026-12-31', { coverage: jamieOnly }), '2026-12-01T10:30:00Z');
  assert.equal(r.status, 'unknown');
  if (r.status === 'unknown') assert.deepEqual([r.unknownFrom, r.unknownFor], ['2026-12-01', [IDS.sam]]);
});

test('ISS-022 related (engine decision 3): only shift and work count as work hours and get buffers; meetings inside an office day are not double counted', () => {
  const office = on(IDS.jamieWork, 'work', '2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z', 'Office');
  const meeting = on(IDS.jamieWork, 'meeting', '2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z', 'Office');
  const occ = expandEvents([office, meeting], { start: '2026-12-01T00:00:00Z', end: '2026-12-04T00:00:00Z' });
  const hours = calculateWorkHours(occ, IDS.jamieWork, { start: '2026-12-01T00:00:00Z', end: '2026-12-04T00:00:00Z' });
  assert.deepEqual([hours.count, hours.totalMinutes], [1, 480]);
  const [d] = calculateAvailability(input([office, meeting], '2026-12-02', '2026-12-03'));
  assert.deepEqual(win(d!), ['17:30-22:30']);
  assert.deepEqual(
    d!.busy.map((b) => [b.eventId, b.start, b.end]),
    [
      [office.id, '2026-12-02T08:30:00Z', '2026-12-02T17:30:00Z'],
      [meeting.id, '2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z'],
    ],
  );
});
