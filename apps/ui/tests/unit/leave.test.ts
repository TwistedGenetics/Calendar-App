// Leave on a work calendar (ISS-049, ISS-060): the editor's kind choice and the explicit
// "replaces my shifts" confirmation reach the real sync stack, and Together Time words a
// window cut short by leave from the window itself (or the engine's eventTime), not from the
// event's stored end.
import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, FreeWindow, WindowReason } from '@synclife/contracts';
import { IDS } from '@synclife/contracts/fixtures';
import { sequentialUuids } from '../../src/domain/ids';
import { describeReason, type TogetherSource } from '../../src/domain/together';
import { demoHouseholdIndex } from '../../src/model/household';
import type { EditorValues } from '../../src/model/mapping';
import { approvalDecisions, importCounts, planRestMarkers, reviewRows } from '../../src/domain/rota';
import { sampleRota } from '../../src/data/sampleRota';
import { templateFor } from '../../src/services/rota';
import { createHarness } from './harness';

const uuid = sequentialUuids('8100');
const values = (v: Partial<EditorValues>): EditorValues => ({ calendarId: 'jamie-work', title: 'Annual leave', allDay: true, date: '2026-12-16', start: '09:00', end: '17:00', location: '', notes: '', kind: 'leave', ...v });

test('ISS-049/060: timed and all-day leave are saved as leave; the confirmation is sent only when switched on, and can be cleared', async () => {
  const h = await createHarness();
  const timed = uuid();
  assert.deepEqual(await h.commands.saveEvent(values({ allDay: false, start: '13:00', end: '17:00', title: 'AL afternoon' }), timed), { ok: true });
  const t = h.backend().inspect.event(timed)!;
  assert.deepEqual([t.kind, t.timing, t.leaveCoversWork], ['leave', 'timed', undefined]);

  const day = uuid();
  assert.deepEqual(await h.commands.saveEvent(values({ leaveCoversWork: true }), day), { ok: true });
  const stored = h.backend().inspect.event(day)!;
  assert.deepEqual([stored.kind, stored.timing, stored.leaveCoversWork], ['leave', 'all-day', true], 'confirmed by the owner');

  const unconfirmed = uuid();
  assert.deepEqual(await h.commands.saveEvent(values({ date: '2026-12-17' }), unconfirmed), { ok: true });
  assert.equal(h.backend().inspect.event(unconfirmed)!.leaveCoversWork, undefined, 'never assumed');

  // Switching the confirmation off again clears the field (v0.3 clearable).
  const base = h.state.records[day]!;
  assert.deepEqual(await h.commands.saveEvent({ ...values({ leaveCoversWork: false }), eventId: day, base }, uuid()), { ok: true });
  assert.equal(h.backend().inspect.event(day)!.leaveCoversWork, undefined);
});

test('ISS-049: an office day cut short by leave is worded from the window, not the stored end; eventTime and absenceEventId win when the engine gives them', () => {
  const index = demoHouseholdIndex();
  const office = { id: 'office-1', title: 'Office', timing: 'timed', start: '2026-12-16T08:00:00Z', end: '2026-12-16T17:00:00Z', calendarId: IDS.jamieWork } as CalendarEvent;
  const leave = { id: 'leave-1', title: 'Annual leave', timing: 'timed', start: '2026-12-16T13:00:00Z', end: '2026-12-16T17:00:00Z', calendarId: IDS.jamieWork } as CalendarEvent;
  const source: TogetherSource = { records: { [office.id]: office, [leave.id]: leave }, calendars: [], index };
  const ends: WindowReason = { code: 'event-ends', eventId: office.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 30, restMinutes: 0 };
  const w = { start: '2026-12-16T13:30:00Z', end: '2026-12-16T22:30:00Z', minutes: 540, startReason: ends, endReason: { code: 'wake-end', at: '22:30' } } as FreeWindow;
  assert.equal(describeReason(ends, w, source), 'Jamie’s Office ends 13:00 (+30 min travel)', 'not "ends 17:00"');
  const withTime = { ...ends, eventTime: '2026-12-16T13:00:00Z' } as WindowReason;
  assert.equal(describeReason(withTime, w, source), 'Jamie’s Office ends 13:00 (+30 min travel)');
  const byLeave = { ...ends, eventTime: '2026-12-16T13:00:00Z', absenceEventId: leave.id } as WindowReason;
  assert.equal(describeReason(byLeave, w, source), 'Jamie’s Office ends 13:00 for Annual leave (+30 min travel)');
  const starts = { code: 'event-starts', eventId: office.id, calendarId: IDS.jamieWork, userId: IDS.jamie, travelMinutes: 30, eventTime: '2026-12-16T17:00:00Z', absenceEventId: leave.id } as WindowReason;
  const before = { start: '2026-12-16T06:30:00Z', end: '2026-12-16T16:30:00Z', minutes: 600, startReason: { code: 'wake-start', at: '06:30' }, endReason: starts } as FreeWindow;
  assert.equal(describeReason(starts, before, source), 'Jamie’s Office starts 17:00 after Annual leave (−30 min travel)');
  void NOW;
});

test('rota-004: leave confirmed in the rota review is written in the import’s one batch, and undo takes it away again', async () => {
  const h = await createHarness({ user: 'sam' });
  const template = templateFor(IDS.sam, 'Sam', 'Europe/London');
  const sample = sampleRota(NOW, 'second', 'Sam');
  const read = await h.controller.rota.extract({ kind: 'ocr', name: 'sample', document: sample.document }, template, { calendarId: IDS.samWork, now: '2026-12-01T10:30:00Z' });
  assert.ok(read.ok);
  const batch = read.value;
  const events = Object.values(h.state.records).filter((e) => !e.deletedAt);
  const proposal = h.controller.rota.compare(batch, events);
  const al = batch.shifts.find((s) => s.code.value === 'AL')!.draftId;
  const excluded = new Set([5, 8, 13].map((i) => batch.shifts[i]!.draftId));
  const rows = reviewRows(batch, proposal, events, { excluded, decisions: new Map(), coversWork: new Set([al]) });
  const decisions = approvalDecisions(rows, proposal);
  assert.deepEqual(decisions.leaveCoversWork, [al]);
  const r = await h.commands.importRota({ batch, proposal, decisions, markers: planRestMarkers(batch, rows, template, uuid, proposal), counts: importCounts(rows, proposal), calendarId: 'sam-work', coverageUntil: batch.dateRange!.end });
  assert.ok(r.ok);
  const leave = Object.values(h.state.records).find((e) => e.source?.importBatchId === batch.batchId && e.kind === 'leave')!;
  assert.deepEqual([leave.timing, h.backend().inspect.event(leave.id)!.leaveCoversWork], ['all-day', true], 'on the server, from the same batch');
  assert.equal(Object.values(h.state.records).filter((e) => e.source?.importBatchId === batch.batchId && e.leaveCoversWork).length, 1, 'only the confirmed day');
  await h.commands.undoImport(batch.batchId);
  assert.ok(h.backend().inspect.event(leave.id)!.deletedAt, 'undone with the import');
});
