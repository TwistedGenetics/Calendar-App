import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDS } from '@synclife/contracts/fixtures';
import { demoAnchor } from '../../src/data/demo';
import { dateKey } from '../../src/domain/dates';
import { sequentialUuids } from '../../src/domain/ids';
import { planImport, recognitionFingerprint, sampleRecognition } from '../../src/domain/rota';
import type { EditorValues } from '../../src/model/mapping';
import { contentOf, createHarness } from './harness';

const uuid = sequentialUuids('f000');
const values = (v: Partial<EditorValues> = {}): EditorValues => ({
  calendarId: 'family',
  title: 'Dinner test',
  allDay: false,
  date: '2026-12-05',
  start: '19:00',
  end: '21:00',
  location: '',
  notes: '',
  ...v,
});

test('connect loads calendars and events from the adapter for the signed-in user', async () => {
  const h = await createHarness();
  assert.equal(h.state.loading, false);
  assert.equal(h.state.household.actingUserId, IDS.jamie);
  assert.equal(h.state.calendars['sam-work'].contractId, IDS.samWork);
  assert.equal(h.state.events.length, 82);
  assert.ok(h.state.events.every((e) => h.state.records[e.eventId]?.revision === e.revision));
  await h.commands.viewAs('sam');
  assert.equal(h.state.household.actingUserId, IDS.sam);
  assert.equal(h.state.currentUser, 'sam', 'the presentation slot follows the signed-in member');
  assert.equal(h.state.events.length, 82, 'same household data for both partners');
  assert.equal(h.state.account.status, 'ready');
  assert.equal(h.state.account.demoHousehold, true);
});

test('new event: created through the adapter with a client UUID, operation ID and confirmation', async () => {
  const h = await createHarness();
  const id = uuid();
  const outcome = await h.commands.saveEvent(values({ location: '  Bella Cucina ' }), id);
  assert.deepEqual(outcome, { ok: true });
  const stored = h.backend().inspect.event(id);
  assert.ok(stored, 'stored by the sync server');
  assert.equal(stored.revision, 1);
  assert.equal(stored.createdBy, IDS.jamie);
  assert.equal(stored.location, 'Bella Cucina');
  assert.deepEqual(stored.timing === 'timed' && [stored.start, stored.end], ['2026-12-05T19:00:00Z', '2026-12-05T21:00:00Z']);
  assert.ok(h.state.events.some((e) => e.eventId === id && e.title === 'Dinner test'));
  assert.equal(h.state.toast?.message, 'Added “Dinner test” in Family');
  assert.equal(h.state.dialog, null);
});

test('edit sends only the changed fields with the expected revision; overnight and all-day are explicit', async () => {
  const h = await createHarness();
  const cinema = h.state.events.find((e) => e.title === 'Cinema' && e.start.getMonth() === 11)!;
  const edit = values({ eventId: cinema.eventId, title: cinema.title, date: '2026-12-06', start: '19:30', end: '01:00', location: cinema.location ?? '' });
  assert.deepEqual(await h.commands.saveEvent(edit, uuid()), { ok: true });
  const after = h.state.records[cinema.eventId]!;
  assert.equal(after.revision, 2);
  assert.equal(after.timing === 'timed' && after.end, '2026-12-07T01:00:00Z', 'earlier end time means the next day');
  assert.equal(h.state.toast?.message, 'Updated “Cinema” in Family');
  assert.deepEqual(await h.commands.saveEvent({ ...edit }, uuid()), { ok: true });
  assert.equal(h.state.records[cinema.eventId]!.revision, 2, 'no write when nothing changed');
  assert.match(h.state.toast!.message, /^No changes/);
  await h.commands.saveEvent({ ...edit, allDay: true }, uuid());
  const allDay = h.state.records[cinema.eventId]!;
  assert.deepEqual(allDay.timing === 'all-day' && [allDay.startDate, allDay.endDate, allDay.revision], ['2026-12-06', '2026-12-07', 3]);
});

test('typed errors are surfaced: DST gap and overlap, unauthorised calendar', async () => {
  const h = await createHarness();
  const gap = await h.commands.saveEvent(values({ date: '2027-03-28', start: '01:30', end: '03:00' }), uuid());
  assert.equal(gap.ok, false);
  if (!gap.ok) {
    assert.equal(gap.code, 'invalid');
    assert.match(gap.fieldErrors.start!, /doesn’t exist on this date because the clocks go forward/);
  }
  const fallBack = await h.commands.saveEvent(values({ date: '2026-10-25', start: '01:30', end: '03:00' }), uuid());
  assert.ok(!fallBack.ok && /happens twice/.test(fallBack.fieldErrors.start!));
  const denied = await h.commands.saveEvent(values({ calendarId: 'sam-work' }), uuid());
  assert.ok(!denied.ok);
  if (!denied.ok) {
    assert.equal(denied.code, 'unauthorized');
    assert.equal(denied.message, 'You don’t have permission to do that. Nothing was saved.');
  }
  assert.equal(h.state.events.length, 82, 'nothing was written');
});

test('a partner’s change made while the editor is open is a conflict, never overwritten; "keep mine" merges only my edits', async () => {
  const h = await createHarness();
  const cinema = h.state.events.find((e) => e.title === 'Cinema' && e.start.getMonth() === 11)!;
  const opened = h.state.records[cinema.eventId]!; // what the editor shows (revision 1)
  const theirs = await h.demo().demo.asPartner((sam) => sam.updateEvent(cinema.eventId, { location: 'Odeon' }, { operationId: uuid(), expectedRevision: 1 }));
  assert.ok(theirs.ok && theirs.value.ok);
  await h.idle();
  assert.equal(h.state.records[cinema.eventId]!.location, 'Odeon', 'realtime sync already delivered Sam’s change');
  // Jamie only adds a note; the form still shows the old location.
  const form = values({ eventId: cinema.eventId, base: opened, title: cinema.title, date: '2026-12-06', start: '19:00', end: '22:00', location: 'Picturehouse', notes: 'Bring dessert' });
  const outcome = await h.commands.saveEvent(form, uuid());
  assert.ok(!outcome.ok && outcome.conflict, 'stale base revision -> conflict');
  assert.equal(h.state.dialog?.kind, 'conflict');
  if (h.state.dialog?.kind !== 'conflict') return;
  assert.deepEqual(h.state.dialog.conflict.local, { kind: 'update', patch: { notes: 'Bring dessert' } }, 'only the field Jamie changed');
  assert.equal(h.state.dialog.conflict.remote.location, 'Odeon');
  await h.commands.resolveConflict(h.state.dialog.conflict, 'local');
  const stored = h.backend().inspect.event(cinema.eventId)!;
  assert.deepEqual([stored.revision, stored.location, stored.notes], [3, 'Odeon', 'Bring dessert'], 'both changes kept');
  assert.equal(h.state.dialog, null);
  assert.equal(h.state.sync.conflicts.length, 0);
  assert.equal(h.state.toast?.message, 'Kept your version.');
});

test('delete is a soft delete through the adapter, with an undo that restores the same event (exact undo)', async () => {
  const h = await createHarness();
  const victim = h.state.events.find((e) => e.title === 'BBQ')!;
  await h.commands.deleteEvent(victim.id);
  assert.ok(!h.state.events.some((e) => e.id === victim.id));
  assert.ok(h.state.records[victim.eventId]!.deletedAt, 'tombstone kept for sync');
  assert.ok(h.backend().inspect.event(victim.eventId)!.deletedAt, 'deleted on the server');
  assert.equal(h.state.toast?.message, 'Deleted “BBQ”');
  assert.equal(h.state.toast?.undo?.kind, 'restore');
  await h.commands.undo(h.state.toast!.undo!);
  const back = h.state.events.filter((e) => e.title === 'BBQ');
  assert.equal(back.length, 1);
  assert.equal(back[0]!.eventId, victim.eventId, 'restored under the same event ID, not a copy');
  assert.equal(contentOf(back[0]!), contentOf(victim), 'same content');
  const stored = h.backend().inspect.event(victim.eventId)!;
  assert.deepEqual([stored.deletedAt, stored.revision], [undefined, 3], 'restore is a revision-checked write');
  assert.equal(h.state.toast?.message, 'Restored “BBQ”');
});

test('rota import is one atomic batch and its undo puts the calendar back exactly', async () => {
  const h = await createHarness({ user: 'sam' });
  const before = h.state.events.map(contentOf).sort();
  const coverageBefore = h.state.coverage;
  const rec = sampleRecognition(demoAnchor(NOW), 'sam', 'Sam', 'sample', true);
  rec.rows[8]!.end = { value: 16 * 60, confidence: 'high' };
  rec.rows[13]!.code = { value: 'N', confidence: 'high' };
  rec.rows[13]!.start = { value: 22 * 60, confidence: 'high' };
  rec.rows[13]!.end = { value: 6 * 60, confidence: 'high' };
  rec.rows[5]!.decision = 'remove';
  const batchId = uuid();
  const plan = planImport(rec, h.state.events, {
    calendarId: 'sam-work',
    calendarUuid: IDS.samWork,
    batchId,
    sourceFingerprint: recognitionFingerprint(rec),
    zone: 'Europe/London',
    newId: uuid,
  });
  const r = await h.commands.applyImport({ plan, batchId, calendarId: 'sam-work', coverageUntil: dateKey(rec.dateRange.end) });
  assert.ok(r.ok);
  // 7 shifts + 4 rest days + 1 leave day added; Tue 29 Dec changed; Sat 2 Jan's night removed (by choice) and marked OFF.
  assert.deepEqual(plan.counts, { added: 11, changed: 1, removed: 1, skipped: 1 });
  assert.equal(h.state.coverage.sam, '2027-01-10', 'rota coverage extended to the end of the import');
  assert.equal(h.state.events.filter((e) => e.importBatchId === batchId).length, 13, '11 added + 1 OFF marker + 1 changed');
  assert.equal(h.state.imports[0]!.inverse.operations.length, 14);

  await h.commands.undoImport(batchId);
  assert.deepEqual(h.state.events.map(contentOf).sort(), before, 'calendar content is back as it was');
  assert.equal(h.state.events.filter((e) => e.importBatchId === batchId).length, 0);
  assert.deepEqual(h.state.coverage, coverageBefore);
  assert.equal(h.state.imports[0]!.undone, true);
  assert.equal(h.state.toast?.message, 'Import undone. Your calendar is back as it was.');
});

test('offline: single edits queue and show as pending; imports are refused with an offline error', async () => {
  const h = await createHarness({ user: 'sam' });
  await h.commands.setOnline(false);
  assert.equal(h.state.sync.status, 'offline');
  const id = uuid();
  assert.deepEqual(await h.commands.saveEvent(values({ title: 'Offline plan' }), id), { ok: true });
  assert.equal(h.state.sync.pendingOperations, 1);
  assert.ok(h.state.events.some((e) => e.eventId === id), 'visible straight away');
  assert.equal(h.backend().inspect.event(id), undefined, 'not on the server yet');
  const rec = sampleRecognition(demoAnchor(NOW), 'sam', 'Sam', 'sample', true);
  rec.rows.forEach((row) => (row.include = row.code.value === 'AL'));
  const batchId = uuid();
  const plan = planImport(rec, h.state.events, { calendarId: 'sam-work', calendarUuid: IDS.samWork, batchId, sourceFingerprint: 'fp-test-0001', zone: 'Europe/London', newId: uuid });
  const r = await h.commands.applyImport({ plan, batchId, calendarId: 'sam-work', coverageUntil: null });
  assert.equal(r.ok ? 'ok' : r.error.code, 'offline');
  await h.commands.setOnline(true);
  assert.deepEqual([h.state.sync.status, h.state.sync.pendingOperations], ['online', 0]);
  assert.ok(h.backend().inspect.event(id), 'replayed on reconnect');
});

test('Simulate conflict (Settings > Prototype) opens the dialog with both revisions; "keep theirs" discards mine', async () => {
  const h = await createHarness();
  await h.commands.simulateConflict();
  assert.equal(h.state.dialog?.kind, 'conflict');
  if (h.state.dialog?.kind !== 'conflict') return;
  const c = h.state.dialog.conflict;
  assert.equal(c.remote.updatedBy, IDS.sam);
  assert.equal(c.remote.title, 'Cinema', 'the next upcoming family event');
  assert.equal(c.local.kind, 'update');
  assert.deepEqual(c.local.kind === 'update' && c.local.patch.notes, 'Bring dessert (edited on this device).');
  assert.equal(h.state.sync.conflicts.length, 1, 'recorded by sync and shown in the status until resolved');
  await h.commands.resolveConflict(c, 'remote');
  assert.equal(h.state.dialog, null);
  assert.equal(h.state.sync.conflicts.length, 0);
  assert.equal(h.state.toast?.message, 'Kept Sam’s version.');
  const stored = h.backend().inspect.event(c.eventId)!;
  assert.ok(stored.notes === undefined && stored.revision === 2, 'my queued edit was never written');
});

test('calendar rename goes through RepositoryAdapterV2.updateCalendar; until sync provides it, nothing changes and the user is told', async () => {
  const h = await createHarness();
  const repo = h.controller.repo()!;
  assert.equal(repo.supports.calendarUpdates, false, 'today’s @synclife/sync client has no updateCalendar (Stream C is adding it)');
  assert.equal(await h.commands.renameCalendar('jamie-work', '  Jamie Office  '), false);
  assert.equal(h.state.calendars['jamie-work'].name, 'Jamie Work');
  assert.equal(h.state.toast?.tone, 'error');
  assert.match(h.state.toast!.message, /isn’t available with this connection yet/);
  h.dispatch({ type: 'setCalendarColour', id: 'family', colour: '#e2a336' });
  await h.commands.resetDemo();
  assert.equal(h.state.calendars.family.colour, '#32B99B', 'reset restores default colours');
  assert.equal(h.state.account.status, 'ready', 'reset signs in to a fresh demo household');
});

test('each demo user is a separate device: switching back to an offline device loads its local data and queue', async () => {
  const h = await createHarness();
  await h.commands.setOnline(false);
  const id = uuid();
  await h.commands.saveEvent(values({ title: 'Queued on Jamie’s device' }), id);
  await h.commands.viewAs('sam');
  assert.equal(h.state.sync.status, 'online', 'Sam’s device is online');
  assert.ok(!h.state.events.some((e) => e.eventId === id), 'Sam cannot see an edit that has not synced');
  await h.commands.viewAs('jamie');
  assert.equal(h.state.loading, false);
  assert.equal(h.state.toast?.tone, undefined, 'no load error while offline');
  assert.deepEqual([h.state.sync.status, h.state.sync.pendingOperations], ['offline', 1]);
  assert.ok(h.state.events.some((e) => e.eventId === id), 'local change still shown');
  await h.commands.setOnline(true);
  assert.ok(h.backend().inspect.event(id), 'replayed from Jamie’s device');
});
