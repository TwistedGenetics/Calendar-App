import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDay, computeRange, upcomingWindows } from '../../src/domain/together';
import { atTime, formatTime } from '../../src/domain/dates';
import { buildDemoEvents, DEFAULT_TOGETHER, demoCoverage, MEMBERS } from '../../src/data/demo';
import type { CalEvent } from '../../src/domain/types';

const day = new Date(2026, 11, 1);
const ev = (calendarId: CalEvent['calendarId'], startMin: number, endMin: number, extra: Partial<CalEvent> = {}): CalEvent => ({
  id: `${calendarId}-${startMin}`,
  calendarId,
  title: 'x',
  type: calendarId === 'family' ? 'social' : 'shift',
  start: atTime(day, startMin),
  end: endMin > startMin ? atTime(day, endMin) : atTime(new Date(2026, 11, 2), endMin),
  authorId: 'jamie',
  ...extra,
});
const open = { jamie: null, sam: null };

test('no events: the whole waking window is free', () => {
  const d = computeDay(day, [], MEMBERS, DEFAULT_TOGETHER, open);
  assert.equal(d.windows.length, 1);
  assert.equal(formatTime(d.windows[0]!.start), '08:00');
  assert.equal(formatTime(d.windows[0]!.end), '22:30');
  assert.equal(d.status, 'good');
});

test('subtracts both work calendars plus travel buffers, and explains why', () => {
  const events = [ev('sam-work', 7 * 60, 15 * 60, { title: 'Early' }), ev('jamie-work', 9 * 60, 17 * 60 + 30, { type: 'work', title: 'Office', location: 'Office' })];
  const d = computeDay(day, events, MEMBERS, DEFAULT_TOGETHER, open);
  // Jamie leaves at 08:30 (travel) and is home at 18:00.
  assert.deepEqual(
    d.windows.map((w) => `${formatTime(w.start)}-${formatTime(w.end)}`),
    ['18:00-22:30'],
  );
  assert.match(d.windows[0]!.startReason, /Jamie’s Office ends 17:30 \(\+30 min travel\)/);
  assert.match(d.windows[0]!.endReason, /Waking hours end 22:30/);
});

test('remote work gets no travel buffer', () => {
  const events = [ev('jamie-work', 9 * 60, 17 * 60, { type: 'work', title: 'Remote', location: 'Home (remote)' })];
  const d = computeDay(day, events, MEMBERS, DEFAULT_TOGETHER, open);
  assert.equal(formatTime(d.windows[1]!.start), '17:00');
});

test('night shift blocks the next morning with travel and rest', () => {
  const night = ev('sam-work', 21 * 60, 7 * 60 + 30, { title: 'Night' });
  const next = computeDay(new Date(2026, 11, 2), [night], MEMBERS, DEFAULT_TOGETHER, open);
  // 07:30 + 30 min travel + 6 h rest = 14:00
  assert.equal(formatTime(next.windows[0]!.start), '14:00');
  assert.match(next.windows[0]!.startReason, /6 h rest after nights/);
});

test('shared family plans are subtracted too', () => {
  const d = computeDay(day, [ev('family', 12 * 60, 14 * 60)], MEMBERS, DEFAULT_TOGETHER, open);
  assert.equal(d.windows.length, 2);
  assert.equal(d.totalFreeMinutes, 4 * 60 + 8 * 60 + 30);
});

test('windows shorter than the minimum are dropped', () => {
  const events = [ev('family', 8 * 60 + 30, 21 * 60 + 45)];
  const d = computeDay(day, events, MEMBERS, DEFAULT_TOGETHER, open); // 30 min + 45 min gaps
  assert.equal(d.windows.length, 0);
  assert.equal(d.status, 'none');
});

test('days beyond published rota coverage are UNKNOWN, never free', () => {
  const coverage = { jamie: null, sam: new Date(2026, 11, 13) };
  const known = computeDay(new Date(2026, 11, 13), [], MEMBERS, DEFAULT_TOGETHER, coverage);
  const unknown = computeDay(new Date(2026, 11, 14), [], MEMBERS, DEFAULT_TOGETHER, coverage);
  assert.equal(known.status, 'good');
  assert.equal(unknown.status, 'unknown');
  assert.deepEqual(unknown.unknownFor, ['sam']);
  assert.equal(unknown.windows.length, 0);
});

test('demo fortnight: 13 known days then Mon 14 Dec unknown', () => {
  const range = computeRange(NOW, 14, buildDemoEvents(NOW), MEMBERS, DEFAULT_TOGETHER, demoCoverage(NOW));
  assert.equal(range.filter((d) => d.status === 'unknown').length, 1);
  assert.equal(range[13]!.status, 'unknown');
  const next = upcomingWindows(range, NOW, 3);
  assert.ok(next.length === 3 && next.every((w) => w.start >= NOW));
});
