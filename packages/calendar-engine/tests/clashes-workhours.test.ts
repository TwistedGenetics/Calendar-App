import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Occurrence } from '@synclife/contracts';
import { ALL_EVENTS, EVENTS, IDS } from '@synclife/contracts/fixtures';
import { calculateWorkHours, detectClashes, expandEvents } from '@synclife/calendar-engine';
import { timed } from './helpers';

const DEC = { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' };
const occ = (...events: Parameters<typeof expandEvents>[0]) => expandEvents(events, { start: '2000-01-01T00:00:00Z', end: '2100-01-01T00:00:00Z' });

test('fixture clash: Sam early shift and Jamie office overlap 6 h on Tue 1 Dec', () => {
  const day = expandEvents(ALL_EVENTS, { start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' });
  const clashes = detectClashes(day);
  assert.equal(clashes.length, 1);
  assert.equal(clashes[0]!.a.eventId, EVENTS.samEarly.id);
  assert.equal(clashes[0]!.b.eventId, EVENTS.jamieOffice.id);
  assert.equal(clashes[0]!.overlapMinutes, 360);
});

test('touching events do not clash; containment, same-calendar and three-way overlaps do', () => {
  const a = timed('2026-12-01T09:00:00Z', '2026-12-01T10:00:00Z');
  const b = timed('2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z');
  assert.deepEqual(detectClashes(occ(a, b)), []);
  const long = timed('2026-12-01T08:00:00Z', '2026-12-01T17:00:00Z');
  const clashes = detectClashes(occ(a, b, long));
  assert.deepEqual(
    clashes.map((c) => [c.a.eventId, c.b.eventId, c.overlapMinutes]),
    [
      [long.id, a.id, 60],
      [long.id, b.id, 60],
    ],
  );
  const c = timed('2026-12-01T09:30:00Z', '2026-12-01T10:30:00Z');
  assert.equal(detectClashes(occ(a, b, c)).length, 2);
  assert.equal(detectClashes(occ(a, b, c, long)).length, 5);
});

test('all-day occurrences clash unless ignoreAllDay; duplicates and zero-length are ignored', () => {
  const lunch = timed('2026-12-12T12:00:00Z', '2026-12-12T13:00:00Z');
  const list = occ(EVENTS.lakeDistrict, lunch);
  assert.equal(detectClashes(list).length, 1);
  assert.equal(detectClashes(list)[0]!.overlapMinutes, 60);
  assert.deepEqual(detectClashes(list, { ignoreAllDay: true }), []);
  assert.deepEqual(detectClashes([...occ(lunch), ...occ(lunch)]), []);
  const point = timed('2026-12-12T12:30:00Z', '2026-12-12T12:30:00Z');
  assert.deepEqual(detectClashes(occ(point, lunch)), []);
});

test('clash overlap across the fall-back night uses elapsed minutes', () => {
  // 00:30-02:30 local on 25 Oct 2026 is 3 h elapsed; a 01:00Z-01:45Z call sits inside it.
  const night = timed('2026-10-24T23:30:00Z', '2026-10-25T02:30:00Z');
  const call = timed('2026-10-25T01:00:00Z', '2026-10-25T01:45:00Z');
  assert.equal(detectClashes(occ(night, call))[0]!.overlapMinutes, 45);
});

test('work hours for the overnight and DST shift fixtures (10.5 h, 9 h, 11 h)', () => {
  const cases: [typeof EVENTS.samNight, number][] = [
    [EVENTS.samNight, 630],
    [EVENTS.samNightSpringForward, 540],
    [EVENTS.samNightFallBack, 660],
  ];
  for (const [e, minutes] of cases) {
    const w = calculateWorkHours(occ(e), IDS.samWork, { start: '2026-01-01T00:00:00Z', end: '2027-01-01T00:00:00Z' });
    assert.deepEqual(w, { calendarId: IDS.samWork, count: 1, totalMinutes: minutes, breakMinutes: 45, workedMinutes: minutes - 45 });
  }
});

test('work hours for December from the shared fixtures', () => {
  const dec = expandEvents(ALL_EVENTS, DEC);
  assert.deepEqual(calculateWorkHours(dec, IDS.samWork, DEC), { calendarId: IDS.samWork, count: 2, totalMinutes: 480 + 630, breakMinutes: 75, workedMinutes: 1035 });
  assert.deepEqual(calculateWorkHours(dec, IDS.jamieWork, DEC), { calendarId: IDS.jamieWork, count: 1, totalMinutes: 510, breakMinutes: 30, workedMinutes: 480 });
  assert.deepEqual(calculateWorkHours(dec, IDS.family, DEC), { calendarId: IDS.family, count: 0, totalMinutes: 0, breakMinutes: 0, workedMinutes: 0 });
});

test('overnight shift is counted whole in the window where it starts', () => {
  const list = occ(EVENTS.samNight);
  const mon = calculateWorkHours(list, IDS.samWork, { start: '2026-12-07T00:00:00Z', end: '2026-12-08T00:00:00Z' });
  const tue = calculateWorkHours(list, IDS.samWork, { start: '2026-12-08T00:00:00Z', end: '2026-12-09T00:00:00Z' });
  assert.deepEqual([mon.count, mon.totalMinutes, tue.count, tue.totalMinutes], [1, 630, 0, 0]);
});

test('meetings, all-day leave and duplicates are not counted; breaks are capped', () => {
  const standups = occ(EVENTS.dailyStandup);
  const w = calculateWorkHours(standups, IDS.jamieWork, { start: '2026-03-01T00:00:00Z', end: '2026-04-01T00:00:00Z' });
  assert.equal(w.count, 0, 'stand-up meetings sit inside work blocks and are not counted');
  const leave: Occurrence = { ...occ(EVENTS.lakeDistrict)[0]!, calendarId: IDS.jamieWork, kind: 'work' };
  assert.equal(calculateWorkHours([leave], IDS.jamieWork, DEC).count, 0);
  const office = occ(EVENTS.jamieOffice);
  assert.equal(calculateWorkHours([...office, ...office], IDS.jamieWork, DEC).count, 1);
  const silly: Occurrence = { ...office[0]!, breakMinutes: 9999 };
  assert.deepEqual(calculateWorkHours([silly], IDS.jamieWork, DEC), { calendarId: IDS.jamieWork, count: 1, totalMinutes: 510, breakMinutes: 510, workedMinutes: 0 });
  assert.throws(() => calculateWorkHours(office, IDS.jamieWork, { start: 'x', end: DEC.end }), RangeError);
});
