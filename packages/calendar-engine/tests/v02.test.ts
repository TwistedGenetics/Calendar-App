// Contract v0.2 (CalendarEngineV2) behaviour: detailed expansion, clash filters,
// work-hours kinds, waking windows and the rota day marker guarantees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_DEFAULT_RULES, type AvailabilityInput, type CalendarEngineV2, type CalendarEvent, type Occurrence } from '@synclife/contracts';
import { ALL_EVENTS, CALENDARS, COVERAGE, EVENTS, IDS, MARKER_EVENTS } from '@synclife/contracts/fixtures';
import {
  MAX_OCCURRENCES_PER_SERIES,
  calculateAvailability,
  calculateWorkHours,
  detectClashes,
  engine,
  expandEvents,
  expandEventsDetailed,
  resolveLocalDateTime,
  validateEvent,
} from '@synclife/calendar-engine';
import { allDay, prng, timed } from './helpers';

const DEC = { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' };
const WIDE = { start: '2026-01-01T00:00:00Z', end: '2028-01-01T00:00:00Z' };
const ALWAYS = [
  { userId: IDS.jamie, knownUntil: null },
  { userId: IDS.sam, knownUntil: null },
];
const MARKERS: CalendarEvent[] = Object.values(MARKER_EVENTS);

function availInput(events: CalendarEvent[], startDate: string, endDate: string, extra: Partial<AvailabilityInput> = {}): AvailabilityInput {
  const DAY = 86_400_000;
  const window = {
    start: new Date(Date.parse(`${startDate}T00:00:00Z`) - 2 * DAY).toISOString(),
    end: new Date(Date.parse(`${endDate}T00:00:00Z`) + 2 * DAY).toISOString(),
  };
  return { range: { startDate, endDate }, zone: 'Europe/London', occurrences: expandEvents(events, window), calendars: CALENDARS, coverage: ALWAYS, rules: ENGINE_DEFAULT_RULES, ...extra };
}

test('engine is a CalendarEngineV2 and expandEvents equals expandEventsDetailed(...).occurrences', () => {
  const v2: CalendarEngineV2 = engine;
  assert.equal(typeof v2.expandEventsDetailed, 'function');
  const detailed = expandEventsDetailed(ALL_EVENTS, WIDE);
  assert.deepEqual(detailed.occurrences, expandEvents(ALL_EVENTS, WIDE));
  assert.deepEqual(detailed.truncated, []);
});

test('expandEventsDetailed: maxPerSeries caps each series and reports truncated series once, in input order', () => {
  const daily = timed('2026-12-01T09:00:00Z', '2026-12-01T09:15:00Z', { recurrence: { freq: 'daily', interval: 1 } });
  const weekly = timed('2026-12-02T18:00:00Z', '2026-12-02T19:00:00Z', { recurrence: { freq: 'weekly', interval: 1 } });
  const single = timed('2026-12-05T10:00:00Z', '2026-12-05T11:00:00Z');
  const r = expandEventsDetailed([weekly, daily, single], DEC, { maxPerSeries: 4 });
  const by = (id: string) => r.occurrences.filter((o) => o.eventId === id);
  assert.equal(by(daily.id).length, 4);
  assert.equal(by(weekly.id).length, 4);
  assert.equal(by(single.id).length, 1);
  // The emitted occurrences are the earliest ones.
  assert.deepEqual(
    by(daily.id).map((o) => o.occurrenceDate),
    ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'],
  );
  assert.deepEqual(r.truncated, [weekly.id, daily.id]);
});

test('expandEventsDetailed: a series with exactly maxPerSeries occurrences in the window is not truncated', () => {
  const weekly = timed('2026-12-02T18:00:00Z', '2026-12-02T19:00:00Z', { recurrence: { freq: 'weekly', interval: 1 } });
  // Wednesdays in December 2026: 2, 9, 16, 23, 30.
  assert.deepEqual(expandEventsDetailed([weekly], DEC, { maxPerSeries: 5 }).truncated, []);
  assert.deepEqual(expandEventsDetailed([weekly], DEC, { maxPerSeries: 4 }).truncated, [weekly.id]);
  // Count-limited series that ends inside the window is never truncated.
  const counted = timed('2026-12-02T18:00:00Z', '2026-12-02T19:00:00Z', { recurrence: { freq: 'daily', interval: 1, count: 3 } });
  assert.deepEqual(expandEventsDetailed([counted], DEC, { maxPerSeries: 3 }).truncated, []);
});

test('expandEventsDetailed: default cap is MAX_OCCURRENCES_PER_SERIES and larger requests are clamped to it', () => {
  const minutely = timed('1990-01-01T00:00:00Z', '1990-01-01T00:01:00Z', { recurrence: { freq: 'daily', interval: 1 } });
  const window = { start: '1990-01-01T00:00:00Z', end: '2100-01-01T00:00:00Z' };
  const def = expandEventsDetailed([minutely], window);
  assert.equal(def.occurrences.length, MAX_OCCURRENCES_PER_SERIES);
  assert.deepEqual(def.truncated, [minutely.id]);
  const big = expandEventsDetailed([minutely], window, { maxPerSeries: MAX_OCCURRENCES_PER_SERIES * 10 });
  assert.equal(big.occurrences.length, MAX_OCCURRENCES_PER_SERIES);
});

test('expandEventsDetailed: invalid maxPerSeries throws RangeError; moved occurrences are never capped', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => expandEventsDetailed(ALL_EVENTS, DEC, { maxPerSeries: bad }), RangeError, String(bad));
  }
  const r = expandEventsDetailed(ALL_EVENTS, DEC, { maxPerSeries: 1 });
  assert.ok(r.occurrences.some((o) => o.eventId === EVENTS.binsMoved.id));
  assert.deepEqual(r.truncated, [EVENTS.binsSeries.id]);
});

test('detectClashes: sameCalendarOnly and acrossCalendarsOnly partition the clashes; both together give none', () => {
  const rnd = prng(424242);
  const cals = [IDS.jamieWork, IDS.samWork, IDS.family];
  const base = Date.parse('2026-12-01T06:00:00Z');
  const events = Array.from({ length: 80 }, () => {
    const s = base + Math.floor(rnd() * 14 * 24 * 4) * 15 * 60_000;
    const e = s + (1 + Math.floor(rnd() * 16)) * 15 * 60_000;
    return timed(new Date(s).toISOString(), new Date(e).toISOString(), { calendarId: cals[Math.floor(rnd() * 3)]! });
  });
  const occ = expandEvents(events, { start: '2026-11-01T00:00:00Z', end: '2027-01-01T00:00:00Z' });
  const key = (c: { a: Occurrence; b: Occurrence }) => `${c.a.eventId}|${c.b.eventId}`;
  const all = detectClashes(occ).map(key);
  const same = detectClashes(occ, { sameCalendarOnly: true });
  const across = detectClashes(occ, { acrossCalendarsOnly: true });
  assert.ok(same.length > 0 && across.length > 0, `${same.length}/${across.length}`);
  assert.ok(same.every((c) => c.a.calendarId === c.b.calendarId));
  assert.ok(across.every((c) => c.a.calendarId !== c.b.calendarId));
  assert.deepEqual([...same.map(key), ...across.map(key)].sort(), [...all].sort());
  assert.deepEqual(detectClashes(occ, { sameCalendarOnly: true, acrossCalendarsOnly: true }), []);
});

test('detectClashes: fixture shift vs office is an across-calendar clash; filters combine with ignoreAllDay', () => {
  const day = expandEvents(ALL_EVENTS, { start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' });
  assert.equal(detectClashes(day, { acrossCalendarsOnly: true }).length, 1);
  assert.equal(detectClashes(day, { sameCalendarOnly: true }).length, 0);
  const lunch = timed('2026-12-12T12:00:00Z', '2026-12-12T13:00:00Z', { calendarId: IDS.family });
  const occ = expandEvents([EVENTS.lakeDistrict, lunch], DEC);
  assert.equal(detectClashes(occ, { sameCalendarOnly: true }).length, 1);
  assert.equal(detectClashes(occ, { sameCalendarOnly: true, ignoreAllDay: true }).length, 0);
});

test('calculateWorkHours: options.kinds selects kinds; default stays shift + work', () => {
  const meeting = timed('2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z', { calendarId: IDS.jamieWork, kind: 'meeting' });
  const occ = expandEvents([...ALL_EVENTS, meeting], DEC);
  const def = calculateWorkHours(occ, IDS.jamieWork, DEC);
  assert.deepEqual(def, calculateWorkHours(occ, IDS.jamieWork, DEC, { kinds: ['shift', 'work'] }));
  assert.equal(def.count, 1); // the office day
  const meetings = calculateWorkHours(occ, IDS.jamieWork, DEC, { kinds: ['meeting'] });
  assert.equal(meetings.count, 1);
  assert.equal(meetings.totalMinutes, 60);
  assert.equal(calculateWorkHours(occ, IDS.jamieWork, DEC, { kinds: [] }).count, 0);
  assert.throws(() => calculateWorkHours(occ, IDS.jamieWork, DEC, { kinds: 'meeting' as never }), RangeError);
});

test('DayAvailability.wake: waking window as instants on every day, correct on both DST days', () => {
  const r = (date: string, time: string) => {
    const x = resolveLocalDateTime(date, time, 'Europe/London', { ambiguous: 'earlier', nonexistent: 'shift-forward' });
    assert.ok(x.ok);
    return x.instant;
  };
  const days = calculateAvailability(availInput([], '2026-03-28', '2026-03-31'));
  assert.deepEqual(
    days.map((d) => d.wake),
    ['2026-03-28', '2026-03-29', '2026-03-30'].map((d) => ({ start: r(d, '08:00'), end: r(d, '22:30') })),
  );
  assert.deepEqual(days[1]!.wake, { start: '2026-03-29T07:00:00Z', end: '2026-03-29T21:30:00Z' });
  const autumn = calculateAvailability(availInput([], '2026-10-25', '2026-10-26'));
  assert.deepEqual(autumn[0]!.wake, { start: '2026-10-25T08:00:00Z', end: '2026-10-25T22:30:00Z' });
  // Unknown days carry the waking window too; wakeEnd before wakeStart ends next day.
  const unknown = calculateAvailability(availInput([], '2026-12-14', '2026-12-15', { coverage: COVERAGE }));
  assert.equal(unknown[0]!.status, 'unknown');
  assert.deepEqual(unknown[0]!.wake, { start: '2026-12-14T08:00:00Z', end: '2026-12-14T22:30:00Z' });
  const late = calculateAvailability(availInput([], '2026-12-01', '2026-12-02', { rules: { ...ENGINE_DEFAULT_RULES, wakeStart: '10:00', wakeEnd: '01:00' } }));
  assert.deepEqual(late[0]!.wake, { start: '2026-12-01T10:00:00Z', end: '2026-12-02T01:00:00Z' });
});

test('markers: MARKER_EVENTS validate and never change availability (windows, status, busy)', () => {
  for (const m of MARKERS) assert.ok(validateEvent(m, { calendars: CALENDARS, actingUserId: m.createdBy }).ok, m.title);
  for (const coverage of [ALWAYS, COVERAGE]) {
    const without = calculateAvailability(availInput(ALL_EVENTS, '2026-12-10', '2026-12-18', { coverage }));
    const withMarkers = calculateAvailability(availInput([...ALL_EVENTS, ...MARKERS], '2026-12-10', '2026-12-18', { coverage }));
    assert.deepEqual(withMarkers, without);
  }
  // A rest-day marker after knownUntil does not make Sam known (still unknown, never free).
  const d14 = calculateAvailability(availInput([...MARKERS], '2026-12-14', '2026-12-15', { coverage: COVERAGE }))[0]!;
  assert.equal(d14.status, 'unknown');
  assert.deepEqual(d14.unknownFor, [IDS.sam]);
  assert.deepEqual(d14.windows, []);
});

test('markers: never counted as work, whatever kinds are requested', () => {
  const occ = expandEvents([...ALL_EVENTS, ...MARKERS], DEC);
  assert.ok(occ.some((o) => o.kind === 'rest') && occ.some((o) => o.kind === 'leave'));
  for (const cal of [IDS.samWork, IDS.jamieWork]) {
    assert.deepEqual(calculateWorkHours(occ, cal, DEC), calculateWorkHours(expandEvents(ALL_EVENTS, DEC), cal, DEC));
    assert.equal(calculateWorkHours(occ, cal, DEC, { kinds: ['rest', 'leave'] }).count, 0);
  }
});

test('markers: timed rest/leave on a work calendar never block; on the family calendar they do', () => {
  const leave = timed('2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z', { calendarId: IDS.jamieWork, kind: 'leave', shiftCode: 'AL' });
  const rest = timed('2026-12-02T09:00:00Z', '2026-12-02T12:00:00Z', { calendarId: IDS.samWork, kind: 'rest', shiftCode: 'OFF' });
  const base = calculateAvailability(availInput([], '2026-12-02', '2026-12-03'))[0]!;
  const d = calculateAvailability(availInput([leave, rest], '2026-12-02', '2026-12-03'))[0]!;
  assert.deepEqual(d, base);
  const familyLeave = timed('2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z', { calendarId: IDS.family, kind: 'leave' });
  const f = calculateAvailability(availInput([familyLeave], '2026-12-02', '2026-12-03'))[0]!;
  assert.equal(f.busy.length, 1);
  assert.equal(f.windows.length, 2);
  // All-day leave on a work calendar (marker shape) does not block either.
  const marker = allDay('2026-12-02', '2026-12-03', { calendarId: IDS.jamieWork, kind: 'leave', shiftCode: 'AL' });
  assert.deepEqual(calculateAvailability(availInput([marker], '2026-12-02', '2026-12-03'))[0], base);
});
