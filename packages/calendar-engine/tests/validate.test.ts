import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, EventDraft, ValidationIssue } from '@synclife/contracts';
import { ALL_EVENTS, AUTHZ_MATRIX, CALENDARS, EVENTS, IDS, OUTSIDER_CALENDAR } from '@synclife/contracts/fixtures';
import { validateEvent } from '@synclife/calendar-engine';
import { allDay, timed } from './helpers';

const ctx = { calendars: CALENDARS };
const codes = (issues: ValidationIssue[]) => issues.map((i) => `${i.path}:${i.code}`).sort();
const check = (e: unknown, actingUserId?: string) =>
  codes(validateEvent(e as CalendarEvent, actingUserId === undefined ? ctx : { ...ctx, actingUserId }).issues);

test('every shared fixture event is valid for its author', () => {
  for (const e of ALL_EVENTS) {
    const r = validateEvent(e, { calendars: CALENDARS, actingUserId: e.createdBy });
    assert.deepEqual(r, { ok: true, issues: [] }, e.title);
  }
});

test('drafts (no server-managed fields) validate too', () => {
  const { householdId: _h, revision: _r, createdBy: _c, updatedBy: _u, createdAt: _ca, updatedAt: _ua, ...draft } = EVENTS.familyDinner;
  assert.deepEqual(validateEvent(draft as EventDraft, { calendars: CALENDARS, actingUserId: IDS.sam }), { ok: true, issues: [] });
});

test('authorisation matrix (write column) as presentation-level not_owner checks', () => {
  const calendarIds = { jamieWork: IDS.jamieWork, samWork: IDS.samWork, family: IDS.family } as const;
  const actors = { jamie: IDS.jamie, sam: IDS.sam, outsider: IDS.outsider } as const;
  for (const row of AUTHZ_MATRIX) {
    const e = { ...EVENTS.familyDinner, calendarId: calendarIds[row.calendar] };
    const r = validateEvent(e, { calendars: CALENDARS, actingUserId: actors[row.actor] });
    assert.equal(r.ok, row.write, `${row.actor} -> ${row.calendar}`);
    if (!row.write) assert.deepEqual(codes(r.issues), ['calendarId:not_owner']);
  }
  // Without an acting user only data checks run.
  assert.equal(validateEvent({ ...EVENTS.samEarly }, ctx).ok, true);
});

test('unknown and cross-household calendars', () => {
  assert.deepEqual(check({ ...EVENTS.familyDinner, calendarId: OUTSIDER_CALENDAR.id }, IDS.jamie), ['calendarId:unknown_calendar']);
  const cals = { calendars: [...CALENDARS, OUTSIDER_CALENDAR], actingUserId: IDS.outsider };
  assert.deepEqual(codes(validateEvent({ ...EVENTS.familyDinner, calendarId: OUTSIDER_CALENDAR.id }, cals).issues), ['calendarId:unknown_calendar']);
});

test('timing: end must follow start; zone, instants and dates must be valid', () => {
  assert.deepEqual(check({ ...EVENTS.familyDinner, end: EVENTS.familyDinner.start }), ['end:end_before_start']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, end: '2026-12-03T19:00:00Z' }), ['end:end_before_start']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, zone: 'Europe/Atlantis' }), ['zone:invalid_zone']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, start: '2026-12-03 19:30' }), ['start:invalid_time']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, end: '2026-02-30T10:00:00Z' }), ['end:invalid_time']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, start: '2026-12-03T19:30:00+01:00' }), ['start:invalid_time']);
  assert.deepEqual(check({ ...EVENTS.lakeDistrict, endDate: '2026-12-12' }), ['endDate:end_before_start']);
  assert.deepEqual(check({ ...EVENTS.lakeDistrict, startDate: '2026-02-29' }), ['startDate:invalid_date']);
  assert.deepEqual(check({ ...EVENTS.lakeDistrict, timing: 'sometimes' }), ['timing:invalid_value']);
  // Overnight events are fine.
  assert.deepEqual(check(EVENTS.samNight), []);
});

test('text limits, kind and break', () => {
  assert.deepEqual(check({ ...EVENTS.familyDinner, title: '   ' }), ['title:invalid_value']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, title: 'x'.repeat(200) }), []);
  assert.deepEqual(check({ ...EVENTS.familyDinner, title: 'x'.repeat(201) }), ['title:too_long']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, notes: 'n'.repeat(5001) }), ['notes:too_long']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, location: 'l'.repeat(301) }), ['location:too_long']);
  assert.deepEqual(check({ ...EVENTS.samEarly, shiftCode: 'TOOLONGCODE13' }), ['shiftCode:too_long']);
  assert.deepEqual(check({ ...EVENTS.familyDinner, kind: 'party' }), ['kind:invalid_value']);
  assert.deepEqual(check({ ...EVENTS.samEarly, breakMinutes: -5 }), ['breakMinutes:invalid_value']);
  assert.deepEqual(check({ ...EVENTS.samEarly, breakMinutes: 7.5 }), ['breakMinutes:invalid_value']);
  assert.deepEqual(check({ ...EVENTS.samEarly, breakMinutes: 8 * 60 }), ['breakMinutes:invalid_value']);
  assert.deepEqual(check({ ...EVENTS.samEarly, id: 'abc' }), ['id:invalid_value']);
});

test('recurrence sanity', () => {
  const base = EVENTS.binsSeries;
  const rec = (r: object) => ({ ...base, recurrence: { ...base.recurrence, ...r } });
  assert.deepEqual(check(rec({ interval: 0 })), ['recurrence.interval:invalid_recurrence']);
  assert.deepEqual(check(rec({ interval: 1.5 })), ['recurrence.interval:invalid_recurrence']);
  assert.deepEqual(check(rec({ freq: 'hourly' })), ['recurrence.freq:invalid_recurrence']);
  assert.deepEqual(check(rec({ count: 3 })), ['recurrence.count:invalid_recurrence']);
  assert.deepEqual(check({ ...base, recurrence: { freq: 'weekly', interval: 1, count: 0 } }), ['recurrence.count:invalid_recurrence']);
  assert.deepEqual(check(rec({ until: '2026-11-01' })), ['recurrence.until:invalid_recurrence']);
  assert.deepEqual(check(rec({ until: '2026-11-31' })), ['recurrence.until:invalid_date']);
  assert.deepEqual(check(rec({ byWeekday: [] })), ['recurrence.byWeekday:invalid_recurrence']);
  assert.deepEqual(check(rec({ byWeekday: ['WE', 'XX'] })), ['recurrence.byWeekday.1:invalid_recurrence']);
  assert.deepEqual(check(rec({ exceptions: ['2026-12-23', '23/12/2026'] })), ['recurrence.exceptions.1:invalid_date']);
  // A moved occurrence cannot repeat itself.
  assert.deepEqual(check({ ...EVENTS.binsMoved, recurrence: { freq: 'weekly', interval: 1 } }), ['recurrence:invalid_recurrence']);
  assert.deepEqual(check({ ...EVENTS.binsMoved, recurrenceOf: { seriesId: EVENTS.binsMoved.id, originalStartDate: '2026-12-23' } }), [
    'recurrenceOf.seriesId:invalid_value',
  ]);
  assert.deepEqual(check({ ...EVENTS.binsMoved, recurrenceOf: { seriesId: EVENTS.binsSeries.id, originalStartDate: '2026-12-32' } }), [
    'recurrenceOf.originalStartDate:invalid_date',
  ]);
});

test('recurrence overlap sanity: an occurrence must end before the next begins', () => {
  // 25 h daily event overlaps the next day; 24 h back-to-back is fine.
  assert.deepEqual(check(timed('2026-12-01T09:00:00Z', '2026-12-02T10:00:00Z', { recurrence: { freq: 'daily', interval: 1 } })), ['recurrence:invalid_recurrence']);
  assert.deepEqual(check(timed('2026-12-01T09:00:00Z', '2026-12-02T09:00:00Z', { recurrence: { freq: 'daily', interval: 1 } })), []);
  // Overnight shift on Mon and Tue nights: 10 h, gap 1 day: fine. 30 h on Mon+Tue: overlaps.
  assert.deepEqual(check(timed('2026-12-07T21:00:00Z', '2026-12-08T07:00:00Z', { recurrence: { freq: 'weekly', interval: 1, byWeekday: ['MO', 'TU'] } })), []);
  assert.deepEqual(check(timed('2026-12-07T21:00:00Z', '2026-12-09T03:00:00Z', { recurrence: { freq: 'weekly', interval: 1, byWeekday: ['MO', 'TU'] } })), [
    'recurrence:invalid_recurrence',
  ]);
  // 8-day all-day trip every week overlaps; 7-day is back to back.
  assert.deepEqual(check(allDay('2026-12-01', '2026-12-09', { recurrence: { freq: 'weekly', interval: 1 } })), ['recurrence:invalid_recurrence']);
  assert.deepEqual(check(allDay('2026-12-01', '2026-12-08', { recurrence: { freq: 'weekly', interval: 1 } })), []);
});

test('reports every problem at once with structured paths, and never throws on junk', () => {
  const junk = { id: 1, calendarId: 'nope', title: '', kind: 'x', timing: 'timed', start: 'a', end: 'b', zone: 'Nowhere', breakMinutes: '5', recurrence: 'daily' };
  assert.deepEqual(check(junk), [
    'breakMinutes:invalid_value',
    'calendarId:unknown_calendar',
    'end:invalid_time',
    'id:invalid_value',
    'kind:invalid_value',
    'recurrence:invalid_recurrence',
    'start:invalid_time',
    'title:invalid_value',
    'zone:invalid_zone',
  ]);
  assert.deepEqual(check(null), [':invalid_value']);
  for (const i of validateEvent(junk as unknown as CalendarEvent, ctx).issues) assert.ok(i.message.length > 0);
});
