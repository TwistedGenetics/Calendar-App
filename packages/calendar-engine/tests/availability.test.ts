import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_DEFAULT_RULES, type AvailabilityInput, type CalendarEvent, type DayAvailability } from '@synclife/contracts';
import { ALL_EVENTS, CALENDARS, COVERAGE, EVENTS, IDS } from '@synclife/contracts/fixtures';
import { calculateAvailability, expandEvents } from '@synclife/calendar-engine';
import { local, timed } from './helpers';

const ALWAYS = [
  { userId: IDS.jamie, knownUntil: null },
  { userId: IDS.sam, knownUntil: null },
];

/** Builds input for [startDate, endDate) from events, expanding with a day of margin. */
function input(events: CalendarEvent[], startDate: string, endDate: string, extra: Partial<AvailabilityInput> = {}): AvailabilityInput {
  const DAY = 86_400_000;
  const window = {
    start: new Date(Date.parse(`${startDate}T00:00:00Z`) - 2 * DAY).toISOString(),
    end: new Date(Date.parse(`${endDate}T00:00:00Z`) + 2 * DAY).toISOString(),
  };
  const occurrences = expandEvents(events, window);
  return { range: { startDate, endDate }, zone: 'Europe/London', occurrences, calendars: CALENDARS, coverage: ALWAYS, rules: ENGINE_DEFAULT_RULES, ...extra };
}
const windowsText = (d: DayAvailability) => d.windows.map((w) => `${local(w.start).slice(11)}-${local(w.end).slice(11)}`);
const day = (days: DayAvailability[], date: string) => days.find((d) => d.date === date)!;

// --- Ported from the Phase 1 prototype tests (apps/ui/tests/unit/together.test.ts) ---

test('prototype: no events -> the whole waking window is free', () => {
  const [d] = calculateAvailability(input([], '2026-12-01', '2026-12-02'));
  assert.deepEqual(windowsText(d!), ['08:00-22:30']);
  assert.equal(d!.status, 'good');
  assert.deepEqual(d!.windows[0]!.startReason, { code: 'wake-start', at: '08:00' });
  assert.deepEqual(d!.windows[0]!.endReason, { code: 'wake-end', at: '22:30' });
  assert.equal(d!.totalFreeMinutes, 870);
});

test('prototype: subtracts both work calendars plus travel, with structured reasons', () => {
  const sam = timed('2026-12-01T07:00:00Z', '2026-12-01T15:00:00Z', { calendarId: IDS.samWork, kind: 'shift', title: 'Early' });
  const jamie = timed('2026-12-01T09:00:00Z', '2026-12-01T17:30:00Z', { calendarId: IDS.jamieWork, kind: 'work', title: 'Office', location: 'Office' });
  const [d] = calculateAvailability(input([sam, jamie], '2026-12-01', '2026-12-02'));
  assert.deepEqual(windowsText(d!), ['18:00-22:30']);
  assert.deepEqual(d!.windows[0]!.startReason, { code: 'event-ends', eventId: jamie.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 30, restMinutes: 0 });
  assert.deepEqual(d!.busy.map((b) => [b.eventId, b.userId, b.start, b.end]), [
    [sam.id, IDS.sam, '2026-12-01T06:30:00Z', '2026-12-01T15:30:00Z'],
    [jamie.id, IDS.jamie, '2026-12-01T08:30:00Z', '2026-12-01T18:00:00Z'],
  ]);
});

test('prototype: remote work gets no travel buffer', () => {
  const remote = timed('2026-12-01T09:00:00Z', '2026-12-01T17:00:00Z', { calendarId: IDS.jamieWork, kind: 'work', location: 'Home (remote)' });
  const [d] = calculateAvailability(input([remote], '2026-12-01', '2026-12-02'));
  assert.deepEqual(windowsText(d!), ['08:00-09:00', '17:00-22:30']);
  assert.deepEqual(d!.windows[0]!.endReason, { code: 'event-starts', eventId: remote.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 0 });
});

test('prototype: night shift blocks the next morning with travel and rest', () => {
  const night = timed('2026-12-01T21:00:00Z', '2026-12-02T07:30:00Z', { calendarId: IDS.samWork, kind: 'shift' });
  const [, next] = calculateAvailability(input([night], '2026-12-01', '2026-12-03'));
  assert.deepEqual(windowsText(next!), ['14:00-22:30']);
  assert.deepEqual(next!.windows[0]!.startReason, { code: 'event-ends', eventId: night.id, calendarId: IDS.samWork, userId: IDS.sam, travelMinutes: 30, restMinutes: 360 });
});

test('prototype: shared family plans are subtracted too', () => {
  const lunch = timed('2026-12-01T12:00:00Z', '2026-12-01T14:00:00Z');
  const [d] = calculateAvailability(input([lunch], '2026-12-01', '2026-12-02'));
  assert.equal(d!.windows.length, 2);
  assert.equal(d!.totalFreeMinutes, 4 * 60 + 8 * 60 + 30);
  assert.equal(d!.busy[0]!.userId, null);
});

test('prototype: windows shorter than the minimum are dropped', () => {
  const [d] = calculateAvailability(input([timed('2026-12-01T08:30:00Z', '2026-12-01T21:45:00Z')], '2026-12-01', '2026-12-02'));
  assert.deepEqual(d!.windows, []);
  assert.equal(d!.status, 'none');
  const [l] = calculateAvailability(input([timed('2026-12-01T08:00:00Z', '2026-12-01T20:30:00Z')], '2026-12-01', '2026-12-02'));
  assert.equal(l!.status, 'limited');
  assert.equal(l!.totalFreeMinutes, 120);
});

// --- Shared fixtures with COVERAGE ---

test('fixture fortnight with COVERAGE: Mon 14 Dec is UNKNOWN for Sam, earlier days explained', () => {
  const days = calculateAvailability(input(ALL_EVENTS, '2026-12-01', '2026-12-15', { coverage: COVERAGE }));
  assert.equal(days.length, 14);
  assert.deepEqual(days.filter((d) => d.status === 'unknown').map((d) => d.date), ['2026-12-14']);
  const mon14 = day(days, '2026-12-14');
  assert.deepEqual([mon14.unknownFor, mon14.windows, mon14.totalFreeMinutes], [[IDS.sam], [], 0]);
  assert.equal(day(days, '2026-12-13').status, 'good');

  assert.deepEqual(windowsText(day(days, '2026-12-01')), ['18:00-22:30']);
  assert.deepEqual(windowsText(day(days, '2026-12-02')), ['08:00-20:00', '20:15-22:30']);
  assert.deepEqual(windowsText(day(days, '2026-12-03')), ['08:00-19:30']);
  assert.deepEqual(windowsText(day(days, '2026-12-07')), ['08:00-20:30']);
  const tue8 = day(days, '2026-12-08');
  assert.deepEqual(windowsText(tue8), ['14:00-22:30'], 'night rest, and the deleted dentist appointment does not block');
  assert.deepEqual(tue8.windows[0]!.startReason, { code: 'event-ends', eventId: EVENTS.samNight.id, calendarId: IDS.samWork, userId: IDS.sam, travelMinutes: 30, restMinutes: 360 });
  // The all-day Lake District trip does not block.
  assert.deepEqual(windowsText(day(days, '2026-12-12')), ['08:00-22:30']);
  for (const d of days) if (d.status !== 'unknown') assert.equal(d.status, d.totalFreeMinutes >= 180 ? 'good' : d.totalFreeMinutes > 0 ? 'limited' : 'none');
});

test('missing rota coverage is never free: a work-calendar owner without coverage is unknown', () => {
  const days = calculateAvailability(input([], '2026-12-01', '2026-12-03', { coverage: [{ userId: IDS.jamie, knownUntil: null }] }));
  assert.ok(days.every((d) => d.status === 'unknown' && d.unknownFor.length === 1 && d.unknownFor[0] === IDS.sam && d.windows.length === 0));
  const garbled = calculateAvailability(input([], '2026-12-01', '2026-12-02', { coverage: [...ALWAYS, { userId: IDS.jamie, knownUntil: 'soon' }] }));
  assert.deepEqual(garbled[0]!.unknownFor, [IDS.jamie]);
  // Both partners unknown, in coverage order.
  const both = calculateAvailability(input([], '2026-12-20', '2026-12-21', { coverage: [{ userId: IDS.jamie, knownUntil: '2026-12-19' }, ...COVERAGE.slice(1)] }));
  assert.deepEqual(both[0]!.unknownFor, [IDS.jamie, IDS.sam]);
});

// --- DST days ---

test('DST days: waking hours are wall-clock, totals are elapsed minutes', () => {
  const days = calculateAvailability(input([], '2026-03-28', '2026-03-31'));
  assert.deepEqual(days.map((d) => [d.date, d.windows[0]!.start, d.windows[0]!.end, d.totalFreeMinutes]), [
    ['2026-03-28', '2026-03-28T08:00:00Z', '2026-03-28T22:30:00Z', 870],
    ['2026-03-29', '2026-03-29T07:00:00Z', '2026-03-29T21:30:00Z', 870],
    ['2026-03-30', '2026-03-30T07:00:00Z', '2026-03-30T21:30:00Z', 870],
  ]);
  // Waking hours that straddle the transition show the 23 h / 25 h days.
  const rules = { ...ENGINE_DEFAULT_RULES, wakeStart: '00:30', wakeEnd: '03:00' };
  assert.equal(calculateAvailability(input([], '2026-03-29', '2026-03-30', { rules }))[0]!.totalFreeMinutes, 90);
  assert.equal(calculateAvailability(input([], '2026-10-25', '2026-10-26', { rules }))[0]!.totalFreeMinutes, 210);
  // A wake time inside the gap moves forward (01:30 -> 02:30 BST).
  const gap = calculateAvailability(input([], '2026-03-29', '2026-03-30', { rules: { ...ENGINE_DEFAULT_RULES, wakeStart: '01:30' } }))[0]!;
  assert.equal(gap.windows[0]!.start, '2026-03-29T01:30:00Z');
});

test('DST night shift fixtures: rest after a 9 h and an 11 h night', () => {
  const spring = calculateAvailability(input([EVENTS.samNightSpringForward], '2026-03-28', '2026-03-30'));
  assert.deepEqual(spring.map(windowsText), [['08:00-20:30'], ['13:30-22:30']]);
  assert.deepEqual(spring.map((d) => d.totalFreeMinutes), [750, 540]);
  const fall = calculateAvailability(input([EVENTS.samNightFallBack], '2026-10-24', '2026-10-26'));
  assert.deepEqual(fall.map(windowsText), [['08:00-20:30'], ['13:30-22:30']]);
  assert.deepEqual(fall.map((d) => d.totalFreeMinutes), [750, 540]);
});

// --- Other behaviour ---

test('travel exemption applies to shifts too; an invalid pattern exempts nothing', () => {
  const homeShift = timed('2026-12-01T09:00:00Z', '2026-12-01T17:00:00Z', { calendarId: IDS.samWork, kind: 'shift', location: 'Working from HOME' });
  assert.deepEqual(windowsText(calculateAvailability(input([homeShift], '2026-12-01', '2026-12-02'))[0]!), ['08:00-09:00', '17:00-22:30']);
  const broken = { ...ENGINE_DEFAULT_RULES, travelExemptPattern: '(' };
  assert.deepEqual(windowsText(calculateAvailability(input([homeShift], '2026-12-01', '2026-12-02', { rules: broken }))[0]!), ['17:30-22:30']);
  // Meetings on a work calendar block time but get no travel.
  const meeting = timed('2026-12-01T12:00:00Z', '2026-12-01T13:00:00Z', { calendarId: IDS.jamieWork, kind: 'meeting', location: 'Canal Street office' });
  assert.deepEqual(windowsText(calculateAvailability(input([meeting], '2026-12-01', '2026-12-02'))[0]!), ['08:00-12:00', '13:00-22:30']);
});

test('overlapping and nested blocks, unknown calendars and waking hours past midnight', () => {
  const a = timed('2026-12-01T10:00:00Z', '2026-12-01T14:00:00Z');
  const b = timed('2026-12-01T11:00:00Z', '2026-12-01T12:00:00Z');
  const c = timed('2026-12-01T13:30:00Z', '2026-12-01T16:00:00Z');
  const stranger = timed('2026-12-01T18:00:00Z', '2026-12-01T20:00:00Z', { calendarId: IDS.outsiderWork });
  const [d] = calculateAvailability(input([a, b, c, stranger], '2026-12-01', '2026-12-02'));
  assert.deepEqual(windowsText(d!), ['08:00-10:00', '16:00-22:30']);
  assert.equal(d!.windows[1]!.startReason.code === 'event-ends' && d!.windows[1]!.startReason.eventId, c.id);
  const late = { ...ENGINE_DEFAULT_RULES, wakeStart: '10:00', wakeEnd: '01:00' };
  const [n] = calculateAvailability(input([], '2026-12-01', '2026-12-02', { rules: late }));
  assert.deepEqual([n!.windows[0]!.start, n!.windows[0]!.end, n!.totalFreeMinutes], ['2026-12-01T10:00:00Z', '2026-12-02T01:00:00Z', 900]);
});

test('other zones: New York household', () => {
  const dinner = timed('2026-12-01T23:00:00Z', '2026-12-02T01:00:00Z', { zone: 'America/New_York' });
  const [d] = calculateAvailability(input([dinner], '2026-12-01', '2026-12-02', { zone: 'America/New_York' }));
  assert.deepEqual(d!.windows.map((w) => `${local(w.start, 'America/New_York').slice(11)}-${local(w.end, 'America/New_York').slice(11)}`), ['08:00-18:00', '20:00-22:30']);
});

test('inputs are not mutated; malformed input throws; empty range is empty', () => {
  const inp = input(ALL_EVENTS, '2026-12-01', '2026-12-08', { coverage: COVERAGE });
  const copy = structuredClone(inp);
  calculateAvailability(inp);
  assert.deepEqual(inp, copy);
  assert.deepEqual(calculateAvailability({ ...inp, range: { startDate: '2026-12-08', endDate: '2026-12-08' } }), []);
  assert.throws(() => calculateAvailability({ ...inp, zone: 'Nowhere/Town' }), RangeError);
  assert.throws(() => calculateAvailability({ ...inp, range: { startDate: '2026-12-01', endDate: '2026-13-01' } }), RangeError);
  assert.throws(() => calculateAvailability({ ...inp, rules: { ...ENGINE_DEFAULT_RULES, wakeStart: '8am' } }), RangeError);
  assert.throws(() => calculateAvailability({ ...inp, rules: { ...ENGINE_DEFAULT_RULES, travelMinutes: -1 } }), RangeError);
  assert.throws(() => calculateAvailability({ ...inp, range: { startDate: '2000-01-01', endDate: '2030-01-01' } }), RangeError);
});
