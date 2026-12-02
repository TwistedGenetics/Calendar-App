// Sprint 4, ISS-060 (Review 02): "All-day leave should only override shifts when
// explicitly confirmed; unknown coverage must remain unknown." Contract v0.3 item 12:
// `leaveCoversWork: true` on an all-day `leave` on a work calendar. Synthetic data.
// Europe/London is GMT in December, so December instants read as local times.
//
// Rule (approved by the lead, flagged for ChatGPT): a confirmed leave replaces the
// `shift`/`work` occurrences on the same calendar RECORDED ON its dates, i.e. whose
// local start date is a leave date confirmed by the owner's coverage. They are
// removed whole, with their travel and rest. A night shift belongs to its start
// date, so Tuesday leave does not free Monday night or Monday night's rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_DEFAULT_RULES, type AllDayEvent, type AvailabilityInput, type CalendarEvent, type DayAvailability, type TimedEvent } from '@synclife/contracts';
import { CALENDARS, EVENTS, IDS } from '@synclife/contracts/fixtures';
import { calculateAvailability, expandEvents, explainAbsences, findNextTogetherWindow, validateEvent } from '@synclife/calendar-engine';
import { allDay, local, timed } from './helpers';

const DAY = 86_400_000;
const ALWAYS = [
  { userId: IDS.jamie, knownUntil: null },
  { userId: IDS.sam, knownUntil: null },
];
const SAM_UNTIL_13 = [
  { userId: IDS.jamie, knownUntil: null },
  { userId: IDS.sam, knownUntil: '2026-12-13' },
];
const BASE = ['08:00-22:30'];

function input(events: CalendarEvent[], startDate: string, endDate: string, extra: Partial<AvailabilityInput> = {}): AvailabilityInput {
  const window = {
    start: new Date(Date.parse(`${startDate}T00:00:00Z`) - 2 * DAY).toISOString(),
    end: new Date(Date.parse(`${endDate}T00:00:00Z`) + 2 * DAY).toISOString(),
  };
  return { range: { startDate, endDate }, zone: 'Europe/London', occurrences: expandEvents(events, window), calendars: CALENDARS, coverage: ALWAYS, rules: ENGINE_DEFAULT_RULES, ...extra };
}
const avail = (events: CalendarEvent[], startDate: string, endDate: string, extra: Partial<AvailabilityInput> = {}) => calculateAvailability(input(events, startDate, endDate, extra));
const win = (d: DayAvailability) => d.windows.map((w) => `${local(w.start).slice(11)}-${local(w.end).slice(11)}`);
const wins = (days: DayAvailability[]) => days.map((d) => (d.status === 'unknown' ? 'unknown' : win(d)));

const office = (start: string, end: string, extra: Partial<TimedEvent> = {}) =>
  timed(start, end, { calendarId: IDS.jamieWork, kind: 'work', title: 'Office', location: 'Canal Street office', ...extra });
const samShift = (start: string, end: string, extra: Partial<TimedEvent> = {}) =>
  timed(start, end, { calendarId: IDS.samWork, kind: 'shift', title: 'Shift', location: 'Ward 7', ...extra });
/** All-day leave; `covers` sets leaveCoversWork (undefined = field absent). */
const dayLeave = (calendarId: string, startDate: string, endDate: string, covers?: boolean, extra: Partial<AllDayEvent> = {}) =>
  allDay(startDate, endDate, { calendarId, kind: 'leave', title: 'Annual leave', shiftCode: 'AL', ...(covers === undefined ? {} : { leaveCoversWork: covers }), ...extra });

test('ISS-060 confirmed: all-day leave with leaveCoversWork frees the owner\'s work recorded on that date, buffers included', () => {
  const work = office('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const d = avail([work, dayLeave(IDS.jamieWork, '2026-12-02', '2026-12-03', true)], '2026-12-02', '2026-12-03')[0]!;
  assert.deepEqual(win(d), BASE);
  assert.deepEqual(d.busy, []);
  assert.equal(d.totalFreeMinutes, 870);
});

test('ISS-060 unconfirmed: leaveCoversWork absent or false leaves work busy (unchanged)', () => {
  const work = office('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const alone = avail([work], '2026-12-02', '2026-12-03');
  assert.deepEqual(win(alone[0]!), ['17:30-22:30']);
  for (const covers of [undefined, false]) {
    assert.deepEqual(avail([work, dayLeave(IDS.jamieWork, '2026-12-02', '2026-12-03', covers)], '2026-12-02', '2026-12-03'), alone, String(covers));
  }
});

test('ISS-060 only work recorded on the leave dates: neighbouring days keep their work', () => {
  const mon = office('2026-12-07T08:00:00Z', '2026-12-07T17:00:00Z');
  const tue = office('2026-12-08T08:00:00Z', '2026-12-08T17:00:00Z');
  const wed = office('2026-12-09T08:00:00Z', '2026-12-09T17:00:00Z');
  const days = avail([mon, tue, wed, dayLeave(IDS.jamieWork, '2026-12-08', '2026-12-09', true)], '2026-12-07', '2026-12-10');
  assert.deepEqual(wins(days), [['17:30-22:30'], BASE, ['17:30-22:30']]);
});

test('ISS-060 a night shift belongs to its start date: Tuesday leave keeps Monday night and its rest; Monday leave frees both', () => {
  const N = EVENTS.samNight; // Mon 7 21:00 -> Tue 8 07:30, Ward 7
  const tueShift = samShift('2026-12-08T15:00:00Z', '2026-12-08T19:00:00Z');
  const without = avail([N, tueShift], '2026-12-07', '2026-12-09');
  assert.deepEqual(wins(without), [['08:00-20:30'], ['19:30-22:30']]); // 14:00-14:30 is too short
  // Tuesday leave: Tuesday's shift goes, Monday night and its rest (until 14:00 Tuesday) stay.
  const tue = avail([N, tueShift, dayLeave(IDS.samWork, '2026-12-08', '2026-12-09', true)], '2026-12-07', '2026-12-09');
  assert.deepEqual(wins(tue), [['08:00-20:30'], ['14:00-22:30']]);
  assert.deepEqual(tue[1]!.windows[0]!.startReason, { code: 'event-ends', eventId: N.id, calendarId: IDS.samWork, userId: IDS.sam, travelMinutes: 30, restMinutes: 360 });
  // Monday leave: Monday night is Monday's work, removed whole with its travel and rest.
  const mon = avail([N, dayLeave(IDS.samWork, '2026-12-07', '2026-12-08', true)], '2026-12-07', '2026-12-09');
  assert.deepEqual(wins(mon), [BASE, BASE]);
  assert.deepEqual(mon.map((d) => d.busy), [[], []]);
});

test('ISS-060 multi-day leave frees a week of a recurring shift series, and only those dates', () => {
  const series = samShift('2026-12-07T07:00:00Z', '2026-12-07T15:00:00Z', { recurrence: { freq: 'daily', interval: 1, count: 6 } }); // Mon 7 .. Sat 12
  const week = dayLeave(IDS.samWork, '2026-12-07', '2026-12-12', true); // Mon 7 .. Fri 11
  const days = avail([series, week], '2026-12-07', '2026-12-13');
  assert.deepEqual(wins(days), [BASE, BASE, BASE, BASE, BASE, ['15:30-22:30']]);
  const [effect] = explainAbsences(input([series, week], '2026-12-07', '2026-12-13'));
  assert.deepEqual([effect!.allDay, effect!.status, effect!.freed.length, effect!.freedMinutes], [true, 'applied', 5, 5 * 480]);
});

test('ISS-060 leave spanning knownUntil: confirmed dates are freed, later dates stay unknown with their work busy', () => {
  // Sam's rota is confirmed until Sun 13. Leave Sat 12 .. Tue 15 (endDate 16).
  const sat = samShift('2026-12-12T07:00:00Z', '2026-12-12T15:00:00Z');
  const sunNight = samShift('2026-12-13T21:00:00Z', '2026-12-14T07:30:00Z');
  const mon = samShift('2026-12-14T09:00:00Z', '2026-12-14T17:00:00Z');
  const leave = dayLeave(IDS.samWork, '2026-12-12', '2026-12-16', true);
  const inp = input([sat, sunNight, mon, leave], '2026-12-12', '2026-12-16', { coverage: SAM_UNTIL_13 });
  const days = calculateAvailability(inp);
  assert.deepEqual(wins(days), [BASE, BASE, 'unknown', 'unknown']);
  // Mon 14 is unknown: never free. Its own shift is not freed (14 Dec is not confirmed);
  // Sunday night (recorded on the confirmed 13th) is.
  assert.deepEqual(days[2]!.unknownFor, [IDS.sam]);
  assert.deepEqual(days[2]!.busy.map((b) => [b.eventId, b.start, b.end]), [[mon.id, '2026-12-14T08:30:00Z', '2026-12-14T17:30:00Z']]);
  const [effect] = explainAbsences(inp);
  assert.deepEqual(effect, {
    eventId: leave.id,
    calendarId: IDS.samWork,
    userId: IDS.sam,
    kind: 'leave',
    allDay: true,
    start: '2026-12-12T00:00:00Z',
    end: '2026-12-16T00:00:00Z',
    status: 'partly-applied',
    trusted: { start: '2026-12-12T00:00:00Z', end: '2026-12-14T00:00:00Z' },
    freed: [
      { workEventId: sat.id, start: '2026-12-12T07:00:00Z', end: '2026-12-12T15:00:00Z', minutes: 480 },
      { workEventId: sunNight.id, start: '2026-12-13T21:00:00Z', end: '2026-12-14T07:30:00Z', minutes: 630 },
    ],
    freedMinutes: 1110,
  });
  // Find Next never treats the unknown days as free.
  const r = findNextTogetherWindow(inp, '2026-12-13T23:00:00Z');
  assert.equal(r.status, 'unknown');
});

test('ISS-060 unknown coverage stays unknown: an owner with no coverage entry is never freed', () => {
  const shift = samShift('2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z');
  const leave = dayLeave(IDS.samWork, '2026-12-02', '2026-12-03', true);
  const inp = input([shift, leave], '2026-12-02', '2026-12-03', { coverage: [{ userId: IDS.jamie, knownUntil: null }] });
  const [d] = calculateAvailability(inp);
  assert.deepEqual([d!.status, d!.unknownFor, d!.windows], ['unknown', [IDS.sam], []]);
  assert.deepEqual(d!.busy.map((b) => b.eventId), [shift.id]);
  assert.deepEqual(explainAbsences(inp).map((e) => [e.status, e.trusted, e.freedMinutes]), [['not-applied', null, 0]]);
});

test("ISS-060 never frees: the family calendar, the partner's calendar, another work calendar of the owner", () => {
  const jamie = office('2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z');
  const alone = avail([jamie], '2026-12-02', '2026-12-03');
  for (const calendarId of [IDS.family, IDS.samWork]) {
    assert.deepEqual(avail([jamie, dayLeave(calendarId, '2026-12-02', '2026-12-03', true)], '2026-12-02', '2026-12-03'), alone, calendarId);
  }
  const secondJob = { ...CALENDARS[0]!, id: '00000000-0000-4000-8000-00000000b001', name: 'Jamie Second Job' };
  const bar = timed('2026-12-02T18:00:00Z', '2026-12-02T21:00:00Z', { calendarId: secondJob.id, kind: 'shift', location: 'Bar' });
  const days = avail([jamie, bar, dayLeave(IDS.jamieWork, '2026-12-02', '2026-12-03', true)], '2026-12-02', '2026-12-03', { calendars: [...CALENDARS, secondJob] });
  assert.deepEqual(win(days[0]!), ['08:00-17:30', '21:30-22:30'], 'only the Bar shift on the second job stays');
});

test('ISS-060 never frees: kinds other than leave (rest, holiday, other coded AL) even with the flag', () => {
  const work = office('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const alone = avail([work], '2026-12-02', '2026-12-03');
  for (const kind of ['rest', 'holiday', 'other', 'appointment'] as const) {
    const marker = dayLeave(IDS.jamieWork, '2026-12-02', '2026-12-03', true, { kind });
    assert.deepEqual(avail([work, marker], '2026-12-02', '2026-12-03'), alone, kind);
    assert.deepEqual(explainAbsences(input([work, marker], '2026-12-02', '2026-12-03')), [], kind);
  }
});

test('ISS-060 the flag changes nothing on timed leave (the sprint 3 timed rule applies either way)', () => {
  const work = office('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const plain = timed('2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z', { calendarId: IDS.jamieWork, kind: 'leave' });
  const flagged = { ...plain, leaveCoversWork: true };
  const a = avail([work, plain], '2026-12-02', '2026-12-03');
  assert.deepEqual(win(a[0]!), ['13:30-22:30']);
  assert.deepEqual(avail([work, flagged], '2026-12-02', '2026-12-03'), a);
});

test('ISS-060 DST spring forward (29 Mar 2026, 23 h): dates are local; the night of the 28th belongs to the 28th', () => {
  const N = EVENTS.samNightSpringForward; // Sat 28 21:00 GMT -> Sun 29 07:00 BST
  const sunShift = samShift('2026-03-29T07:00:00Z', '2026-03-29T16:00:00Z'); // 08:00-17:00 BST
  const without = avail([N, sunShift], '2026-03-28', '2026-03-30');
  assert.deepEqual(without.map((d) => d.totalFreeMinutes), [750, 300]);
  const sun = avail([N, sunShift, dayLeave(IDS.samWork, '2026-03-29', '2026-03-30', true)], '2026-03-28', '2026-03-30');
  assert.deepEqual(wins(sun), [['08:00-20:30'], ['13:30-22:30']]); // the night's rest stays
  assert.deepEqual(sun.map((d) => d.totalFreeMinutes), [750, 540]);
  const both = avail([N, sunShift, dayLeave(IDS.samWork, '2026-03-28', '2026-03-30', true)], '2026-03-28', '2026-03-30');
  assert.deepEqual(both.map((d) => d.totalFreeMinutes), [870, 870]);
});

test('ISS-060 DST fall back (25 Oct 2026, 25 h): leave on the 25th frees its day shift, not the night of the 24th', () => {
  const N = EVENTS.samNightFallBack; // Sat 24 21:00 BST -> Sun 25 07:00 GMT
  const sunShift = samShift('2026-10-25T08:00:00Z', '2026-10-25T17:00:00Z');
  const leave = dayLeave(IDS.samWork, '2026-10-25', '2026-10-26', true);
  assert.deepEqual(avail([N, sunShift], '2026-10-25', '2026-10-26').map((d) => d.totalFreeMinutes), [300]);
  const d = avail([N, sunShift, leave], '2026-10-25', '2026-10-26')[0]!;
  assert.deepEqual(win(d), ['13:30-22:30']);
  assert.equal(d.totalFreeMinutes, 540);
  const [effect] = explainAbsences(input([N, sunShift, leave], '2026-10-25', '2026-10-26'));
  assert.deepEqual([effect!.status, effect!.trusted, effect!.freedMinutes], ['applied', { start: '2026-10-24T23:00:00Z', end: '2026-10-26T00:00:00Z' }, 540]);
});

test('ISS-060 expandEvents copies leaveCoversWork only when true; validateEvent accepts booleans only', () => {
  const win2 = { start: '2026-12-01T00:00:00Z', end: '2026-12-05T00:00:00Z' };
  const flagged = dayLeave(IDS.jamieWork, '2026-12-02', '2026-12-03', true);
  const off = dayLeave(IDS.jamieWork, '2026-12-03', '2026-12-04', false);
  const none = dayLeave(IDS.jamieWork, '2026-12-04', '2026-12-05');
  const occ = expandEvents([flagged, off, none], win2);
  assert.deepEqual(occ.map((o) => [o.eventId, 'leaveCoversWork' in o, o.leaveCoversWork]), [
    [flagged.id, true, true],
    [off.id, false, undefined],
    [none.id, false, undefined],
  ]);
  const ctx = { calendars: CALENDARS, actingUserId: IDS.jamie };
  for (const e of [flagged, off, none]) assert.ok(validateEvent(e, ctx).ok, e.title);
  // Meaningless elsewhere, but not an error (changing the kind never invalidates an event).
  assert.ok(validateEvent({ ...office('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z'), leaveCoversWork: true }, ctx).ok);
  const bad = validateEvent({ ...flagged, leaveCoversWork: 'yes' as unknown as boolean }, ctx);
  assert.deepEqual(bad.issues.map((i) => [i.path, i.code]), [['leaveCoversWork', 'invalid_value']]);
});
