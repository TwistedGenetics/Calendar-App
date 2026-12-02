// Sprint 3, ISS-043 (ChatGPT review 01): timed absences count as free only with
// confirmed coverage and explicit absence semantics. Overlaps, buffers and
// unknown coverage. All data is synthetic. Europe/London is GMT (UTC) in
// December, so the December instants below read as local times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_DEFAULT_RULES, type AvailabilityInput, type Calendar, type CalendarEvent, type DayAvailability, type TimedEvent } from '@synclife/contracts';
import { CALENDARS, EVENTS, IDS } from '@synclife/contracts/fixtures';
import { calculateAvailability, expandEvents, explainAbsences, findNextTogetherWindow } from '@synclife/calendar-engine';
import { allDay, engineId, local, timed } from './helpers';

const DAY = 86_400_000;
const ALWAYS = [
  { userId: IDS.jamie, knownUntil: null },
  { userId: IDS.sam, knownUntil: null },
];
/** Sam's rota is confirmed up to and including Sun 13 Dec. */
const SAM_UNTIL_13 = [
  { userId: IDS.jamie, knownUntil: null },
  { userId: IDS.sam, knownUntil: '2026-12-13' },
];

function input(events: CalendarEvent[], startDate: string, endDate: string, extra: Partial<AvailabilityInput> = {}): AvailabilityInput {
  const window = {
    start: new Date(Date.parse(`${startDate}T00:00:00Z`) - 2 * DAY).toISOString(),
    end: new Date(Date.parse(`${endDate}T00:00:00Z`) + 2 * DAY).toISOString(),
  };
  return { range: { startDate, endDate }, zone: 'Europe/London', occurrences: expandEvents(events, window), calendars: CALENDARS, coverage: ALWAYS, rules: ENGINE_DEFAULT_RULES, ...extra };
}
const avail = (events: CalendarEvent[], startDate: string, endDate: string, extra: Partial<AvailabilityInput> = {}) => calculateAvailability(input(events, startDate, endDate, extra));
const one = (events: CalendarEvent[], date: string, extra: Partial<AvailabilityInput> = {}): DayAvailability => {
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
  return avail(events, date, next, extra)[0]!;
};
const win = (d: DayAvailability, zone = 'Europe/London') => d.windows.map((w) => `${local(w.start, zone).slice(11)}-${local(w.end, zone).slice(11)}`);
const busy = (d: DayAvailability) => d.busy.map((b) => `${b.eventId}@${b.start}/${b.end}`);

// Synthetic events (all on Wed 2 Dec unless stated). `kind: 'work'` at an office gets 30 min travel.
const jamieWork = (start: string, end: string, extra: Partial<TimedEvent> = {}) =>
  timed(start, end, { calendarId: IDS.jamieWork, kind: 'work', title: 'Office', location: 'Canal Street office', ...extra });
const samShift = (start: string, end: string, extra: Partial<TimedEvent> = {}) =>
  timed(start, end, { calendarId: IDS.samWork, kind: 'shift', title: 'Shift', location: 'Ward 7', ...extra });
const leave = (calendarId: string, start: string, end: string, extra: Partial<TimedEvent> = {}) =>
  timed(start, end, { calendarId, kind: 'leave', title: 'Annual leave', shiftCode: 'AL', ...extra });

const BASE = ['08:00-22:30'];

// ---------------------------------------------------------------------------
// 1. What a timed absence frees (confirmed coverage, explicit absence kind)
// ---------------------------------------------------------------------------

test('ISS-043 frees: AL 13:00-17:00 over work 08:00-17:00 leaves 08:00-13:00 at work, travel after 13:00 (not 17:00)', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const al = leave(IDS.jamieWork, '2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z');
  // Without the absence: busy 07:30-17:30. (Sprint 2 gave the same with the absence present.)
  assert.deepEqual(win(one([work], '2026-12-02')), ['17:30-22:30']);
  const d = one([work, al], '2026-12-02');
  assert.deepEqual(win(d), ['13:30-22:30']);
  assert.equal(d.totalFreeMinutes, 540);
  assert.deepEqual(busy(d), [`${work.id}@2026-12-02T07:30:00Z/2026-12-02T13:30:00Z`], 'the absence itself is not busy');
  // v0.3 (ISS-049): the boundary is the leave, not the office's stored 17:00 end.
  assert.deepEqual(d.windows[0]!.startReason, { code: 'event-ends', eventId: work.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 30, restMinutes: 0, eventTime: '2026-12-02T13:00:00Z', absenceEventId: al.id });
  // The same day modelled as work 08:00-13:00 plus AL 13:00-17:00 gives the same answer.
  const shortWork = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T13:00:00Z');
  assert.deepEqual(win(one([shortWork, al], '2026-12-02')), ['13:30-22:30']);
});

test('ISS-043 overlap at the start: AL 08:00-12:00 over work 08:00-17:00 -> free until travel before 12:00', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const al = leave(IDS.jamieWork, '2026-12-02T08:00:00Z', '2026-12-02T12:00:00Z');
  const d = one([work, al], '2026-12-02');
  assert.deepEqual(win(d), ['08:00-11:30', '17:30-22:30']);
  assert.deepEqual(d.windows[0]!.endReason, { code: 'event-starts', eventId: work.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 30, eventTime: '2026-12-02T12:00:00Z', absenceEventId: al.id });
  assert.deepEqual(busy(d), [`${work.id}@2026-12-02T11:30:00Z/2026-12-02T17:30:00Z`]);
});

test('ISS-043 overlap in the middle: work splits into two pieces, each with its own travel', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const al = leave(IDS.jamieWork, '2026-12-02T10:00:00Z', '2026-12-02T14:00:00Z');
  const d = one([work, al], '2026-12-02');
  assert.deepEqual(win(d), ['10:30-13:30', '17:30-22:30']);
  assert.deepEqual(busy(d), [`${work.id}@2026-12-02T07:30:00Z/2026-12-02T10:30:00Z`, `${work.id}@2026-12-02T13:30:00Z/2026-12-02T17:30:00Z`]);
  assert.equal(d.windows[0]!.startReason.code, 'event-ends');
  assert.equal(d.windows[0]!.endReason.code, 'event-starts');
  // One hour of leave in an on-site day frees nothing: travel home and back fills it.
  const hour = leave(IDS.jamieWork, '2026-12-02T11:00:00Z', '2026-12-02T12:00:00Z');
  assert.deepEqual(win(one([work, hour], '2026-12-02')), ['17:30-22:30']);
  // Remote work has no travel, so two hours of leave are two free hours.
  const remote = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z', { location: 'Home (remote)' });
  const two = leave(IDS.jamieWork, '2026-12-02T11:00:00Z', '2026-12-02T13:00:00Z');
  assert.deepEqual(win(one([remote, two], '2026-12-02')), ['11:00-13:00', '17:00-22:30']);
});

test('ISS-043 overlap at the end and the travel exemption: remote work 08:00-17:00 with AL 13:00-17:00 is free from 13:00', () => {
  const remote = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z', { location: 'Home (remote)' });
  const al = leave(IDS.jamieWork, '2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z');
  const d = one([remote, al], '2026-12-02');
  assert.deepEqual(win(d), ['13:00-22:30']);
  assert.deepEqual(d.windows[0]!.startReason, { code: 'event-ends', eventId: remote.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 0, restMinutes: 0, eventTime: '2026-12-02T13:00:00Z', absenceEventId: al.id });
});

test('ISS-043 absence longer than the shift removes the shift and all of its buffers', () => {
  const work = jamieWork('2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z');
  for (const [s, e] of [
    ['2026-12-02T07:00:00Z', '2026-12-02T19:00:00Z'],
    ['2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z'], // exactly the shift
    ['2026-12-02T00:00:00Z', '2026-12-03T00:00:00Z'], // a timed whole day
  ] as const) {
    const d = one([work, leave(IDS.jamieWork, s, e)], '2026-12-02');
    assert.deepEqual(win(d), BASE, `${s}..${e}`);
    assert.deepEqual(d.busy, [], `${s}..${e}`);
  }
});

test('ISS-043 two overlapping absences act as their union, in any order and with duplicates', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const a = leave(IDS.jamieWork, '2026-12-02T10:00:00Z', '2026-12-02T13:00:00Z');
  const b = timed('2026-12-02T12:00:00Z', '2026-12-02T15:00:00Z', { calendarId: IDS.jamieWork, kind: 'rest', shiftCode: 'TOIL' });
  const expected = ['10:30-14:30', '17:30-22:30'];
  assert.deepEqual(win(one([work, a, b], '2026-12-02')), expected);
  assert.deepEqual(win(one([b, a, work], '2026-12-02')), expected);
  // Touching absences join up too.
  const c = leave(IDS.jamieWork, '2026-12-02T13:00:00Z', '2026-12-02T15:00:00Z');
  assert.deepEqual(win(one([work, a, c], '2026-12-02')), expected);
  // The same occurrence passed twice counts once.
  const inp = input([work, a, b], '2026-12-02', '2026-12-03');
  const doubled = calculateAvailability({ ...inp, occurrences: [...inp.occurrences, ...inp.occurrences] });
  assert.deepEqual(doubled, calculateAvailability(inp));
});

test('ISS-043 absence with no overlapping work on a covered day frees nothing new: the day is free where nothing else blocks', () => {
  const al = leave(IDS.jamieWork, '2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z');
  const base = one([], '2026-12-02');
  assert.deepEqual(one([al], '2026-12-02'), base, 'not busy, nothing freed');
  const lunch = timed('2026-12-02T13:00:00Z', '2026-12-02T14:00:00Z', { kind: 'social' });
  assert.deepEqual(one([al, lunch], '2026-12-02'), one([lunch], '2026-12-02'));
  // Touching work is not overlapping work: it keeps its travel after 13:00.
  const morning = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T13:00:00Z');
  assert.deepEqual(one([morning, al], '2026-12-02'), one([morning], '2026-12-02'));
});

test('ISS-043 never frees other commitments: meetings on the same calendar, family plans and the partner\'s work stay busy', () => {
  const work = jamieWork('2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z');
  const al = leave(IDS.jamieWork, '2026-12-02T08:00:00Z', '2026-12-02T22:30:00Z');
  const meeting = timed('2026-12-02T12:00:00Z', '2026-12-02T13:00:00Z', { calendarId: IDS.jamieWork, kind: 'meeting' });
  const family = timed('2026-12-02T15:00:00Z', '2026-12-02T16:00:00Z', { kind: 'household' });
  const sam = samShift('2026-12-02T18:00:00Z', '2026-12-02T21:00:00Z');
  const d = one([work, al, meeting, family, sam], '2026-12-02');
  assert.deepEqual(win(d), ['08:00-12:00', '13:00-15:00', '16:00-17:30', '21:30-22:30']);
  assert.deepEqual(
    d.busy.map((b) => b.eventId),
    [meeting.id, family.id, sam.id],
  );
});

test('ISS-043 an absence only frees its owner\'s work on the same calendar (not the partner\'s, not another work calendar)', () => {
  const jamie = jamieWork('2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z');
  const samsLeave = leave(IDS.samWork, '2026-12-02T08:00:00Z', '2026-12-02T18:00:00Z');
  const d = one([jamie, samsLeave], '2026-12-02');
  assert.deepEqual(d, one([jamie], '2026-12-02'), "Sam's leave neither blocks nor frees Jamie's work");
  assert.deepEqual(win(d), ['17:30-22:30']);
  // A second work calendar of Jamie's (a second job) is not freed by leave from the first.
  const secondJob: Calendar = { ...CALENDARS[0]!, id: engineId(), name: 'Jamie Second Job' } as Calendar;
  const calendars = [...CALENDARS, secondJob];
  const evening = timed('2026-12-02T18:00:00Z', '2026-12-02T21:00:00Z', { calendarId: secondJob.id, kind: 'shift', location: 'Bar' });
  const al = leave(IDS.jamieWork, '2026-12-02T08:00:00Z', '2026-12-02T22:30:00Z');
  const two = one([jamie, evening, al], '2026-12-02', { calendars });
  assert.deepEqual(win(two), ['08:00-17:30', '21:30-22:30']);
  const ownLeave = leave(secondJob.id, '2026-12-02T18:00:00Z', '2026-12-02T21:00:00Z');
  assert.deepEqual(win(one([jamie, evening, ownLeave], '2026-12-02', { calendars })), ['17:30-22:30']);
});

// ---------------------------------------------------------------------------
// 2. Ambiguous cases stay conservative (busy)
// ---------------------------------------------------------------------------

test('ISS-043 ambiguous: kind other/holiday/appointment coded "AL" on a work calendar is an ordinary busy event', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  for (const kind of ['other', 'holiday', 'appointment'] as const) {
    const coded = timed('2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z', { calendarId: IDS.jamieWork, kind, title: 'Annual leave', shiftCode: 'AL' });
    assert.deepEqual(win(one([work, coded], '2026-12-02')), ['17:30-22:30'], kind);
    const alone = one([coded], '2026-12-02');
    assert.deepEqual(win(alone), ['08:00-13:00', '17:00-22:30'], kind);
    assert.deepEqual(alone.busy.map((b) => [b.eventId, b.userId]), [[coded.id, IDS.jamie]], kind);
  }
});

test('ISS-043 ambiguous: leave or rest on the family calendar blocks and frees nothing', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  for (const kind of ['leave', 'rest'] as const) {
    const fam = timed('2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z', { calendarId: IDS.family, kind, shiftCode: 'AL' });
    assert.deepEqual(win(one([work, fam], '2026-12-02')), ['17:30-22:30'], kind);
    assert.deepEqual(win(one([fam], '2026-12-02')), ['08:00-13:00', '17:00-22:30'], kind);
  }
});

// ---------------------------------------------------------------------------
// 3. Unknown coverage stays unknown
// ---------------------------------------------------------------------------

test('ISS-043 unknown coverage wins: a day unknown for the absent partner stays UNKNOWN whatever absences exist', () => {
  const timedLeave = leave(IDS.samWork, '2026-12-14T08:00:00Z', '2026-12-14T22:30:00Z');
  const timedRest = timed('2026-12-14T06:00:00Z', '2026-12-14T23:00:00Z', { calendarId: IDS.samWork, kind: 'rest', shiftCode: 'OFF' });
  const marker = allDay('2026-12-14', '2026-12-15', { calendarId: IDS.samWork, kind: 'leave', shiftCode: 'AL' });
  const shift = samShift('2026-12-14T09:00:00Z', '2026-12-14T17:00:00Z');
  for (const events of [[timedLeave], [timedRest], [marker], [timedLeave, timedRest, marker], [shift, timedLeave]]) {
    const d = one(events, '2026-12-14', { coverage: SAM_UNTIL_13 });
    assert.equal(d.status, 'unknown');
    assert.deepEqual(d.unknownFor, [IDS.sam]);
    assert.deepEqual(d.windows, []);
    assert.equal(d.totalFreeMinutes, 0);
  }
  // Outside confirmed coverage the absence is an ordinary (busy) event, as listed in `busy`.
  const d = one([timedLeave], '2026-12-14', { coverage: SAM_UNTIL_13 });
  assert.deepEqual(busy(d), [`${timedLeave.id}@2026-12-14T08:00:00Z/2026-12-14T22:30:00Z`]);
  // The day before is confirmed: the same leave a day earlier is not busy.
  const earlier = leave(IDS.samWork, '2026-12-13T08:00:00Z', '2026-12-13T22:30:00Z');
  assert.deepEqual(one([earlier], '2026-12-13', { coverage: SAM_UNTIL_13 }).busy, []);
});

test('ISS-043 unknown coverage wins: a partner with no coverage entry is never freed by an absence', () => {
  const shift = samShift('2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z');
  const al = leave(IDS.samWork, '2026-12-02T08:00:00Z', '2026-12-02T18:00:00Z');
  const jamieOnly = [{ userId: IDS.jamie, knownUntil: null }];
  const d = one([shift, al], '2026-12-02', { coverage: jamieOnly });
  assert.equal(d.status, 'unknown');
  assert.deepEqual(d.unknownFor, [IDS.sam]);
  assert.deepEqual(d.busy.map((b) => [b.eventId, b.start, b.end]), [
    [al.id, '2026-12-02T08:00:00Z', '2026-12-02T18:00:00Z'],
    [shift.id, '2026-12-02T08:30:00Z', '2026-12-02T17:30:00Z'],
  ]);
  // An unparsable knownUntil is never confirmed either.
  const garbled = one([shift, al], '2026-12-02', { coverage: [...jamieOnly, { userId: IDS.sam, knownUntil: 'next week' }] });
  assert.equal(garbled.status, 'unknown');
  assert.equal(garbled.busy.length, 2);
});

test("ISS-043 unknown coverage wins: Jamie's confirmed leave does not make a day free when Sam's rota is unknown", () => {
  const work = jamieWork('2026-12-14T09:00:00Z', '2026-12-14T17:00:00Z');
  const al = leave(IDS.jamieWork, '2026-12-14T08:00:00Z', '2026-12-14T22:30:00Z');
  const d = one([work, al], '2026-12-14', { coverage: SAM_UNTIL_13 });
  assert.equal(d.status, 'unknown');
  assert.deepEqual(d.unknownFor, [IDS.sam]);
  assert.deepEqual(d.windows, []);
  assert.deepEqual(d.busy, [], "Jamie's leave is trusted (Jamie is confirmed); it frees Jamie's work but not Sam's rota");
  const next = findNextTogetherWindow(input([work, al], '2026-12-14', '2026-12-21', { coverage: SAM_UNTIL_13 }), '2026-12-14T00:00:00Z');
  assert.equal(next.status, 'unknown');
});

test('ISS-043 an absence across the coverage cut-off is trusted only up to it; the rest stays busy', () => {
  // Sam's night shift Sun 13 21:00 -> Mon 14 07:30, with leave Sun 21:00 -> Mon 09:00; rota known until Sun 13.
  const night = samShift('2026-12-13T21:00:00Z', '2026-12-14T07:30:00Z', { shiftCode: 'N' });
  const al = leave(IDS.samWork, '2026-12-13T21:00:00Z', '2026-12-14T09:00:00Z');
  const without = avail([night], '2026-12-13', '2026-12-15', { coverage: SAM_UNTIL_13 });
  const withLeave = avail([night, al], '2026-12-13', '2026-12-15', { coverage: SAM_UNTIL_13 });
  assert.deepEqual(win(without[0]!), ['08:00-20:30']);
  // Sun 13: 21:00-24:00 is confirmed leave, so the shift now starts (for Sam) at 00:00 Mon, travel from 23:30.
  assert.deepEqual(win(withLeave[0]!), BASE);
  assert.deepEqual(busy(withLeave[0]!), []);
  // Mon 14 stays unknown; the untrusted leave and the night work after midnight are both busy.
  assert.equal(withLeave[1]!.status, 'unknown');
  assert.deepEqual(busy(withLeave[1]!), [`${night.id}@2026-12-13T23:30:00Z/2026-12-14T14:00:00Z`, `${al.id}@2026-12-14T00:00:00Z/2026-12-14T09:00:00Z`]);
  // With waking hours until 23:45 the untrusted night work still blocks Sunday from 23:30.
  const late = avail([night, al], '2026-12-13', '2026-12-14', { coverage: SAM_UNTIL_13, rules: { ...ENGINE_DEFAULT_RULES, wakeEnd: '23:45' } });
  assert.deepEqual(win(late[0]!), ['08:00-23:30']);
  const [effect] = explainAbsences(input([night, al], '2026-12-13', '2026-12-15', { coverage: SAM_UNTIL_13 }));
  assert.deepEqual(effect, {
    eventId: al.id,
    calendarId: IDS.samWork,
    userId: IDS.sam,
    kind: 'leave',
    allDay: false,
    start: '2026-12-13T21:00:00Z',
    end: '2026-12-14T09:00:00Z',
    status: 'partly-applied',
    trusted: { start: '2026-12-13T21:00:00Z', end: '2026-12-14T00:00:00Z' },
    freed: [{ workEventId: night.id, start: '2026-12-13T21:00:00Z', end: '2026-12-14T00:00:00Z', minutes: 180 }],
    freedMinutes: 180,
  });
});

test('ISS-043 waking hours that run past midnight into an unknown date make that day unknown (sprint 3 change)', () => {
  const late = { ...ENGINE_DEFAULT_RULES, wakeStart: '10:00', wakeEnd: '01:00' };
  const days = avail([], '2026-12-12', '2026-12-15', { coverage: SAM_UNTIL_13, rules: late });
  assert.deepEqual(
    days.map((d) => [d.date, d.status, d.unknownFor]),
    [
      ['2026-12-12', 'good', []],
      ['2026-12-13', 'unknown', [IDS.sam]], // its waking hours reach 01:00 on Mon 14, which is unknown
      ['2026-12-14', 'unknown', [IDS.sam]],
    ],
  );
  assert.deepEqual([days[0]!.windows[0]!.start, days[0]!.windows[0]!.end], ['2026-12-12T10:00:00Z', '2026-12-13T01:00:00Z']);
  // Waking hours ending exactly at midnight do not reach the unknown date.
  const midnight = avail([], '2026-12-13', '2026-12-14', { coverage: SAM_UNTIL_13, rules: { ...late, wakeEnd: '00:00' } });
  assert.equal(midnight[0]!.status, 'good');
  assert.equal(midnight[0]!.windows[0]!.end, '2026-12-14T00:00:00Z');
  const r = findNextTogetherWindow(input([], '2026-12-13', '2026-12-20', { coverage: SAM_UNTIL_13, rules: late }), '2026-12-13T12:00:00Z');
  assert.equal(r.status, 'unknown');
  if (r.status === 'unknown') assert.equal(r.unknownFrom, '2026-12-13');
});

// ---------------------------------------------------------------------------
// 4. Buffers are recomputed from the work that remains
// ---------------------------------------------------------------------------

test('ISS-043 rest: an absence covering a whole night shift removes that shift\'s post-night rest', () => {
  const without = avail([EVENTS.samNight], '2026-12-07', '2026-12-09');
  assert.deepEqual(without.map((d) => win(d)), [['08:00-20:30'], ['14:00-22:30']]);
  for (const [s, e] of [
    ['2026-12-07T21:00:00Z', '2026-12-08T07:30:00Z'],
    ['2026-12-07T20:00:00Z', '2026-12-08T09:00:00Z'],
  ] as const) {
    const days = avail([EVENTS.samNight, leave(IDS.samWork, s, e)], '2026-12-07', '2026-12-09');
    assert.deepEqual(days.map((d) => win(d)), [BASE, BASE], `${s}..${e}`);
    assert.deepEqual(days.map((d) => d.busy), [[], []]);
  }
});

test('ISS-043 rest follows the night work that remains (end, start and middle of a night shift on leave)', () => {
  const N = EVENTS.samNight; // Mon 7 21:00 -> Tue 8 07:30, Ward 7
  const reason = (rest: number, extra = {}) => ({ code: 'event-ends', eventId: N.id, calendarId: IDS.samWork, userId: IDS.sam, travelMinutes: 30, restMinutes: rest, ...extra });
  // Leave for the end of the night: work 21:00-03:00 still crosses midnight -> rest after 03:00.
  const endLeave = leave(IDS.samWork, '2026-12-08T03:00:00Z', '2026-12-08T07:30:00Z');
  const end = avail([N, endLeave], '2026-12-07', '2026-12-09');
  assert.deepEqual(end.map((d) => win(d)), [['08:00-20:30'], ['09:30-22:30']]);
  assert.deepEqual(end[1]!.windows[0]!.startReason, reason(360, { eventTime: '2026-12-08T03:00:00Z', absenceEventId: endLeave.id }));
  // Leave for the start of the night: work 01:00-07:30 ends on a later day than the shift began -> rest.
  const start = avail([N, leave(IDS.samWork, '2026-12-07T21:00:00Z', '2026-12-08T01:00:00Z')], '2026-12-07', '2026-12-09');
  assert.deepEqual(start.map((d) => win(d)), [BASE, ['14:00-22:30']]);
  assert.deepEqual(start[1]!.windows[0]!.startReason, reason(360));
  // Leave in the middle: 21:00-23:00 (same day, no rest) and 02:00-07:30 (rest).
  const mid = avail([N, leave(IDS.samWork, '2026-12-07T23:00:00Z', '2026-12-08T02:00:00Z')], '2026-12-07', '2026-12-09');
  assert.deepEqual(mid.map((d) => win(d)), [['08:00-20:30'], ['14:00-22:30']]);
  assert.deepEqual(busy(mid[0]!), [`${N.id}@2026-12-07T20:30:00Z/2026-12-07T23:30:00Z`]);
  assert.deepEqual(busy(mid[1]!), [`${N.id}@2026-12-08T01:30:00Z/2026-12-08T14:00:00Z`]);
});

test('ISS-043 an absence spanning midnight with no work frees nothing and blocks nothing on either day', () => {
  const al = leave(IDS.jamieWork, '2026-12-02T20:00:00Z', '2026-12-03T10:00:00Z');
  assert.deepEqual(avail([al], '2026-12-02', '2026-12-04'), avail([], '2026-12-02', '2026-12-04'));
});

// ---------------------------------------------------------------------------
// 5. All-day leave versus timed leave
// ---------------------------------------------------------------------------

test('ISS-043 all-day leave is a day marker: it never blocks and never frees; timed leave frees its overlap', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const marker = allDay('2026-12-02', '2026-12-03', { calendarId: IDS.jamieWork, kind: 'leave', shiftCode: 'AL' });
  assert.deepEqual(one([work, marker], '2026-12-02'), one([work], '2026-12-02'), 'work recorded on a leave day stays busy (conflicting data: conservative)');
  assert.deepEqual(one([marker], '2026-12-02'), one([], '2026-12-02'));
  const timedDay = leave(IDS.jamieWork, '2026-12-02T00:00:00Z', '2026-12-03T00:00:00Z');
  assert.deepEqual(win(one([work, timedDay], '2026-12-02')), BASE);
  assert.deepEqual(explainAbsences(input([work, marker], '2026-12-02', '2026-12-03')), [], 'all-day absences are not listed');
});

// ---------------------------------------------------------------------------
// 6. DST days in Europe/London
// ---------------------------------------------------------------------------

test('ISS-043 DST spring forward (29 Mar 2026): leave over the 9 h night shift', () => {
  const N = EVENTS.samNightSpringForward; // 21:00 GMT Sat 28 -> 07:00 BST Sun 29 (06:00Z)
  assert.deepEqual(avail([N], '2026-03-28', '2026-03-30').map((d) => d.totalFreeMinutes), [750, 540]);
  // Whole night on leave: no work, no rest.
  const whole = avail([N, leave(IDS.samWork, '2026-03-28T21:00:00Z', '2026-03-29T06:00:00Z')], '2026-03-28', '2026-03-30');
  assert.deepEqual(whole.map((d) => d.totalFreeMinutes), [870, 870]);
  // Leave 03:00-07:00 BST: work 21:00 GMT -> 03:00 BST remains, rest from 03:00 BST -> free from 09:30 BST.
  const end = avail([N, leave(IDS.samWork, '2026-03-29T02:00:00Z', '2026-03-29T06:00:00Z')], '2026-03-28', '2026-03-30');
  assert.deepEqual(win(end[1]!), ['09:30-22:30']);
  assert.equal(end[1]!.totalFreeMinutes, 780);
  // Leave across the gap, 00:30 GMT -> 03:00 BST: 90 elapsed minutes, nothing freed in waking hours.
  const gapLeave = leave(IDS.samWork, '2026-03-29T00:30:00Z', '2026-03-29T02:00:00Z');
  const gap = avail([N, gapLeave], '2026-03-28', '2026-03-30');
  assert.deepEqual(gap.map((d) => d.totalFreeMinutes), [750, 540]);
  assert.equal(explainAbsences(input([N, gapLeave], '2026-03-28', '2026-03-30'))[0]!.freedMinutes, 90);
  // A day shift on the 23-hour day: 08:00-17:00 BST with leave from 12:00 BST.
  const dayShift = samShift('2026-03-29T07:00:00Z', '2026-03-29T16:00:00Z');
  const pm = one([dayShift, leave(IDS.samWork, '2026-03-29T11:00:00Z', '2026-03-29T16:00:00Z')], '2026-03-29');
  assert.deepEqual(win(pm), ['12:30-22:30']);
  assert.equal(pm.totalFreeMinutes, 600);
});

test('ISS-043 DST fall back (25 Oct 2026): leave over the 11 h night shift and over the repeated hour', () => {
  const N = EVENTS.samNightFallBack; // 21:00 BST Sat 24 (20:00Z) -> 07:00 GMT Sun 25
  assert.deepEqual(avail([N], '2026-10-24', '2026-10-26').map((d) => d.totalFreeMinutes), [750, 540]);
  const whole = avail([N, leave(IDS.samWork, '2026-10-24T20:00:00Z', '2026-10-25T07:00:00Z')], '2026-10-24', '2026-10-26');
  assert.deepEqual(whole.map((d) => d.totalFreeMinutes), [870, 870]);
  // Leave for both 01:00-02:00 hours (01:00 BST -> 02:00 GMT = 2 elapsed hours).
  const repeated = leave(IDS.samWork, '2026-10-25T00:00:00Z', '2026-10-25T02:00:00Z');
  const r = avail([N, repeated], '2026-10-24', '2026-10-26');
  assert.deepEqual(r.map((d) => d.totalFreeMinutes), [750, 540]);
  assert.equal(explainAbsences(input([N, repeated], '2026-10-24', '2026-10-26'))[0]!.freedMinutes, 120);
  // Timed leave for the whole 25-hour local day over a GMT day shift.
  const shift = samShift('2026-10-25T08:00:00Z', '2026-10-25T17:00:00Z');
  const allOfIt = leave(IDS.samWork, '2026-10-24T23:00:00Z', '2026-10-26T00:00:00Z');
  const d = one([shift, allOfIt], '2026-10-25');
  assert.deepEqual(win(d), BASE);
  assert.equal(d.totalFreeMinutes, 870);
  assert.deepEqual(explainAbsences(input([shift, allOfIt], '2026-10-25', '2026-10-26')).map((e) => [e.status, e.freedMinutes]), [['applied', 540]]);
});

// ---------------------------------------------------------------------------
// 7. explainAbsences and Find Next
// ---------------------------------------------------------------------------

test('explainAbsences: statuses, freed time per work occurrence, input order; ambiguous events are not absences', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const a = leave(IDS.jamieWork, '2026-12-02T10:00:00Z', '2026-12-02T13:00:00Z');
  const b = timed('2026-12-02T12:00:00Z', '2026-12-02T18:00:00Z', { calendarId: IDS.jamieWork, kind: 'rest' });
  const unknownSam = leave(IDS.samWork, '2026-12-14T08:00:00Z', '2026-12-14T12:00:00Z');
  const coded = timed('2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z', { calendarId: IDS.jamieWork, kind: 'other', shiftCode: 'AL' });
  const fam = timed('2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z', { calendarId: IDS.family, kind: 'leave' });
  const inp = input([work, a, b, unknownSam, coded, fam], '2026-12-02', '2026-12-15', { coverage: SAM_UNTIL_13 });
  const effects = explainAbsences(inp);
  assert.deepEqual(
    effects.map((e) => [e.eventId, e.status, e.freed.map((f) => `${f.workEventId}@${local(f.start).slice(11)}-${local(f.end).slice(11)}`), e.freedMinutes]),
    [
      [a.id, 'applied', [`${work.id}@10:00-13:00`], 180],
      [b.id, 'applied', [`${work.id}@12:00-17:00`], 300], // overlaps `a`; each reports its own overlap
      [unknownSam.id, 'not-applied', [], 0],
    ],
  );
  assert.equal(effects[2]!.trusted, null);
  assert.deepEqual(explainAbsences({ ...inp, range: { startDate: '2026-12-02', endDate: '2026-12-02' } }), effects, 'the range is validated, not used');
  assert.throws(() => explainAbsences({ ...inp, zone: 'Nowhere/Town' }), RangeError);
  assert.throws(() => explainAbsences({ ...inp, rules: { ...ENGINE_DEFAULT_RULES, travelMinutes: -5 } }), RangeError);
});

test('Find Next uses the same absence semantics as calculateAvailability', () => {
  const work = jamieWork('2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z');
  const al = leave(IDS.jamieWork, '2026-12-02T13:00:00Z', '2026-12-02T17:00:00Z');
  const r = findNextTogetherWindow(input([work, al], '2026-12-02', '2026-12-09'), '2026-12-02T07:00:00Z');
  assert.equal(r.status, 'found');
  if (r.status === 'found') assert.deepEqual([r.window.start, r.window.end], ['2026-12-02T13:30:00Z', '2026-12-02T22:30:00Z']);
  // Untrusted: Sam's leave on an unknown day frees nothing and Find Next reports unknown.
  const shift = samShift('2026-12-14T08:00:00Z', '2026-12-14T17:00:00Z');
  const samLeave = leave(IDS.samWork, '2026-12-14T08:00:00Z', '2026-12-14T17:00:00Z');
  const u = findNextTogetherWindow(input([shift, samLeave], '2026-12-14', '2026-12-16', { coverage: SAM_UNTIL_13 }), '2026-12-14T00:00:00Z');
  assert.equal(u.status, 'unknown');
});
