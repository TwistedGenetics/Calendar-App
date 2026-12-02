import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCalendarEvent } from '@synclife/contracts';
import { CALENDARS, IDS, MEMBERS } from '@synclife/contracts/fixtures';
import { accessFor, canWriteEvents } from '../../src/domain/permissions';
import { DEFAULT_CALENDARS, demoCoverage } from '../../src/data/demo';
import { buildSeedEvents } from '../../src/data/seed';
import { createFixtureSeed, createMemoryBackend } from '@synclife/sync';
import { HOUSEHOLD } from '@synclife/contracts/fixtures';
import { segmentsForDay } from '../../src/domain/layout';
import { addDays, parseDateKey } from '../../src/domain/dates';
import { demoHouseholdIndex } from '../../src/model/household';
import { toViewEvents } from '../../src/model/mapping';
import { engine } from '../../src/services/engine';
import { initialState, parseHash, reducer } from '../../src/state/store';
import type { CalEvent } from '../../src/domain/types';

test('permission matrix: owner / view only / both can edit Family', () => {
  const c = DEFAULT_CALENDARS;
  assert.equal(accessFor(c['jamie-work'], 'jamie'), 'owner');
  assert.equal(accessFor(c['jamie-work'], 'sam'), 'viewer');
  assert.equal(accessFor(c['sam-work'], 'sam'), 'owner');
  assert.equal(accessFor(c['sam-work'], 'jamie'), 'viewer');
  assert.equal(accessFor(c.family, 'jamie'), 'editor');
  assert.equal(accessFor(c.family, 'sam'), 'editor');
  assert.equal(canWriteEvents(c['sam-work'], 'jamie'), false);
});

test('synthetic data is well-formed contract data', () => {
  const seed = buildSeedEvents(NOW);
  for (const e of seed) assert.ok(parseCalendarEvent(e).ok, `valid contract event: ${e.title}`);
  const events = toViewEvents(seed, demoHouseholdIndex(), NOW, engine);
  assert.equal(events.length, seed.length);
  const ids = new Set<string>();
  for (const e of events) {
    assert.ok(e.end > e.start, `end follows start: ${e.title}`);
    assert.ok(!ids.has(e.id), `unique id ${e.id}`);
    ids.add(e.id);
    assert.ok(e.calendarId in DEFAULT_CALENDARS);
    assert.equal(e.revision, 1);
  }
  const until = addDays(parseDateKey(demoCoverage(NOW).sam!)!, 1);
  assert.ok(events.filter((e) => e.calendarId === 'sam-work' && e.type === 'shift').every((e) => e.start <= until));
  const backendSeed = createFixtureSeed();
  backendSeed.events = [...backendSeed.events.filter((e) => e.householdId !== HOUSEHOLD.id), ...seed];
  const backend = createMemoryBackend({ seed: backendSeed });
  assert.equal(backend.inspect.eventCount(HOUSEHOLD.id), seed.length, 'the sync backend accepts every demo event');
});

test('overlapping events get separate layout columns; overnight events are clipped per day', () => {
  const mk = (id: string, s: [number, number, number], e: [number, number, number]): CalEvent => ({
    id,
    eventId: id,
    revision: 1,
    calendarId: 'family',
    title: id,
    type: 'social',
    start: new Date(2026, 11, s[0], s[1], s[2]),
    end: new Date(2026, 11, e[0], e[1], e[2]),
    authorId: 'jamie',
  });
  const segs = segmentsForDay([mk('a', [1, 9, 0], [1, 17, 0]), mk('b', [1, 10, 0], [1, 11, 0]), mk('c', [1, 18, 0], [1, 19, 0])], new Date(2026, 11, 1));
  const byId = Object.fromEntries(segs.map((s) => [s.event.id, s]));
  assert.equal(byId.a!.col, 0);
  assert.equal(byId.b!.col, 1);
  assert.equal(byId.c!.col, 0);
  const night = segmentsForDay([mk('n', [1, 21, 0], [2, 7, 30])], new Date(2026, 11, 2))[0]!;
  assert.equal(night.top, 0);
  assert.equal(night.bottom, 450);
  assert.equal(night.continuesBefore, true);
});

test('reducer: navigation steps by view and hash routes parse', () => {
  let s = initialState(NOW, '#/calendar/week', true);
  assert.equal(s.view, 'week');
  s = reducer(s, { type: 'step', dir: 1 });
  assert.equal(s.cursor.getDate(), 8);
  s = reducer(s, { type: 'setView', view: 'month' });
  s = reducer(s, { type: 'step', dir: 1 });
  assert.equal(s.cursor.getMonth(), 0);
  assert.deepEqual(parseHash('#/rota'), { route: 'rota', view: undefined });
});

test('reducer: authoritative changes replace records; stale write results are ignored; tombstones leave the view', () => {
  const seed = buildSeedEvents(NOW);
  let s = initialState(NOW, '', true);
  s = reducer(s, {
    type: 'loaded',
    session: { userId: IDS.jamie, householdId: IDS.household, members: MEMBERS },
    calendars: CALENDARS,
    events: seed,
    sync: { status: 'online', pendingOperations: 0, conflicts: [] },
  });
  assert.equal(s.loading, false);
  assert.equal(s.events.length, seed.length);
  const target = seed.find((e) => e.title === 'BBQ')!;
  const v2 = { ...target, title: 'BBQ (moved)', revision: 2 };
  s = reducer(s, { type: 'writeResult', events: [v2] });
  assert.equal(s.events.find((e) => e.eventId === target.id)!.title, 'BBQ (moved)');
  s = reducer(s, { type: 'writeResult', events: [target] });
  assert.equal(s.records[target.id]!.revision, 2, 'an older write result never replaces a newer record');
  s = reducer(s, { type: 'changes', events: [{ ...v2, revision: 3, deletedAt: '2026-12-01T10:30:00Z' }], calendars: [] });
  assert.ok(!s.events.some((e) => e.eventId === target.id), 'tombstone removed from the view');
  assert.ok(s.records[target.id]!.deletedAt, 'but kept as a record');
});
