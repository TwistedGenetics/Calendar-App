// ISS-031 / SL-DATA-001, UI path: undoing a rota import on the REAL demo sync stack
// (@synclife/sync in-process backend and client). Undo offline waits as pending and
// finishes on reconnect; a revision conflict says which entry changed and who changed
// it, and never overwrites; the toast says "back as it was" only when it is.
import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ok } from '@synclife/contracts';
import type { CalendarEvent, DraftBatch, EventQuery, Result } from '@synclife/contracts';
import { IDS } from '@synclife/contracts/fixtures';
import { sequentialUuids } from '../../src/domain/ids';
import { approvalDecisions, importCounts, planRestMarkers, reviewRows } from '../../src/domain/rota';
import { sampleRota } from '../../src/data/sampleRota';
import { templateFor } from '../../src/services/rota';
import { createDemoConnection, type DemoConnection } from '../../src/services/demoConnection';
import { entryName, undoConflicts, undoConflictText, undoDifferences, undoDifferenceText, undoWaitingText } from '../../src/model/importUndo';
import { buildHouseholdIndex } from '../../src/model/household';
import type { UiRepository } from '../../src/services/repositoryV2';
import { contentOf, createHarness } from './harness';

const uuid = sequentialUuids('7100');
type Harness = Awaited<ReturnType<typeof createHarness>>;

/** Sam's synthetic sample, read through the real rota adapter, answered, with the night of Sat 2 Jan removed by choice. */
async function samImport(h: Harness) {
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
  const rows = reviewRows(batch, proposal, events, { excluded: new Set<string>(), decisions: new Map([[batch.shifts[5]!.draftId, 'remove' as const]]) });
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

/** Gives the shift the import will remove a location and notes first (the SL-DATA-001 case). */
async function annotateVictim(h: Harness): Promise<string> {
  const { request } = await samImport(h);
  const victimId = request.decisions.removeCancelled[0]!;
  const v = h.state.records[victimId]!;
  const r = await h.controller.repo()!.updateEvent(victimId, { notes: 'Bring the ward badge', location: 'Ward 7' }, { operationId: uuid(), expectedRevision: v.revision });
  assert.ok(r.ok);
  await h.idle();
  assert.equal(h.state.records[victimId]!.notes, 'Bring the ward badge');
  return victimId;
}

const imported = (h: Harness, batchId: string) => h.state.events.filter((e) => e.importBatchId === batchId);

test('ISS-031: undo of an import that removed an entry brings back its notes and location (server and this device)', async () => {
  const h = await createHarness({ user: 'sam' });
  const victimId = await annotateVictim(h);
  const before = h.state.events.map(contentOf).sort();
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  assert.ok(h.state.records[victimId]!.deletedAt, 'removed by the import');
  await h.commands.undoImport(batch.batchId);
  const server = h.backend().inspect.event(victimId)!;
  assert.deepEqual([server.deletedAt, server.notes, server.location], [undefined, 'Bring the ward badge', 'Ward 7'], 'server copy');
  const cached = h.state.records[victimId]!;
  assert.deepEqual([cached.deletedAt, cached.notes, cached.location], [undefined, 'Bring the ward badge', 'Ward 7'], 'this device’s copy');
  assert.deepEqual(h.state.events.map(contentOf).sort(), before, 'calendar back as it was');
  assert.equal(h.state.toast?.message, 'Import undone. Your calendar is back as it was.');
});

/** The demo connection, with this device's listing of one event stripped of notes and location (a lossy cache). */
function lossyCache() {
  const holder: { demo: DemoConnection | null; strip: string | null } = { demo: null, strip: null };
  const createConnection = () => {
    const demo = createDemoConnection({ now: () => NOW, newId: sequentialUuids('d000') });
    holder.demo = demo;
    return ok({
      ...demo,
      async openRepository(): Promise<Result<UiRepository>> {
        const r = await demo.openRepository();
        if (!r.ok) return r;
        const repo = r.value;
        return ok(
          new Proxy(repo, {
            get(target, prop) {
              if (prop === 'listEvents') {
                return async (q: EventQuery) => {
                  const l = await target.listEvents(q);
                  if (!l.ok || !holder.strip) return l;
                  return ok(l.value.map((e: CalendarEvent) => (e.id === holder.strip ? (({ notes: _n, location: _l, ...rest }) => rest)(e) as CalendarEvent : e)));
                };
              }
              const v = (target as unknown as Record<string | symbol, unknown>)[prop];
              return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
            },
          }),
        );
      },
    });
  };
  return { holder, createConnection };
}

test('ISS-031: the toast never claims "back as it was" when an entry came back without its details', async () => {
  const { holder, createConnection } = lossyCache();
  const h = await createHarness({ user: 'sam', createConnection });
  const victimId = await annotateVictim(h);
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  holder.strip = victimId;
  await h.commands.undoImport(batch.batchId);
  assert.equal(h.state.imports[0]!.undone, true);
  assert.equal(h.state.toast?.tone, 'error');
  assert.match(h.state.toast!.message, /^Import undone, but not everything is back as it was: “.+” on Sat 2 Jan came back without its earlier location and notes\. Check it in your calendar\.$/);
  assert.doesNotMatch(h.state.toast!.message, /Bring the ward badge|Ward 7/, 'no event content in the message');
});

test('ISS-031: undo while offline waits as pending (nothing half-done) and finishes when back online, details included', async () => {
  const h = await createHarness({ user: 'sam' });
  const victimId = await annotateVictim(h);
  const before = h.state.events.map(contentOf).sort();
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  const count = imported(h, batch.batchId).length;
  await h.commands.setOnline(false);
  await h.commands.undoImport(batch.batchId);
  const waiting = h.state.imports[0]!;
  assert.deepEqual([waiting.undone, waiting.undoPending], [false, true]);
  assert.ok(waiting.undoOperationId, 'one operation ID kept for the retry');
  assert.equal(h.state.toast?.message, undoWaitingText(null));
  assert.equal(imported(h, batch.batchId).length, count, 'imported shifts stay until the undo really runs');
  assert.equal(h.backend().inspect.event(request.proposal.updates[0]!.existing.id)!.shiftCode, 'L', 'nothing was undone on the server yet');
  await h.commands.undoImport(batch.batchId);
  assert.equal(h.state.imports[0]!.undoOperationId, waiting.undoOperationId, 'asking again keeps the same operation');

  await h.commands.setOnline(true);
  const done = h.state.imports[0]!;
  assert.deepEqual([done.undone, done.undoPending], [true, false]);
  assert.deepEqual(h.state.events.map(contentOf).sort(), before, 'calendar back as it was');
  assert.equal(h.state.toast?.message, 'Import undone. Your calendar is back as it was.');
  const server = h.backend().inspect.event(victimId)!;
  assert.deepEqual([server.deletedAt, server.notes, server.location], [undefined, 'Bring the ward badge', 'Ward 7'], 'removed entry back with its details');
  await h.idle();
  assert.deepEqual([h.state.sync.status, h.state.sync.pendingOperations], ['online', 0]);
});

test('ISS-031: an offline edit to an imported shift stops the waiting undo, which explains instead of overwriting', async () => {
  const h = await createHarness({ user: 'sam' });
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  await h.commands.setOnline(false);
  await h.commands.undoImport(batch.batchId);
  assert.equal(h.state.imports[0]!.undoPending, true);
  const added = request.proposal.additions[0]!;
  const target = h.state.records[added.draft.id]!;
  const edit = await h.controller.repo()!.updateEvent(target.id, { notes: 'Swapped with Alex' }, { operationId: uuid(), expectedRevision: target.revision });
  assert.ok(edit.ok, 'offline edit queued');
  await h.commands.setOnline(true);
  const b = h.state.imports[0]!;
  assert.deepEqual([b.undone, b.undoPending], [false, false]);
  assert.equal(h.state.toast?.tone, 'error');
  assert.equal(
    h.state.toast?.message,
    `Nothing was undone: ${entryName(target)} was changed by you after the import, and undoing would overwrite that. Change it back first, or edit your calendar by hand.`,
  );
  const server = h.backend().inspect.event(target.id)!;
  assert.deepEqual([server.deletedAt, server.notes], [undefined, 'Swapped with Alex'], 'the edit is kept');
});

test('ISS-031: a change made on another device is named, with who made it; undo refuses and changes nothing', async () => {
  const h = await createHarness({ user: 'sam' });
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  const changed = h.state.records[request.proposal.additions[1]!.draft.id]!;
  const otherDevice = h.backend().auth.issueToken(IDS.sam);
  assert.ok(h.backend().deleteEvent(otherDevice, changed.id, { operationId: uuid(), expectedRevision: changed.revision }).ok);
  await h.idle();
  const serverBefore = h.backend().inspect.eventCount();
  await h.commands.undoImport(batch.batchId);
  assert.equal(h.state.imports[0]!.undone, false);
  assert.equal(h.state.toast?.message, `Nothing was undone: ${entryName(changed)} was deleted by you after the import, and undoing would overwrite that. Change it back first, or edit your calendar by hand.`);
  assert.equal(h.backend().inspect.eventCount(), serverBefore);
  assert.ok(h.backend().inspect.event(request.proposal.additions[0]!.draft.id) && !h.backend().inspect.event(request.proposal.additions[0]!.draft.id)!.deletedAt, 'the rest of the import is untouched');
});

test('ISS-031: an undo whose first answer was lost is recognised as done, and reported truthfully', async () => {
  const h = await createHarness({ user: 'sam' });
  const before = h.state.events.map(contentOf).sort();
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  // The undo reached the server but this device never heard back.
  const receipt = h.state.imports[0]!.receipt;
  assert.ok((await h.controller.rota.undo(receipt, h.controller.repo()!, { operationId: uuid() })).ok);
  await h.commands.undoImport(batch.batchId);
  assert.equal(h.state.imports[0]!.undone, true);
  assert.equal(h.state.toast?.message, 'Import undone. Your calendar is back as it was.');
  assert.deepEqual(h.state.events.map(contentOf).sort(), before);
});

// ---------------------------------------------------------------- wording (pure)

const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id: 'e1',
    householdId: IDS.household,
    calendarId: IDS.samWork,
    title: 'Late Shift',
    kind: 'shift',
    timing: 'timed',
    start: '2026-12-03T12:00:00Z',
    end: '2026-12-03T20:00:00Z',
    zone: 'Europe/London',
    revision: 1,
    createdBy: IDS.sam,
    updatedBy: IDS.sam,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    ...over,
  }) as CalendarEvent;

test('undoDifferences: created entries must be gone, removed or changed ones back with every field', () => {
  const was = ev({ notes: 'n', location: 'l' });
  assert.deepEqual(undoDifferences({ e1: was }, { e1: ev({ notes: 'n', location: 'l', revision: 4, updatedAt: '2026-12-02T00:00:00Z' }) }), [], 'revision and timestamps do not count');
  assert.deepEqual(undoDifferences({ e1: was }, { e1: ev({ revision: 4 }) })[0]!.fields, ['location', 'notes']);
  assert.equal(undoDifferences({ e1: was }, { e1: ev({ deletedAt: '2026-12-02T00:00:00Z' }) })[0]!.kind, 'missing');
  assert.equal(undoDifferences({ e1: null }, { e1: ev() })[0]!.kind, 'still-there');
  assert.deepEqual(undoDifferences({ e1: null }, { e1: ev({ deletedAt: '2026-12-02T00:00:00Z' }) }), []);
  assert.deepEqual(undoDifferences({ e1: null }, {}), []);
  assert.equal(
    undoDifferenceText(undoDifferences({ e1: was, e2: null }, { e1: ev({ start: '2026-12-03T13:00:00Z' }), e2: ev({ id: 'e2', title: 'Night Shift', start: '2026-12-04T20:00:00Z' }) })),
    'Import undone, but not everything is back as it was: “Late Shift” on Thu 3 Dec came back without its earlier times, location and notes; “Night Shift” on Fri 4 Dec is still in your calendar. Check them in your calendar.',
  );
});

test('undoConflicts and their wording: which entry, what happened, who did it', () => {
  const household = buildHouseholdIndex(
    { userId: IDS.sam, householdId: IDS.household, members: [{ userId: IDS.jamie, householdId: IDS.household, displayName: 'Jamie', initials: 'J' }, { userId: IDS.sam, householdId: IDS.household, displayName: 'Sam', initials: 'S' }] },
    [],
  );
  const receipt = {
    batchId: 'b1',
    calendarId: IDS.samWork,
    approvedBy: IDS.sam,
    applied: { batchId: 'b1', operations: [] },
    inverse: { batchId: 'u1', operations: [{ op: 'delete', id: 'e1', expectedRevision: 1 }, { op: 'restore', id: 'e2', expectedRevision: 2 }] },
  } as unknown as Parameters<typeof undoConflicts>[0];
  const records = { e1: ev({ revision: 2 }), e2: ev({ id: 'e2', title: 'Day Shift', start: '2026-12-05T08:00:00Z', revision: 2, deletedAt: '2026-12-02T00:00:00Z' }) };
  assert.deepEqual(undoConflicts(receipt, records, { code: 'conflict', message: 'x' }), [{ eventId: 'e1' }], 'worked out from the receipt when not reported');
  assert.deepEqual(undoConflicts(receipt, records, { code: 'conflict', message: 'x', current: { conflicts: [{ eventId: 'e2' }] } }), [{ eventId: 'e2' }], 'rota-import’s own list first');
  const byJamie = { e1: ev({ revision: 2, updatedBy: IDS.jamie }) };
  assert.equal(
    undoConflictText([{ eventId: 'e1' }], { receipt, before: {} }, byJamie, household),
    'Nothing was undone: “Late Shift” on Thu 3 Dec was changed by Jamie after the import, and undoing would overwrite that. Change it back first, or edit your calendar by hand.',
  );
  assert.match(undoConflictText([{ eventId: 'e1' }, { eventId: 'e2' }], { receipt, before: {} }, records, household), /^Nothing was undone: 2 entries changed after the import \(“Late Shift” on Thu 3 Dec, changed by you; “Day Shift” on Sat 5 Dec, deleted by you\)/);
  assert.equal(undoWaitingText('calendar.example.org'), 'Undo is waiting: can’t reach calendar.example.org. The import will be undone in one step when it can be reached; until then its shifts stay in your calendar.');
});

test('ISS-031: undo of an import that changed an entry brings back its notes and location', async () => {
  const h = await createHarness({ user: 'sam' });
  const first = await samImport(h);
  const changedId = first.request.proposal.updates[0]!.existing.id;
  const was = h.state.records[changedId]!;
  assert.ok((await h.controller.repo()!.updateEvent(changedId, { notes: 'Covering for Alex', location: 'Ward 3' }, { operationId: uuid(), expectedRevision: was.revision })).ok);
  await h.idle();
  const before = h.state.events.map(contentOf).sort();
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  await h.commands.undoImport(batch.batchId);
  const server = h.backend().inspect.event(changedId)!;
  assert.deepEqual([server.notes, server.location, server.shiftCode], ['Covering for Alex', 'Ward 3', was.shiftCode], 'server copy');
  assert.deepEqual(h.state.events.map(contentOf).sort(), before, 'this device: back as it was');
  assert.equal(h.state.toast?.message, 'Import undone. Your calendar is back as it was.');
});

// Waits for Stream C (ISS-031: restore keeps every field in the server, cache AND offline queue).
// Today contract v0.2 rule 2 refuses restoreEvent while offline, so the toast's Undo says
// "You're offline ... Nothing was restored." Enable at integration once C's fix lands.
test.todo('ISS-031 (waits for Stream C): undoing a delete while offline queues the restore as pending and brings back notes and location', async () => {
  const h = await createHarness();
  const id = uuid();
  const saved = await h.commands.saveEvent(
    { calendarId: 'family', title: 'Parents evening', allDay: false, date: '2026-12-09', start: '18:00', end: '19:00', location: 'School hall', notes: 'Bring the reading log' },
    id,
  );
  assert.deepEqual(saved, { ok: true });
  const view = h.state.events.find((e) => e.eventId === id)!;
  await h.commands.deleteEvent(view.id);
  const undo = h.state.toast!.undo!;
  await h.commands.setOnline(false);
  await h.commands.undo(undo);
  assert.equal(h.state.sync.pendingOperations, 1, 'the restore waits in the queue');
  const local = h.state.records[id]!;
  assert.deepEqual([local.deletedAt, local.notes, local.location], [undefined, 'Bring the reading log', 'School hall'], 'shown back, whole, straight away');
  await h.commands.setOnline(true);
  const server = h.backend().inspect.event(id)!;
  assert.deepEqual([server.deletedAt, server.notes, server.location], [undefined, 'Bring the reading log', 'School hall']);
});
