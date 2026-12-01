import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent } from '@synclife/contracts';
import { ALL_EVENTS, EVENTS, RECURRENCE_CASES } from '@synclife/contracts/fixtures';
import { expandEvents } from '@synclife/calendar-engine';
import { MAX_OCCURRENCES_PER_SERIES } from '../src/expand';
import { allDay, hours, local, starts, timed } from './helpers';

const DEC = { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' };

test('RECURRENCE_CASES from the shared fixtures', () => {
  for (const c of RECURRENCE_CASES) {
    const got = expandEvents(ALL_EVENTS, c.window).filter((o) => o.eventId === c.eventId);
    assert.deepEqual(starts(got), c.expectedStarts, c.name);
  }
});

test('December fixture expansion: tombstone skipped, moved occurrence linked, all-day and overnight kept', () => {
  const occ = expandEvents(ALL_EVENTS, DEC);
  assert.ok(!occ.some((o) => o.eventId === EVENTS.deletedAppointment.id), 'tombstone must not expand');
  const moved = occ.filter((o) => o.eventId === EVENTS.binsMoved.id);
  assert.equal(moved.length, 1);
  assert.equal(moved[0]!.seriesId, EVENTS.binsSeries.id);
  assert.equal(moved[0]!.occurrenceDate, '2026-12-22');
  const bins = occ.filter((o) => o.seriesId === EVENTS.binsSeries.id);
  assert.deepEqual(bins.map((o) => o.occurrenceDate), ['2026-12-02', '2026-12-09', '2026-12-16', '2026-12-22']);
  assert.ok(bins.every((o) => local(o.start).endsWith('20:00')));

  const lake = occ.find((o) => o.eventId === EVENTS.lakeDistrict.id)!;
  assert.deepEqual(
    { allDay: lake.allDay, start: lake.start, end: lake.end, date: lake.occurrenceDate },
    { allDay: true, start: '2026-12-12T00:00:00Z', end: '2026-12-14T00:00:00Z', date: '2026-12-12' },
  );
  const night = occ.find((o) => o.eventId === EVENTS.samNight.id)!;
  assert.deepEqual([night.start, night.end, night.occurrenceDate, night.breakMinutes, night.shiftCode, night.location], [
    '2026-12-07T21:00:00Z',
    '2026-12-08T07:30:00Z',
    '2026-12-07',
    45,
    'N',
    'Ward 7',
  ]);
  assert.equal(night.seriesId, undefined, 'non-recurring occurrences carry no seriesId');
  // Sorted by start.
  for (let i = 1; i < occ.length; i++) assert.ok(Date.parse(occ[i - 1]!.start) <= Date.parse(occ[i]!.start));
  assert.deepEqual(new Set(occ.map((o) => o.eventId)), new Set([
    EVENTS.jamieOffice.id, EVENTS.samEarly.id, EVENTS.samNight.id, EVENTS.familyDinner.id, EVENTS.lakeDistrict.id, EVENTS.binsSeries.id, EVENTS.binsMoved.id,
  ]));
});

test('inputs are not mutated', () => {
  const copy = structuredClone(ALL_EVENTS);
  expandEvents(ALL_EVENTS, DEC);
  assert.deepEqual(ALL_EVENTS, copy);
});

test('count includes the first instance and is not extended by exceptions', () => {
  const e = { ...EVENTS.dailyStandup, recurrence: { ...EVENTS.dailyStandup.recurrence!, exceptions: ['2026-03-28'] } };
  const got = expandEvents([e], { start: '2026-03-01T00:00:00Z', end: '2026-05-01T00:00:00Z' });
  assert.deepEqual(starts(got), ['2026-03-27T09:00:00Z', '2026-03-29T08:00:00Z', '2026-03-30T08:00:00Z']);
});

test('until is an inclusive local date; interval steps from the first instance', () => {
  const e = timed('2026-01-05T10:00:00Z', '2026-01-05T11:00:00Z', { recurrence: { freq: 'daily', interval: 3, until: '2026-01-14' } });
  assert.deepEqual(expandEvents([e], { start: '2026-01-01T00:00:00Z', end: '2026-02-01T00:00:00Z' }).map((o) => o.occurrenceDate), [
    '2026-01-05',
    '2026-01-08',
    '2026-01-11',
    '2026-01-14',
  ]);
});

test('weekly with several weekdays and interval 2 (weeks start Monday)', () => {
  // Thu 8 Jan 2026 start; every other week on Mon and Thu.
  const e = timed('2026-01-08T18:00:00Z', '2026-01-08T19:00:00Z', { recurrence: { freq: 'weekly', interval: 2, byWeekday: ['TH', 'MO'], count: 5 } });
  assert.deepEqual(expandEvents([e], { start: '2026-01-01T00:00:00Z', end: '2026-03-01T00:00:00Z' }).map((o) => o.occurrenceDate), [
    '2026-01-08',
    '2026-01-19',
    '2026-01-22',
    '2026-02-02',
    '2026-02-05',
  ]);
});

test('daily byWeekday limits to working days', () => {
  const e = timed('2026-12-04T08:00:00Z', '2026-12-04T09:00:00Z', { recurrence: { freq: 'daily', interval: 1, byWeekday: ['MO', 'TU', 'WE', 'TH', 'FR'] } });
  const got = expandEvents([e], { start: '2026-12-04T00:00:00Z', end: '2026-12-12T00:00:00Z' });
  assert.deepEqual(got.map((o) => o.occurrenceDate), ['2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
});

test('monthly on the 31st skips short months; yearly on 29 Feb only in leap years', () => {
  const m = timed('2026-01-31T12:00:00Z', '2026-01-31T13:00:00Z', { recurrence: { freq: 'monthly', interval: 1, count: 4 } });
  assert.deepEqual(expandEvents([m], { start: '2026-01-01T00:00:00Z', end: '2027-01-01T00:00:00Z' }).map((o) => o.occurrenceDate), [
    '2026-01-31',
    '2026-03-31',
    '2026-05-31',
    '2026-07-31',
  ]);
  const y = allDay('2024-02-29', '2024-03-01', { kind: 'birthday', recurrence: { freq: 'yearly', interval: 1 } });
  assert.deepEqual(expandEvents([y], { start: '2024-01-01T00:00:00Z', end: '2033-01-01T00:00:00Z' }).map((o) => o.occurrenceDate), [
    '2024-02-29',
    '2028-02-29',
    '2032-02-29',
  ]);
  const tuesdays = timed('2026-12-01T19:00:00Z', '2026-12-01T20:00:00Z', { recurrence: { freq: 'monthly', interval: 1, byWeekday: ['TU'], count: 6 } });
  assert.deepEqual(expandEvents([tuesdays], { start: '2026-12-01T00:00:00Z', end: '2027-03-01T00:00:00Z' }).map((o) => o.occurrenceDate), [
    '2026-12-01',
    '2026-12-08',
    '2026-12-15',
    '2026-12-22',
    '2026-12-29',
    '2027-01-05',
  ]);
});

test('recurring overnight shift keeps wall-clock start and end across spring-forward and fall-back', () => {
  // Sat 21:00 -> Sun 07:00 London, weekly.
  const spring = timed('2026-03-14T21:00:00Z', '2026-03-15T07:00:00Z', { kind: 'shift', calendarId: EVENTS.samNight.calendarId, recurrence: { freq: 'weekly', interval: 1, count: 4 } });
  const s = expandEvents([spring], { start: '2026-03-01T00:00:00Z', end: '2026-04-30T00:00:00Z' });
  assert.deepEqual(s.map(hours), [10, 10, 9, 10]);
  assert.ok(s.every((o) => local(o.start).endsWith('21:00') && local(o.end).endsWith('07:00')));
  assert.deepEqual([s[2]!.start, s[2]!.end], [EVENTS.samNightSpringForward.start, EVENTS.samNightSpringForward.end]);

  const fall = timed('2026-10-10T20:00:00Z', '2026-10-11T06:00:00Z', { kind: 'shift', recurrence: { freq: 'weekly', interval: 1, count: 3 } });
  const f = expandEvents([fall], { start: '2026-10-01T00:00:00Z', end: '2026-11-30T00:00:00Z' });
  assert.deepEqual(f.map(hours), [10, 10, 11]);
  assert.deepEqual([f[2]!.start, f[2]!.end], [EVENTS.samNightFallBack.start, EVENTS.samNightFallBack.end]);
});

test('generated times in a DST gap move forward; ambiguous times take the earlier instant', () => {
  const e = timed('2026-03-27T01:30:00Z', '2026-03-27T01:45:00Z', { recurrence: { freq: 'daily', interval: 1 } });
  const spring = expandEvents([e], { start: '2026-03-28T00:00:00Z', end: '2026-03-31T00:00:00Z' });
  assert.deepEqual(starts(spring), ['2026-03-28T01:30:00Z', '2026-03-29T01:30:00Z', '2026-03-30T00:30:00Z']);
  assert.equal(local(spring[1]!.start), '2026-03-29 02:30');
  assert.ok(spring.every((o) => hours(o) === 0.25));
  const fall = expandEvents([e], { start: '2026-10-24T00:00:00Z', end: '2026-10-27T00:00:00Z' });
  assert.deepEqual(starts(fall), ['2026-10-24T00:30:00Z', '2026-10-25T00:30:00Z', '2026-10-26T01:30:00Z']);
});

test('other zones: New York daily 09:00 keeps wall time; Kolkata half-hour offset', () => {
  const ny = timed('2026-03-06T14:00:00Z', '2026-03-06T15:00:00Z', { zone: 'America/New_York', recurrence: { freq: 'daily', interval: 1, count: 4 } });
  assert.deepEqual(starts(expandEvents([ny], { start: '2026-03-01T00:00:00Z', end: '2026-04-01T00:00:00Z' })), [
    '2026-03-06T14:00:00Z',
    '2026-03-07T14:00:00Z',
    '2026-03-08T13:00:00Z',
    '2026-03-09T13:00:00Z',
  ]);
  const syd = allDay('2026-04-05', '2026-04-06', { zone: 'Australia/Sydney' });
  const [o] = expandEvents([syd], { start: '2026-04-01T00:00:00Z', end: '2026-04-10T00:00:00Z' });
  assert.deepEqual([o!.start, o!.end, hours(o!)], ['2026-04-04T13:00:00Z', '2026-04-05T14:00:00Z', 25]);
  const kol = allDay('2026-07-01', '2026-07-02', { zone: 'Asia/Kolkata' });
  const [k] = expandEvents([kol], { start: '2026-06-01T00:00:00Z', end: '2026-08-01T00:00:00Z' });
  assert.deepEqual([k!.start, k!.end], ['2026-06-30T18:30:00Z', '2026-07-01T18:30:00Z']);
});

test('all-day occurrences use local midnights: 23 h and 25 h days', () => {
  const e = allDay('2026-03-22', '2026-03-23', { recurrence: { freq: 'weekly', interval: 1 } });
  const got = expandEvents([e], { start: '2026-03-20T00:00:00Z', end: '2026-11-01T00:00:00Z' });
  const spring = got.find((o) => o.occurrenceDate === '2026-03-29')!;
  const fall = got.find((o) => o.occurrenceDate === '2026-10-25')!;
  assert.deepEqual([spring.start, spring.end, hours(spring)], ['2026-03-29T00:00:00Z', '2026-03-29T23:00:00Z', 23]);
  assert.deepEqual([fall.start, fall.end, hours(fall)], ['2026-10-24T23:00:00Z', '2026-10-26T00:00:00Z', 25]);
  assert.ok(got.every((o) => o.allDay && local(o.start).endsWith('00:00') && local(o.end).endsWith('00:00')));
});

test('window is half-open and partial overlaps are included', () => {
  const e = timed('2026-12-01T09:00:00Z', '2026-12-01T10:00:00Z');
  assert.equal(expandEvents([e], { start: '2026-12-01T10:00:00Z', end: '2026-12-02T00:00:00Z' }).length, 0);
  assert.equal(expandEvents([e], { start: '2026-12-01T00:00:00Z', end: '2026-12-01T09:00:00Z' }).length, 0);
  assert.equal(expandEvents([e], { start: '2026-12-01T09:59:00Z', end: '2026-12-01T09:59:30Z' }).length, 1);
  // Overnight event that started before the window.
  assert.equal(expandEvents([EVENTS.samNight], { start: '2026-12-08T06:00:00Z', end: '2026-12-09T00:00:00Z' }).length, 1);
  // Recurring multi-day all-day event that started before the window.
  const trip = allDay('2026-01-01', '2026-01-04', { recurrence: { freq: 'monthly', interval: 1 } });
  const got = expandEvents([trip], { start: '2026-05-03T12:00:00Z', end: '2026-05-03T13:00:00Z' });
  assert.deepEqual(got.map((o) => o.occurrenceDate), ['2026-05-01']);
  assert.deepEqual(expandEvents([e], { start: '2026-12-02T00:00:00Z', end: '2026-12-01T00:00:00Z' }), []);
  assert.throws(() => expandEvents([e], { start: 'yesterday', end: '2026-12-01T00:00:00Z' }), RangeError);
});

test('unbounded series far from DTSTART jump ahead and keep wall time', () => {
  const e = timed('2001-06-01T08:00:00Z', '2001-06-01T09:00:00Z', { recurrence: { freq: 'daily', interval: 1 } });
  const got = expandEvents([e], { start: '2040-01-06T00:00:00Z', end: '2040-01-13T00:00:00Z' });
  assert.equal(got.length, 7);
  assert.ok(got.every((o) => local(o.start).endsWith('09:00')));
  assert.equal(got[0]!.occurrenceDate, '2040-01-06');
});

test('moved occurrences: no duplicate if the series forgot the exception; deleted series hides them; tombstoned override does not', () => {
  const series = timed('2026-11-04T20:00:00Z', '2026-11-04T20:15:00Z', { recurrence: { freq: 'weekly', interval: 1 } });
  const moved = timed('2026-12-22T20:00:00Z', '2026-12-22T20:15:00Z', { recurrenceOf: { seriesId: series.id, originalStartDate: '2026-12-23' } });
  const got = expandEvents([series, moved], DEC);
  assert.deepEqual(got.map((o) => o.occurrenceDate), ['2026-12-02', '2026-12-09', '2026-12-16', '2026-12-22', '2026-12-30']);

  const deletedSeries = { ...series, deletedAt: '2026-11-30T00:00:00Z' };
  assert.deepEqual(expandEvents([deletedSeries, moved], DEC), []);

  const deletedOverride = { ...moved, deletedAt: '2026-11-30T00:00:00Z' };
  assert.deepEqual(expandEvents([series, deletedOverride], DEC).map((o) => o.occurrenceDate), ['2026-12-02', '2026-12-09', '2026-12-16', '2026-12-23', '2026-12-30']);
});

test('malformed events are skipped and unusable recurrences degrade to one instance', () => {
  const bad: CalendarEvent[] = [
    timed('2026-12-01T09:00:00Z', '2026-12-01T10:00:00Z', { zone: 'Mars/Olympus' }),
    timed('2026-12-01T10:00:00Z', '2026-12-01T09:00:00Z'),
    timed('not-a-time', '2026-12-01T09:00:00Z'),
    allDay('2026-12-05', '2026-12-05'),
  ];
  assert.deepEqual(expandEvents(bad, DEC), []);
  const zeroInterval = timed('2026-12-01T09:00:00Z', '2026-12-01T10:00:00Z', { recurrence: { freq: 'daily', interval: 0 } });
  assert.equal(expandEvents([zeroInterval], DEC).length, 1);
  const junkExceptions = timed('2026-12-01T09:00:00Z', '2026-12-01T10:00:00Z', { recurrence: { freq: 'daily', interval: 1, count: 3, exceptions: 42 as unknown as string[] } });
  assert.equal(expandEvents([junkExceptions], DEC).length, 3);
});

test('guard: a single series never emits more than MAX_OCCURRENCES_PER_SERIES in one call', () => {
  const e = timed('1990-01-01T12:00:00Z', '1990-01-01T12:30:00Z', { zone: 'UTC', recurrence: { freq: 'daily', interval: 1 } });
  const got = expandEvents([e], { start: '1990-01-01T00:00:00Z', end: '2100-01-01T00:00:00Z' });
  assert.equal(got.length, MAX_OCCURRENCES_PER_SERIES);
});
