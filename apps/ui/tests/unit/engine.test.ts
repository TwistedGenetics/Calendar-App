import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_EVENTS, CALENDARS, COVERAGE, DST_CASES, EVENTS, IDS, RECURRENCE_CASES } from '@synclife/contracts/fixtures';
import { DEFAULT_DST_POLICY, ENGINE_DEFAULT_RULES } from '@synclife/contracts';
import { engine } from '../../src/services/engine';
import { engine as calendarEngine } from '@synclife/calendar-engine';

test('the UI engine seam points at the Stream B calendar engine (integrated 1 Dec 2026)', () => {
  assert.equal(engine, calendarEngine);
});

test('resolveLocalDateTime matches every contract DST case for Europe/London', () => {
  for (const c of DST_CASES) {
    const r = engine.resolveLocalDateTime(c.date, c.time, 'Europe/London', DEFAULT_DST_POLICY);
    const label = `${c.date} ${c.time}`;
    if (c.expect.kind === 'ok') assert.deepEqual(r, { ok: true, instant: c.expect.instant, adjusted: false }, label);
    else if (c.expect.kind === 'nonexistent') assert.deepEqual(r, { ok: false, reason: 'nonexistent' }, label);
    else assert.deepEqual(r, { ok: false, reason: 'ambiguous', candidates: [c.expect.earlier, c.expect.later] }, label);
  }
  // Explicit policies resolve instead of rejecting.
  assert.deepEqual(engine.resolveLocalDateTime('2026-03-29', '01:30', 'Europe/London', { ambiguous: 'reject', nonexistent: 'shift-forward' }), {
    ok: true,
    instant: '2026-03-29T01:30:00Z', // 02:30 BST
    adjusted: true,
  });
  const later = engine.resolveLocalDateTime('2026-10-25', '01:30', 'Europe/London', { ambiguous: 'later', nonexistent: 'reject' });
  assert.deepEqual(later, { ok: true, instant: '2026-10-25T01:30:00Z', adjusted: false });
  assert.deepEqual(engine.resolveLocalDateTime('2026-02-30', '09:00', 'Europe/London', DEFAULT_DST_POLICY), { ok: false, reason: 'invalid' });
  assert.deepEqual(engine.resolveLocalDateTime('2026-02-03', '25:00', 'Europe/London', DEFAULT_DST_POLICY), { ok: false, reason: 'invalid' });
});

test('expandEvents matches the contract recurrence cases and skips tombstones', () => {
  for (const c of RECURRENCE_CASES) {
    const event = ALL_EVENTS.find((e) => e.id === c.eventId)!;
    const starts = engine.expandEvents([event], c.window).map((o) => o.start);
    assert.deepEqual(starts, c.expectedStarts, c.name);
  }
  const december = { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' };
  const occ = engine.expandEvents(ALL_EVENTS, december);
  assert.ok(!occ.some((o) => o.eventId === EVENTS.deletedAppointment.id), 'tombstone skipped');
  const moved = occ.find((o) => o.eventId === EVENTS.binsMoved.id)!;
  assert.equal(moved.seriesId, EVENTS.binsSeries.id);
  const trip = occ.find((o) => o.eventId === EVENTS.lakeDistrict.id)!;
  assert.deepEqual([trip.allDay, trip.start, trip.end], [true, '2026-12-12T00:00:00Z', '2026-12-14T00:00:00Z']);
  const night = occ.find((o) => o.eventId === EVENTS.samNight.id)!;
  assert.equal(night.occurrenceDate, '2026-12-07');
});

test('calculateAvailability returns structured reasons (travel, rest after nights) and unknown days', () => {
  const days = engine.calculateAvailability({
    range: { startDate: '2026-12-07', endDate: '2026-12-15' },
    zone: 'Europe/London',
    occurrences: engine.expandEvents(ALL_EVENTS, { start: '2026-12-06T00:00:00Z', end: '2026-12-16T00:00:00Z' }),
    calendars: CALENDARS,
    coverage: COVERAGE,
    rules: ENGINE_DEFAULT_RULES,
  });
  assert.deepEqual(days.map((d) => d.date), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']);
  // Tue 8 Dec: Sam's night shift ends 07:30, +30 min travel +6 h rest -> free from 14:00.
  const tue = days[1]!;
  assert.equal(tue.windows[0]!.start, '2026-12-08T14:00:00Z');
  assert.deepEqual(tue.windows[0]!.startReason, {
    code: 'event-ends',
    eventId: EVENTS.samNight.id,
    calendarId: IDS.samWork,
    userId: IDS.sam,
    travelMinutes: 30,
    restMinutes: 360,
  });
  assert.deepEqual(tue.windows.at(-1)!.endReason, { code: 'wake-end', at: '22:30' });
  // Mon 7 Dec: free until Sam leaves for the night shift (21:00 - 30 min travel).
  const mon = days[0]!;
  assert.deepEqual(mon.windows.at(-1)!.endReason, { code: 'event-starts', eventId: EVENTS.samNight.id, calendarId: IDS.samWork, userId: IDS.sam, travelMinutes: 30 });
  assert.equal(mon.windows.at(-1)!.end, '2026-12-07T20:30:00Z');
  // COVERAGE: Sam's rota is known until Sun 13 Dec, so Mon 14 is unknown, never free.
  assert.equal(days[6]!.status, 'good');
  assert.deepEqual([days[7]!.status, days[7]!.unknownFor, days[7]!.windows.length], ['unknown', [IDS.sam], 0]);
  // Family plans are shared (userId null) and carry no buffers.
  const thu3 = engine.calculateAvailability({
    range: { startDate: '2026-12-03', endDate: '2026-12-04' },
    zone: 'Europe/London',
    occurrences: [...engine.expandEvents([EVENTS.familyDinner], { start: '2026-12-03T00:00:00Z', end: '2026-12-04T00:00:00Z' })],
    calendars: CALENDARS,
    // Both rotas known: the engine treats a partner with no coverage entry as unknown, never free.
    coverage: [
      { userId: IDS.jamie, knownUntil: null },
      { userId: IDS.sam, knownUntil: null },
    ],
    rules: ENGINE_DEFAULT_RULES,
  })[0]!;
  assert.deepEqual(thu3.windows.map((w) => [w.start, w.end]), [['2026-12-03T08:00:00Z', '2026-12-03T19:30:00Z']]);
  assert.equal(thu3.windows[0]!.endReason.code, 'event-starts');
  assert.equal((thu3.windows[0]!.endReason as { userId: string | null }).userId, null);
});

test('calculateWorkHours excludes breaks and counts only work and shift occurrences that start in the window', () => {
  const week = { start: '2026-11-30T00:00:00Z', end: '2026-12-07T00:00:00Z' };
  const occ = engine.expandEvents(ALL_EVENTS, { start: '2026-11-01T00:00:00Z', end: '2027-01-01T00:00:00Z' });
  const sam = engine.calculateWorkHours(occ, IDS.samWork, week);
  // Early 07:00-15:00 (30 min break). The Night on Mon 7 Dec starts outside this week.
  assert.deepEqual(sam, { calendarId: IDS.samWork, count: 1, totalMinutes: 480, breakMinutes: 30, workedMinutes: 450 });
  const jamie = engine.calculateWorkHours(occ, IDS.jamieWork, week);
  // Office 09:00-17:30 with a 30 min break; stand-up meetings are in March and not "work" anyway.
  assert.deepEqual(jamie, { calendarId: IDS.jamieWork, count: 1, totalMinutes: 510, breakMinutes: 30, workedMinutes: 480 });
});
