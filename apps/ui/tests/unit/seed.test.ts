import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSeedEvents } from '../../src/data/seed';
import { DEFAULT_CALENDARS, MEMBERS } from '../../src/data/demo';
import { dateKey } from '../../src/domain/dates';
import { eventLabel } from '../../src/model/labels';
import { demoHouseholdIndex } from '../../src/model/household';
import { toViewEvents } from '../../src/model/mapping';
import { engine } from '../../src/services/engine';
import { upcomingEvents } from '../../src/model/upcoming';

const events = toViewEvents(buildSeedEvents(NOW), demoHouseholdIndex(), NOW, engine);
const label = (e: (typeof events)[number]) => eventLabel(e, DEFAULT_CALENDARS[e.calendarId], MEMBERS);

test('December 2026 reproduces the owner’s mockup exactly (docs/design/README.md)', () => {
  const december = events.filter((e) => dateKey(e.start).startsWith('2026-12'));
  const blocks = december.map((e) => {
    const l = label(e);
    return `${e.start.getDate()} ${l.line1}${l.line2 ? ` / ${l.line2}` : ''}`;
  });
  assert.deepEqual(blocks, [
    '1 Jamie – Day / 08:00 – 16:00',
    '3 Sam – Late / 14:00 – 22:00',
    '4 Jamie – Day / 08:00 – 16:00',
    '6 Family / Cinema 19:00',
    '8 Sam – Day / 08:00 – 16:00',
    '9 Jamie – Night / 22:00 – 06:00',
    '11 Jamie – Night / 22:00 – 06:00',
    '12 Family / BBQ 13:00',
    '14 Sam – OFF',
    '15 Jamie – OFF',
    '17 Sam – Day / 08:00 – 16:00',
    '18 Jamie – Day / 08:00 – 16:00',
    '22 Sam – Late / 14:00 – 22:00',
    '23 Jamie – Day / 08:00 – 16:00',
    '24 Family / Xmas Eve',
    '25 Family / Christmas Day',
    '28 Jamie – Day / 08:00 – 16:00',
    '29 Sam – Day / 08:00 – 16:00',
    '31 Family / NYE @ Home',
  ]);
  // The month grid's outside days (Mon 30 Nov, Fri 1 Jan) are empty, as in the mockup.
  assert.ok(!events.some((e) => ['2026-11-30', '2027-01-01'].includes(dateKey(e.start))));
});

test('Upcoming (next 7 days) lists exactly the mockup’s four entries', () => {
  const items = upcomingEvents(events, NOW, 7, 10).map((e) => `${dateKey(e.start)} ${label(e).list} ${e.allDay ? '' : e.start.toTimeString().slice(0, 5)}`.trim());
  assert.deepEqual(items, ['2026-12-01 Jamie – Day Shift 08:00', '2026-12-03 Sam – Late Shift 14:00', '2026-12-04 Jamie – Day Shift 08:00', '2026-12-06 Family – Cinema 19:00']);
});

test('other months follow the repeating rota pattern for both partners', () => {
  const january = events.filter((e) => dateKey(e.start).startsWith('2027-01') && e.type === 'shift');
  assert.ok(january.some((e) => e.calendarId === 'jamie-work' && dateKey(e.start) === '2027-01-04' && e.shiftCode === 'D'));
  assert.ok(january.filter((e) => e.calendarId === 'sam-work').every((e) => dateKey(e.start) <= '2027-01-03'), 'Sam: nothing after the published rota');
  const november = events.filter((e) => dateKey(e.start).startsWith('2026-11'));
  assert.ok(november.some((e) => e.calendarId === 'jamie-work') && november.some((e) => e.calendarId === 'sam-work'));
});
