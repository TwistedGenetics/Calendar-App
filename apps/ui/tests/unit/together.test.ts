import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALENDARS, IDS } from '@synclife/contracts/fixtures';
import type { CalendarEvent, EventKind, TimedEvent } from '@synclife/contracts';
import { computeRange, upcomingWindows, type Coverage, type TogetherSource } from '../../src/domain/together';
import { formatTime } from '../../src/domain/dates';
import { DEFAULT_TOGETHER, demoCoverage } from '../../src/data/demo';
import { buildSeedEvents } from '../../src/data/seed';
import { demoHouseholdIndex } from '../../src/model/household';
import { addLocalDays, minutesToTime, resolveWallClock, LENIENT_DST } from '../../src/domain/zoned';

// Contract events on Tue 1 Dec 2026 (Europe/London = GMT in December).
const SLOT = { 'jamie-work': IDS.jamieWork, 'sam-work': IDS.samWork, family: IDS.family } as const;
let n = 0;
function ev(slot: keyof typeof SLOT, startMin: number, endMin: number, extra: Partial<TimedEvent> = {}): TimedEvent {
  const date = '2026-12-01';
  const at = (d: string, m: number) => (resolveWallClock(d, minutesToTime(m), 'Europe/London', LENIENT_DST) as { instant: string }).instant;
  const by = slot === 'sam-work' ? IDS.sam : IDS.jamie;
  return {
    id: `00000000-0000-4000-9000-${(++n).toString(16).padStart(12, '0')}`,
    householdId: IDS.household,
    calendarId: SLOT[slot],
    title: 'x',
    kind: (slot === 'family' ? 'social' : 'shift') as EventKind,
    timing: 'timed',
    start: at(date, startMin),
    end: endMin > startMin ? at(date, endMin) : at(addLocalDays(date, 1), endMin),
    zone: 'Europe/London',
    revision: 1,
    createdBy: by,
    updatedBy: by,
    createdAt: '2026-11-01T09:00:00Z',
    updatedAt: '2026-11-01T09:00:00Z',
    ...extra,
  };
}
const source = (events: CalendarEvent[]): TogetherSource => ({
  records: Object.fromEntries(events.map((e) => [e.id, e])),
  calendars: CALENDARS,
  index: demoHouseholdIndex(),
});
const open: Coverage = { jamie: null, sam: null };
const day = (date: Date, events: CalendarEvent[], coverage: Coverage = open) => computeRange(date, 1, source(events), DEFAULT_TOGETHER, coverage)[0]!;
const dec1 = new Date(2026, 11, 1);

test('no events: the whole waking window is free', () => {
  const d = day(dec1, []);
  assert.equal(d.windows.length, 1);
  assert.equal(formatTime(d.windows[0]!.start), '08:00');
  assert.equal(formatTime(d.windows[0]!.end), '22:30');
  assert.equal(d.status, 'good');
  assert.equal(d.windows[0]!.startReason, 'Waking hours start 08:00');
});

test('subtracts both work calendars plus travel buffers, and explains why', () => {
  const events = [ev('sam-work', 7 * 60, 15 * 60, { title: 'Early' }), ev('jamie-work', 9 * 60, 17 * 60 + 30, { kind: 'work', title: 'Office', location: 'Office' })];
  const d = day(dec1, events);
  // Jamie leaves at 08:30 (travel) and is home at 18:00.
  assert.deepEqual(
    d.windows.map((w) => `${formatTime(w.start)}-${formatTime(w.end)}`),
    ['18:00-22:30'],
  );
  assert.match(d.windows[0]!.startReason, /Jamie’s Office ends 17:30 \(\+30 min travel\)/);
  assert.match(d.windows[0]!.endReason, /Waking hours end 22:30/);
  // The wording comes from structured engine reasons.
  assert.deepEqual(d.windows[0]!.startCode, { code: 'event-ends', eventId: events[1]!.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 30, restMinutes: 0 });
});

test('remote work gets no travel buffer', () => {
  const events = [ev('jamie-work', 9 * 60, 17 * 60, { kind: 'work', title: 'Remote', location: 'Home (remote)' })];
  const d = day(dec1, events);
  assert.equal(formatTime(d.windows[1]!.start), '17:00');
  assert.equal(d.windows[0]!.endReason, 'Jamie’s Remote starts 09:00');
});

test('night shift blocks the next morning with travel and rest', () => {
  const night = ev('sam-work', 21 * 60, 7 * 60 + 30, { title: 'Night' });
  const next = day(new Date(2026, 11, 2), [night]);
  // 07:30 + 30 min travel + 6 h rest = 14:00
  assert.equal(formatTime(next.windows[0]!.start), '14:00');
  assert.match(next.windows[0]!.startReason, /6 h rest after nights/);
  assert.equal(next.windows[0]!.startReason, 'Sam’s Night ends 07:30 (+30 min travel, 6 h rest after nights)');
  const before = day(dec1, [night]);
  assert.equal(before.windows.at(-1)!.endReason, 'Sam’s Night starts 21:00 (−30 min travel)');
});

test('shared family plans are subtracted too', () => {
  const d = day(dec1, [ev('family', 12 * 60, 14 * 60, { title: 'Lunch' })]);
  assert.equal(d.windows.length, 2);
  assert.equal(d.totalFreeMinutes, 4 * 60 + 8 * 60 + 30);
  assert.equal(d.windows[0]!.endReason, 'Family plan “Lunch” at 12:00');
  assert.equal(d.windows[1]!.startReason, 'After family plan “Lunch” (14:00)');
  assert.deepEqual(d.busy.map((b) => b.who), ['family']);
});

test('windows shorter than the minimum are dropped', () => {
  const d = day(dec1, [ev('family', 8 * 60 + 30, 21 * 60 + 45)]); // 30 min + 45 min gaps
  assert.equal(d.windows.length, 0);
  assert.equal(d.status, 'none');
});

test('days beyond published rota coverage are UNKNOWN, never free', () => {
  const coverage: Coverage = { jamie: null, sam: '2026-12-13' };
  const known = day(new Date(2026, 11, 13), [], coverage);
  const unknown = day(new Date(2026, 11, 14), [], coverage);
  assert.equal(known.status, 'good');
  assert.equal(unknown.status, 'unknown');
  assert.deepEqual(unknown.unknownFor, ['sam']);
  assert.equal(unknown.windows.length, 0);
});

test('demo: Sam’s published rota ends Sun 3 Jan 2027, so Mon 4 Jan onwards is unknown (not free)', () => {
  const range = computeRange(NOW, 35, source(buildSeedEvents(NOW)), DEFAULT_TOGETHER, demoCoverage(NOW));
  assert.equal(demoCoverage(NOW).sam, '2027-01-03');
  assert.equal(range.filter((d) => d.status === 'unknown').length, 1);
  assert.equal(range[34]!.status, 'unknown');
  assert.deepEqual(range[34]!.unknownFor, ['sam']);
  const next = upcomingWindows(range, NOW, 3);
  assert.ok(next.length === 3 && next.every((w) => w.start >= NOW));
  // Today: Jamie's Day shift ends 16:00 (+30 min travel); Sam is not working.
  assert.deepEqual([formatTime(next[0]!.start), formatTime(next[0]!.end), next[0]!.minutes], ['16:30', '22:30', 360]);
});
