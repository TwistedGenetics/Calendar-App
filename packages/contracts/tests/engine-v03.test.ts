// Contract v0.3, engine part (item 5; Stream B under the sprint 4 ownership exception).
// Type-level backward compatibility: the assertions below are checked by `tsc`
// (npm run typecheck); the runtime checks make the file a normal node:test file.
// No engine import here: the contract must stand on its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type {
  AbsenceEffect,
  CalendarEngine,
  CalendarEngineV2,
  CalendarEngineV3,
  FreeWindow,
  NextTogetherResult,
  RankedWindow,
  WindowReason,
} from '@synclife/contracts';
import { ENGINE_DEFAULT_RULES } from '@synclife/contracts';
import { IDS } from '@synclife/contracts/fixtures';

/** A v0.2 implementation written before v0.3 existed: it must still compile as a CalendarEngineV2. */
const v02Engine = {
  validateEvent: () => ({ ok: true, issues: [] }),
  resolveLocalDateTime: () => ({ ok: false as const, reason: 'invalid' as const }),
  expandEvents: () => [],
  expandEventsDetailed: () => ({ occurrences: [], truncated: [] }),
  detectClashes: () => [],
  calculateAvailability: () => [],
  calculateWorkHours: (_o: unknown, calendarId: string) => ({ calendarId, count: 0, totalMinutes: 0, breakMinutes: 0, workedMinutes: 0 }),
} satisfies CalendarEngineV2;

/** The full v0.3 surface: V2 plus the sprint 2/3 functions. */
const v03Engine = {
  ...v02Engine,
  findNextTogetherWindow: (): NextTogetherResult => ({ status: 'none', searchedFrom: '2026-12-01', searchedUntil: '2026-12-02' }),
  rankTogetherWindows: (): RankedWindow[] => [],
  exportCalendarIcs: () => ({ text: '', eventCount: 0, skipped: [] }),
  importIcs: () => ({ drafts: [], issues: [] }),
  detectShiftPattern: () => ({ status: 'none' as const, reason: 'no_shifts' as const, observedDays: 0 }),
  projectPattern: () => ({ status: 'ok' as const, predictions: [], skipped: [] }),
  explainAbsences: (): AbsenceEffect[] => [],
} satisfies CalendarEngineV3;

test('engine v0.3: V3 extends V2 and V1; a v0.2 engine still satisfies CalendarEngineV2 but not V3', () => {
  const asV2: CalendarEngineV2 = v03Engine;
  const asV1: CalendarEngine = v03Engine;
  // @ts-expect-error a v0.2 engine lacks the v0.3 functions
  const notV3: CalendarEngineV3 = v02Engine;
  void notV3;
  assert.equal(typeof asV2.expandEventsDetailed, 'function');
  assert.equal(typeof asV1.calculateAvailability, 'function');
  assert.deepEqual(Object.keys(v03Engine).filter((k) => !(k in v02Engine)).sort(), [
    'detectShiftPattern',
    'explainAbsences',
    'exportCalendarIcs',
    'findNextTogetherWindow',
    'importIcs',
    'projectPattern',
    'rankTogetherWindows',
  ]);
});

test('engine v0.3: v0.2-shaped reasons still type-check; eventTime and absenceEventId are optional', () => {
  const v02Reasons: WindowReason[] = [
    { code: 'wake-start', at: '08:00' },
    { code: 'wake-end', at: '22:30' },
    { code: 'event-ends', eventId: IDS.jamie, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 30, restMinutes: 0 },
    { code: 'event-starts', eventId: IDS.jamie, calendarId: IDS.jamieWork, userId: null, travelMinutes: 0 },
  ];
  const v03Reason: WindowReason = {
    code: 'event-ends',
    eventId: IDS.jamie,
    calendarId: IDS.jamieWork,
    userId: IDS.jamie,
    travelMinutes: 30,
    restMinutes: 0,
    eventTime: '2026-12-02T13:00:00Z',
    absenceEventId: IDS.sam,
  };
  // @ts-expect-error wake reasons have no eventTime
  const wrong: WindowReason = { code: 'wake-end', at: '22:30', eventTime: '2026-12-02T13:00:00Z' };
  void wrong;
  const window: FreeWindow = { start: '2026-12-02T13:30:00Z', end: '2026-12-02T22:30:00Z', minutes: 540, startReason: v03Reason, endReason: v02Reasons[1]! };
  const ranked: RankedWindow = { ...window, date: '2026-12-02', weekday: 'WE', score: 65, reasons: [{ code: 'length', minutes: 540, points: 40 }] };
  assert.equal(ranked.startReason.code === 'event-ends' ? ranked.startReason.eventTime : null, '2026-12-02T13:00:00Z');
  assert.equal(v02Reasons.length, 4);
});

test('engine v0.3: AbsenceEffect covers timed and confirmed all-day leave; defaults are unchanged', () => {
  const effect: AbsenceEffect = {
    eventId: IDS.jamie,
    calendarId: IDS.jamieWork,
    userId: IDS.jamie,
    kind: 'leave',
    allDay: true,
    start: '2026-12-15T00:00:00Z',
    end: '2026-12-16T00:00:00Z',
    status: 'applied',
    trusted: { start: '2026-12-15T00:00:00Z', end: '2026-12-16T00:00:00Z' },
    freed: [{ workEventId: IDS.sam, start: '2026-12-15T09:00:00Z', end: '2026-12-15T17:00:00Z', minutes: 480 }],
    freedMinutes: 480,
  };
  assert.equal(effect.freedMinutes, effect.freed.reduce((n, f) => n + f.minutes, 0));
  assert.deepEqual(ENGINE_DEFAULT_RULES, { wakeStart: '08:00', wakeEnd: '22:30', travelMinutes: 30, restAfterNightMinutes: 360, minWindowMinutes: 60, travelExemptPattern: 'remote|home' });
});
