import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessFor, canWriteEvents } from '../../src/domain/permissions';
import { buildDemoEvents, DEFAULT_CALENDARS, demoCoverage } from '../../src/data/demo';
import { segmentsForDay } from '../../src/domain/layout';
import { initialState, parseHash, reducer, type ImportBatch } from '../../src/state/store';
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

test('synthetic data is well-formed', () => {
  const events = buildDemoEvents(NOW);
  const ids = new Set<string>();
  for (const e of events) {
    assert.ok(e.end > e.start, `end follows start: ${e.title}`);
    assert.ok(!ids.has(e.id), `unique id ${e.id}`);
    ids.add(e.id);
    assert.ok(e.calendarId in DEFAULT_CALENDARS);
  }
  const until = demoCoverage(NOW).sam!;
  assert.ok(events.filter((e) => e.calendarId === 'sam-work' && e.type === 'shift').every((e) => e.start <= new Date(until.getTime() + 86_400_000)));
});

test('overlapping events get separate layout columns; overnight events are clipped per day', () => {
  const mk = (id: string, s: [number, number, number], e: [number, number, number]): CalEvent => ({
    id,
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

test('reducer: an import batch is applied atomically and undone exactly', () => {
  const s0 = initialState(NOW, '', true);
  const victim = s0.events.find((e) => e.calendarId === 'sam-work')!;
  const added: CalEvent = { ...victim, id: 'import-x-1', title: 'Imported', importBatchId: 'import-x' };
  const batch: ImportBatch = { id: 'import-x', calendarId: 'sam-work', added: [added], removed: [victim], at: NOW, undone: false, previousCoverage: s0.coverage };
  const s1 = reducer(s0, { type: 'applyImport', batch, coverageUntil: new Date(2026, 11, 20) });
  assert.ok(s1.events.some((e) => e.id === 'import-x-1'));
  assert.ok(!s1.events.some((e) => e.id === victim.id));
  assert.equal(s1.coverage.sam!.getDate(), 20);
  const s2 = reducer(s1, { type: 'undoImport', id: 'import-x' });
  assert.deepEqual(
    s2.events.map((e) => e.id).sort(),
    s0.events.map((e) => e.id).sort(),
  );
  assert.equal(s2.coverage.sam!.getTime(), s0.coverage.sam!.getTime());
});

test('reducer: delete offers an undo that restores the event', () => {
  const s0 = initialState(NOW, '', true);
  const id = s0.events[0]!.id;
  const s1 = reducer(s0, { type: 'deleteEvent', id });
  assert.ok(!s1.events.some((e) => e.id === id));
  const s2 = reducer(s1, s1.toast!.undo!);
  assert.ok(s2.events.some((e) => e.id === id));
});
