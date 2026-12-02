import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDS } from '@synclife/contracts/fixtures';
import { sequentialUuids } from '../../src/domain/ids';
import type { DraftBatch } from '@synclife/contracts';
import { approvalDecisions, emptyChoices, importCounts, planRestMarkers, reviewRows, type RowChoices } from '../../src/domain/rota';
import { sampleRota } from '../../src/data/sampleRota';
import { templateFor } from '../../src/services/rota';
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

/** Reads Sam's synthetic sample through the controller's real rota adapter and answers its questions. */
async function samImport(h: Awaited<ReturnType<typeof createHarness>>, choices?: (b: DraftBatch) => RowChoices) {
  const template = templateFor(IDS.sam, 'Sam', 'Europe/London');
  const sample = sampleRota(NOW, 'second', 'Sam');
  const read = await h.controller.rota.extract({ kind: 'ocr', name: 'sample', document: sample.document }, template, { calendarId: IDS.samWork, now: '2026-12-01T10:30:00Z' });
  assert.ok(read.ok);
  let batch = (read as { ok: true; value: DraftBatch }).value;
  for (const [i, change] of [
    [8, { end: '16:00' }],
    [13, { code: 'N' }],
  ] as const) batch = (h.controller.rota.reviseDraft(batch, batch.shifts[i]!.draftId, change) as { ok: true; value: DraftBatch }).value;
  const events = Object.values(h.state.records).filter((e) => !e.deletedAt);
  const proposal = h.controller.rota.compare(batch, events);
  const picked = choices?.(batch) ?? { excluded: new Set<string>(), decisions: new Map([[batch.shifts[5]!.draftId, 'remove' as const]]) };
  const rows = reviewRows(batch, proposal, events, picked);
  return {
    batch,
    request: {
      batch,
      proposal,
      decisions: approvalDecisions(rows, proposal),
      markers: planRestMarkers(batch, rows, template, uuid, proposal),
      counts: importCounts(rows, proposal),
      calendarId: 'sam-work' as const,
      coverageUntil: batch.dateRange!.end,
    },
  };
}

test('rota import goes through rota-import approve() as ONE atomic batch, and its undo puts the calendar back', async () => {
  const h = await createHarness({ user: 'sam' });
  const before = h.state.events.map(contentOf).sort();
  const coverageBefore = h.state.coverage;
  const { batch, request } = await samImport(h);
  const r = await h.commands.importRota(request);
  assert.ok(r.ok, r.ok ? '' : r.error.message);
  if (!r.ok) return;
  assert.deepEqual([request.counts.added, request.counts.changed, request.counts.removed], [11, 1, 1]);
  const imported = h.state.events.filter((e) => e.importBatchId === batch.batchId);
  assert.equal(imported.length, 13, '6 new shifts + Tue 29 Dec changed in place (now stamped with this import) + 1 leave day + 5 rest-day markers (Sat 2 Jan replaced by OFF)');
  assert.ok(imported.filter((e) => e.type === 'rest').every((e) => e.allDay && e.shiftCode === 'OFF'), 'markers use the v0.2 rest kind');
  assert.equal(h.state.events.filter((e) => e.calendarId === 'sam-work' && e.start.toISOString().startsWith('2027-01-02') && e.type === 'shift').length, 0, 'the night was removed by choice');
  const stored = h.backend().inspect.event(request.proposal.updates[0]!.existing.id)!;
  assert.deepEqual([stored.shiftCode, stored.revision], ['L', 2], 'Tue 29 Dec changed in place, revision checked');
  assert.equal(h.state.coverage.sam, '2027-01-10', 'rota coverage extended to the end of the import');
  const receipt = h.state.imports[0]!.receipt;
  assert.equal(receipt.applied.operations.length, 6 + 1 + 1 + 1 + 5, 'creates, update, delete and markers in one batch');
  // SL-DATA-001: a removed event is undone by restore + a full-content update (two inverse operations).
  const deletes = receipt.applied.operations.filter((op) => op.op === 'delete').length;
  assert.equal(receipt.inverse.operations.length, receipt.applied.operations.length + deletes);

  await h.commands.undoImport(batch.batchId);
  assert.deepEqual(h.state.events.map(contentOf).sort(), before, 'calendar content is back as it was');
  assert.equal(h.state.events.filter((e) => e.importBatchId === batch.batchId).length, 0);
  assert.deepEqual(h.state.coverage, coverageBefore);
  assert.equal(h.state.imports[0]!.undone, true);
  assert.equal(h.state.toast?.message, 'Import undone. Your calendar is back as it was.');
});

test('SCENARIOS.duplicateImport: importing the same rota again proposes nothing new', async () => {
  const h = await createHarness({ user: 'sam' });
  const first = await samImport(h);
  assert.ok((await h.commands.importRota(first.request)).ok);
  await h.idle();
  const again = await samImport(h, () => emptyChoices());
  assert.equal(again.request.proposal.additions.length + again.request.proposal.updates.length, 0, 'all shifts are duplicates');
  assert.equal(again.request.markers.creates.length, 0, 'rest days already marked');
  assert.equal(again.request.counts.added + again.request.counts.changed + again.request.counts.removed, 0);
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
  const { request } = await samImport(h);
  const r = await h.commands.importRota(request);
  assert.equal(r.ok ? 'ok' : r.error.code, 'offline', 'rota imports need a connection (contract v0.2 rule 2)');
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

test('calendar rename goes through RepositoryAdapterV2.updateCalendar: owners only, online only, and it syncs to the partner', async () => {
  const h = await createHarness();
  const repo = h.controller.repo()!;
  assert.equal(repo.supports.calendarUpdates, true, '@synclife/sync provides updateCalendar');
  assert.equal(await h.commands.renameCalendar('jamie-work', '  Jamie Office  '), true);
  assert.equal(h.state.calendars['jamie-work'].name, 'Jamie Office', 'trimmed and stored');
  assert.equal(await h.commands.renameCalendar('sam-work', 'Not mine'), false, 'Jamie cannot rename Sam’s calendar');
  assert.equal(h.state.calendars['sam-work'].name, 'Sam Work');
  assert.equal(h.state.toast?.tone, 'error');
  await h.commands.setOnline(false);
  assert.equal(await h.commands.renameCalendar('family', 'Home'), false, 'renaming needs the server');
  assert.equal(h.state.calendars.family.name, 'Family');
  await h.commands.setOnline(true);
  await h.commands.viewAs('sam');
  assert.equal(h.state.calendars['jamie-work'].name, 'Jamie Office', 'Sam’s device sees the new name');
  h.dispatch({ type: 'setCalendarColour', id: 'family', colour: '#e2a336' });
  await h.commands.resetDemo();
  assert.equal(h.state.calendars.family.colour, '#32B99B', 'reset restores default colours');
  assert.equal(h.state.calendars['jamie-work'].name, 'Jamie Work', 'reset restores the seeded names');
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
