// Calendar-engine Together Time and ICS export, adapted in services/engineExtras.ts:
// Together Time uses findNextTogetherWindow / rankTogetherWindows and falls back to
// calculateAvailability's windows when a result is malformed or throws; ICS export
// uses exportCalendarIcs. Injected implementations test the fallbacks.
import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALENDARS, IDS } from '@synclife/contracts/fixtures';
import type { AvailabilityInput, Calendar, CalendarEvent, FreeWindow } from '@synclife/contracts';
import { availabilityInput, bestWindows, computeRange, nextWindow, type TogetherSource } from '../../src/domain/together';
import { DEFAULT_TOGETHER, demoCoverage } from '../../src/data/demo';
import { buildSeedEvents } from '../../src/data/seed';
import { demoHouseholdIndex } from '../../src/model/household';
import { engineExtras, isWindow, rankWithEnginePreferences } from '../../src/services/engineExtras';
import { calendarIcs, icsAvailable, icsFileName } from '../../src/services/calendarExport';
import { formatTime } from '../../src/domain/dates';

const events = buildSeedEvents(NOW);
const source: TogetherSource = { records: Object.fromEntries(events.map((e) => [e.id, e])), calendars: CALENDARS, index: demoHouseholdIndex() };
const DAYS = 56;
const range = computeRange(NOW, DAYS, source, DEFAULT_TOGETHER, demoCoverage(NOW));
const input = availabilityInput(NOW, DAYS, source, DEFAULT_TOGETHER, demoCoverage(NOW));
const label = (w: { start: Date; end: Date } | null) => (w ? `${w.start.toDateString()} ${formatTime(w.start)}-${formatTime(w.end)}` : 'none');

test('with no engine functions the UI keeps its own behaviour (calculateAvailability windows)', () => {
  assert.deepEqual(Object.keys(engineExtras()).sort(), ['exportIcs', 'findNextTogetherWindow'], 'next window and ICS from the engine; "Longest windows" stays longest-first');
  assert.equal(icsAvailable(), true);
  assert.equal(icsAvailable({}), false);
  assert.equal(label(nextWindow(input, range, source, NOW, NOW, {})), 'Tue Dec 01 2026 16:30-22:30');
  const second = nextWindow(input, range, source, NOW, new Date('2026-12-01T22:30:00Z'), {});
  assert.equal(label(second), 'Wed Dec 02 2026 08:00-22:30', 'Find Next moves past the current window');
});

const engineWindow = (start: string, end: string): FreeWindow => ({
  start,
  end,
  minutes: (Date.parse(end) - Date.parse(start)) / 60_000,
  startReason: { code: 'wake-start', at: '08:00' },
  endReason: { code: 'wake-end', at: '22:30' },
});

test('findNextTogetherWindow is used when the engine provides it; bad output falls back; null means none', () => {
  const calls: [AvailabilityInput, string][] = [];
  const extras = {
    findNextTogetherWindow: (i: AvailabilityInput, after: string) => {
      calls.push([i, after]);
      return engineWindow('2026-12-05T09:00:00Z', '2026-12-05T12:00:00Z');
    },
  };
  const w = nextWindow(input, range, source, NOW, NOW, extras);
  assert.equal(label(w), 'Sat Dec 05 2026 09:00-12:00');
  assert.equal(w?.startReason, 'Waking hours start 08:00', 'reasons are worded by the UI');
  assert.equal(calls[0]![1], '2026-12-01T10:30:00Z');
  assert.equal(calls[0]![0], input, 'same engine input as calculateAvailability');
  const broken = { findNextTogetherWindow: () => ({ start: 'soon' }) as unknown as FreeWindow };
  assert.equal(label(nextWindow(input, range, source, NOW, NOW, broken)), 'Tue Dec 01 2026 16:30-22:30', 'malformed result: fall back');
  const throws = { findNextTogetherWindow: () => { throw new Error('not implemented'); } };
  assert.equal(label(nextWindow(input, range, source, NOW, NOW, throws)), 'Tue Dec 01 2026 16:30-22:30', 'throwing: fall back');
  assert.equal(nextWindow(input, range, source, NOW, NOW, { findNextTogetherWindow: () => null }), null, 'the engine says nothing is known');
});

test('rankTogetherWindows orders the "longest windows" list when present', () => {
  const fallback = bestWindows(input, range, source, NOW, 3, {});
  assert.equal(fallback.length, 3);
  const ranked = bestWindows(input, range, source, NOW, 2, {
    rankTogetherWindows: () => [engineWindow('2026-12-09T10:00:00Z', '2026-12-09T20:00:00Z'), engineWindow('2026-12-03T08:00:00Z', '2026-12-03T13:00:00Z')],
  });
  assert.deepEqual(ranked.map(label), ['Thu Dec 03 2026 08:00-13:00', 'Wed Dec 09 2026 10:00-20:00'], 'shown in time order');
  assert.deepEqual(bestWindows(input, range, source, NOW, 3, { rankTogetherWindows: () => 'nope' as unknown as FreeWindow[] }).map(label), fallback.map(label));
});

test('calendar export (.ics) uses the engine’s exportIcs with only that calendar’s live events', () => {
  const family = CALENDARS.find((c) => c.id === IDS.family) as Calendar;
  assert.ok(!calendarIcs(family, events, NOW, {}).ok, 'not offered without the engine function');
  let seen: CalendarEvent[] = [];
  const exporter = {
    exportIcs: (i: { calendar: Calendar; events: CalendarEvent[]; generatedAt: string }) => {
      seen = i.events;
      return `BEGIN:VCALENDAR\r\nPRODID:-//test//EN\r\nEND:VCALENDAR\r\n`;
    },
  };
  const deleted = { ...events.find((e) => e.calendarId === IDS.family)!, id: '00000000-0000-4000-9999-000000000001', deletedAt: '2026-11-30T10:00:00Z' };
  const r = calendarIcs(family, [...events, deleted], NOW, exporter);
  assert.ok(r.ok);
  assert.equal(r.ok && r.value.fileName, 'family.ics');
  assert.ok(seen.length > 0 && seen.every((e) => e.calendarId === IDS.family && !e.deletedAt));
  assert.ok(!calendarIcs(family, events, NOW, { exportIcs: () => '<html>' }).ok, 'anything that is not iCalendar is refused');
  assert.equal(icsFileName('Jamie’s Work / Rota'), 'jamies-work-rota.ics');
});

test('the real engine agrees with the UI on the next window and ranks windows from the same days', () => {
  const real = engineExtras();
  const own = nextWindow(input, range, source, NOW, NOW, {});
  const viaEngine = nextWindow(input, range, source, NOW, NOW, real);
  assert.equal(label(viaEngine), label(own), 'findNextTogetherWindow finds the same window as calculateAvailability');
  const later = nextWindow(input, range, source, NOW, new Date('2026-12-01T22:30:00Z'), real);
  assert.ok(later && later.start >= new Date('2026-12-01T22:30:00Z'), 'Find Next moves past the current window');
  const best = bestWindows(input, range, source, NOW, 3, real);
  assert.deepEqual(best.map(label), bestWindows(input, range, source, NOW, 3, {}).map(label), 'the approved "Longest windows" panel is longest-first');
  const ranked = rankWithEnginePreferences(input, { limit: 3 });
  assert.equal(ranked.length, 3);
  assert.ok(ranked.every(isWindow) && ranked.every((w) => w.minutes >= 60), 'the engine ranking is available for a future "Best times" panel');
  const family = CALENDARS.find((c) => c.id === IDS.family)!;
  const exported = calendarIcs(family, events, NOW, real);
  assert.ok(exported.ok);
  if (!exported.ok) return;
  assert.equal(exported.value.fileName, 'family.ics');
  assert.match(exported.value.text, /^BEGIN:VCALENDAR\r\n/);
  const live = events.filter((e) => e.calendarId === family.id && !e.deletedAt && !e.recurrenceOf).length;
  assert.ok((exported.value.text.match(/BEGIN:VEVENT/g) ?? []).length >= live, 'every live family event is exported');
});
