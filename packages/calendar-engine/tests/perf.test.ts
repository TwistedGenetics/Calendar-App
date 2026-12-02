// Performance sanity checks. Budgets are deliberately generous: the build machine
// has 2 shared CPUs. Measured timings are printed as test diagnostics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_DEFAULT_RULES } from '@synclife/contracts';
import { CALENDARS, IDS } from '@synclife/contracts/fixtures';
import { calculateAvailability, calculateWorkHours, detectClashes, detectShiftPattern, expandEvents, exportCalendarIcs, findNextTogetherWindow, importIcs, projectPattern } from '@synclife/calendar-engine';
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

test('perf: Find Next steps through a year; ICS round trip of a busy calendar; pattern detection on a year of shifts', (t) => {
  const occ = expandEvents(series(), TWO_YEARS);
  const input = {
    range: { startDate: '2026-01-01', endDate: '2027-01-01' },
    zone: 'Europe/London',
    occurrences: occ,
    calendars: CALENDARS,
    coverage: [
      { userId: IDS.jamie, knownUntil: null },
      { userId: IDS.sam, knownUntil: '2026-12-01' },
    ],
    rules: ENGINE_DEFAULT_RULES,
  };
  let t0 = performance.now();
  const first = findNextTogetherWindow(input, '2026-01-01T00:00:00Z');
  const firstMs = performance.now() - t0;
  // Worst case: no qualifying window all year, so every day is computed up to the unknown tail.
  t0 = performance.now();
  const tail = findNextTogetherWindow(input, '2026-01-01T00:00:00Z', { preferences: { minMinutes: 10_000 } });
  const tailMs = performance.now() - t0;
  assert.equal(first.status, 'found');
  assert.equal(tail.status, 'unknown');

  // ICS: a calendar with ~600 single events plus the series, exported and parsed back.
  const singles = Array.from({ length: 600 }, (_, i) =>
    timed(new Date(Date.UTC(2026, 0, 1) + i * 13 * 3_600_000).toISOString().replace('.000Z', 'Z'), new Date(Date.UTC(2026, 0, 1) + i * 13 * 3_600_000 + 3_600_000).toISOString().replace('.000Z', 'Z'), { calendarId: IDS.jamieWork, title: `Event ${i}` }),
  );
  const cal = CALENDARS.find((c) => c.id === IDS.jamieWork)!;
  t0 = performance.now();
  const exp = exportCalendarIcs(cal, [...series(), ...singles]);
  const exportMs = performance.now() - t0;
  t0 = performance.now();
  const imp = importIcs(exp.text, { calendarId: cal.id });
  const importMs = performance.now() - t0;
  assert.equal(imp.drafts.length, exp.eventCount);

  // Pattern: a year of a 14-day rota.
  const template = ['E', 'E', 'L', 'L', 'OFF', 'OFF', 'OFF', 'N', 'N', 'N', 'OFF', 'OFF', 'E', 'OFF'];
  const shifts = [];
  for (let i = 0; i < 364; i++) {
    const code = template[i % 14]!;
    if (code === 'OFF') continue;
    const s = Date.UTC(2026, 0, 5) + i * 86_400_000 + (code === 'E' ? 7 : code === 'L' ? 14 : 21) * 3_600_000;
    shifts.push(timed(new Date(s).toISOString().replace('.000Z', 'Z'), new Date(s + 8 * 3_600_000).toISOString().replace('.000Z', 'Z'), { calendarId: IDS.samWork, kind: 'shift', shiftCode: code }));
  }
  const shiftOcc = expandEvents(shifts, TWO_YEARS);
  t0 = performance.now();
  const det = detectShiftPattern(shiftOcc, IDS.samWork);
  const detectMs = performance.now() - t0;
  assert.equal(det.status, 'found');
  t0 = performance.now();
  const proj = det.status === 'found' ? projectPattern(det.pattern, { startDate: '2027-01-04', endDate: '2028-01-03' }) : null;
  const projectMs = performance.now() - t0;
  assert.ok(proj && proj.predictions.length > 200);

  t.diagnostic(
    `findNext first ${firstMs.toFixed(1)} ms, whole year to unknown tail ${tailMs.toFixed(1)} ms; ICS export ${exp.eventCount} events (${(exp.text.length / 1024).toFixed(0)} KiB) ${exportMs.toFixed(1)} ms, import ${importMs.toFixed(1)} ms; detect ${detectMs.toFixed(1)} ms, project 1 year ${projectMs.toFixed(1)} ms`,
  );
  for (const [name, ms] of [['findNext tail', tailMs], ['export', exportMs], ['import', importMs], ['detect', detectMs], ['project', projectMs]] as const) {
    assert.ok(ms < 3000, `${name} took ${ms.toFixed(0)} ms`);
  }
});
