// Performance sanity checks. Budgets are deliberately generous: the build machine
// has 2 shared CPUs. Measured timings are printed as test diagnostics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_DEFAULT_RULES } from '@synclife/contracts';
import { CALENDARS, IDS } from '@synclife/contracts/fixtures';
import { calculateAvailability, calculateWorkHours, detectClashes, expandEvents } from '@synclife/calendar-engine';
import { timed } from './helpers';

const TWO_YEARS = { start: '2026-01-01T00:00:00Z', end: '2028-01-01T00:00:00Z' };

function series() {
  return [
    timed('2026-01-01T09:00:00Z', '2026-01-01T09:15:00Z', { calendarId: IDS.jamieWork, kind: 'meeting', recurrence: { freq: 'daily', interval: 1 } }),
    timed('2026-01-05T08:00:00Z', '2026-01-05T16:30:00Z', { calendarId: IDS.jamieWork, kind: 'work', breakMinutes: 30, recurrence: { freq: 'weekly', interval: 1, byWeekday: ['MO', 'TU', 'WE', 'TH', 'FR'] } }),
    timed('2026-01-03T21:00:00Z', '2026-01-04T07:00:00Z', { calendarId: IDS.samWork, kind: 'shift', breakMinutes: 45, recurrence: { freq: 'weekly', interval: 1, byWeekday: ['SA', 'SU'] } }),
    timed('2026-01-07T20:00:00Z', '2026-01-07T20:15:00Z', { kind: 'household', recurrence: { freq: 'weekly', interval: 1, byWeekday: ['WE'] } }),
    timed('2026-01-15T19:00:00Z', '2026-01-15T21:00:00Z', { kind: 'social', recurrence: { freq: 'monthly', interval: 1 } }),
  ];
}

test('perf: expanding two years of daily + weekly series stays well inside budget', (t) => {
  const events = series();
  const t0 = performance.now();
  const occ = expandEvents(events, TWO_YEARS);
  const ms = performance.now() - t0;
  t.diagnostic(`expandEvents: ${occ.length} occurrences over 2 years in ${ms.toFixed(1)} ms`);
  // 730 daily + ~522 weekday + ~209 weekend nights + 104 weekly + 24 monthly
  assert.ok(occ.length > 1500 && occ.length < 1700, String(occ.length));
  assert.ok(ms < 2000, `expandEvents took ${ms.toFixed(0)} ms`);
});

test('perf: a year of availability, clashes and work hours on two years of occurrences', (t) => {
  const occ = expandEvents(series(), TWO_YEARS);
  let t0 = performance.now();
  const days = calculateAvailability({
    range: { startDate: '2026-01-01', endDate: '2027-01-01' },
    zone: 'Europe/London',
    occurrences: occ,
    calendars: CALENDARS,
    coverage: [
      { userId: IDS.jamie, knownUntil: null },
      { userId: IDS.sam, knownUntil: null },
    ],
    rules: ENGINE_DEFAULT_RULES,
  });
  const availMs = performance.now() - t0;
  t0 = performance.now();
  const clashes = detectClashes(occ);
  const clashMs = performance.now() - t0;
  t0 = performance.now();
  const hours = calculateWorkHours(occ, IDS.samWork, TWO_YEARS);
  const hoursMs = performance.now() - t0;
  t.diagnostic(`calculateAvailability: 365 days in ${availMs.toFixed(1)} ms; detectClashes: ${clashes.length} clashes in ${clashMs.toFixed(1)} ms; calculateWorkHours in ${hoursMs.toFixed(1)} ms`);
  assert.equal(days.length, 365);
  assert.ok(clashes.length > 0);
  assert.ok(hours.count > 200);
  assert.ok(availMs < 3000, `availability took ${availMs.toFixed(0)} ms`);
  assert.ok(clashMs < 1000, `clashes took ${clashMs.toFixed(0)} ms`);
});
