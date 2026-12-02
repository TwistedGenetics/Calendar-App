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
import { entryName, importUndoExpired, importUndoExpiredText, importUndoUntil, importUndoUntilText, undoConflicts, undoConflictText, undoDifferences, undoDifferenceText, undoWaitingText } from '../../src/model/importUndo';
import { buildHouseholdIndex } from '../../src/model/household';
import type { UiRepository } from '../../src/services/repositoryV2';
import { toInstant } from '../../src/domain/zoned';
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
  assert.ok((await h.controller.rota.undo(receipt, h.controller.repo()!, { operationId: uuid(), now: toInstant(NOW) })).ok);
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

// ISS-031 with sync-004 (contract v0.3 rule 2): an offline restore is applied here, queued and synced later.
test('ISS-031: undoing a delete while offline queues the restore as pending and brings back notes and location', async () => {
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
  assert.equal(h.state.toast?.message, 'Restored “Parents evening” on this device. It syncs when you’re back online.');
  const local = h.state.records[id]!;
  assert.deepEqual([local.deletedAt, local.notes, local.location], [undefined, 'Bring the reading log', 'School hall'], 'shown back, whole, straight away');
  await h.commands.setOnline(true);
  const server = h.backend().inspect.event(id)!;
  assert.deepEqual([server.deletedAt, server.notes, server.location], [undefined, 'Bring the reading log', 'School hall']);
});

test('ISS-031 / sync-004: a queued restore that meets a newer revision becomes a restore conflict, explained, never overwritten', async () => {
  const h = await createHarness();
  const id = uuid();
  assert.deepEqual(
    await h.commands.saveEvent({ calendarId: 'family', title: 'School play', allDay: false, date: '2026-12-10', start: '18:00', end: '19:30', location: 'Hall', notes: '' }, id),
    { ok: true },
  );
  const view = h.state.events.find((e) => e.eventId === id)!;
  await h.commands.deleteEvent(view.id);
  const undo = h.state.toast!.undo!;
  await h.commands.setOnline(false);
  await h.commands.undo(undo);
  assert.equal(h.state.sync.pendingOperations, 1);
  // Meanwhile Sam, on another device, brings it back and moves it.
  const sam = await h.demo().demo.asPartner(async (partner) => {
    const tomb = await partner.listEvents({ window: { start: '2026-12-01T00:00:00Z', end: '2026-12-31T00:00:00Z' }, includeDeleted: true });
    const t = tomb.ok ? tomb.value.find((e) => e.id === id)! : null;
    const back = await partner.restoreEvent(id, { operationId: uuid(), expectedRevision: t!.revision });
    if (!back.ok) return back;
    return partner.updateEvent(id, { title: 'School play (moved)' }, { operationId: uuid(), expectedRevision: back.value.revision });
  });
  assert.ok(sam.ok && sam.value.ok, 'the partner changed it');
  await h.commands.setOnline(true);
  const conflict = h.state.sync.conflicts.find((c) => c.eventId === id);
  assert.ok(conflict && conflict.local.kind === 'restore', 'recorded as a restore conflict');
  assert.equal(h.state.dialog?.kind, 'conflict', 'the conflict is shown');
  assert.equal(h.backend().inspect.event(id)!.title, 'School play (moved)', 'nothing overwritten');
  await h.commands.resolveConflict(conflict!, 'remote');
  assert.equal(h.state.sync.conflicts.length, 0);
  assert.equal(h.backend().inspect.event(id)!.title, 'School play (moved)', 'Sam’s version kept');
});

// ---------------------------------------------------------------- retention (ADR-021)

/** The demo connection with Session.retention set and, optionally, purged tombstones (restore_expired). */
function withRetention(days: number, purged: () => boolean) {
  const createConnection = () => {
    const demo = createDemoConnection({ now: () => NOW, newId: sequentialUuids('d000') });
    return ok({
      ...demo,
      async openRepository(): Promise<Result<UiRepository>> {
        const r = await demo.openRepository();
        if (!r.ok) return r;
        const repo = r.value;
        const expired = { ok: false as const, error: { code: 'not_found' as const, message: 'Purged', reason: 'restore_expired' } };
        return ok(
          new Proxy(repo, {
            get(target, prop) {
              if (prop === 'getSession') return async () => {
                const s = await target.getSession();
                return s.ok ? ok({ ...s.value, retention: { deletedEventDays: days } }) : s;
              };
              if (prop === 'restoreEvent' && purged()) return async () => expired;
              if (prop === 'applyBatch' && purged()) return async () => expired;
              const v = (target as unknown as Record<string | symbol, unknown>)[prop];
              return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
            },
          }),
        );
      },
    });
  };
  return createConnection;
}

test('ADR-021: a restore refused as restore_expired says why, with the retention period', async () => {
  let purged = false;
  const h = await createHarness({ createConnection: withRetention(30, () => purged) });
  assert.equal(h.state.retentionDays, 30, 'Session.retention is read');
  const view = h.state.events.find((e) => e.title === 'Cinema')!;
  await h.commands.deleteEvent(view.id);
  const undo = h.state.toast!.undo!;
  purged = true;
  await h.commands.undo(undo);
  assert.deepEqual([h.state.toast?.tone, h.state.toast?.message], ['error', '“Cinema” can’t be restored: deleted entries are kept for 30 days, and it was deleted before that.']);
});

test('ADR-021: undo of an import older than the retention period is unavailable, with the reason; a purged entry stops it too', async () => {
  let clock = NOW;
  let purged = false;
  const h = await createHarness({ user: 'sam', createConnection: withRetention(30, () => purged), clock: () => clock });
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  assert.equal(importUndoExpired(h.state.imports[0]!, NOW, 30), false);
  clock = new Date(NOW.getTime() + 31 * 86_400_000);
  assert.equal(importUndoExpired(h.state.imports[0]!, clock, 30), true);
  await h.commands.undoImport(batch.batchId);
  assert.equal(h.state.imports[0]!.undone, false);
  assert.deepEqual([h.state.toast?.tone, h.state.toast?.message], ['error', 'Undo isn’t available: deleted entries are kept for 30 days, and this import is older than that.']);
  // Within the period, but the server already purged something the import removed.
  clock = NOW;
  purged = true;
  await h.commands.undoImport(batch.batchId);
  assert.equal(h.state.imports[0]!.undone, false);
  assert.equal(h.state.toast?.message, 'Nothing was undone: this import removed entries that are no longer kept (deleted entries are kept for 30 days).');
  // rota-import's undoAvailableUntil() decides (the rule undo() applies): without a session retention, its 30-day default.
  const receipt = { receipt: { approvedAt: toInstant(NOW) } };
  assert.deepEqual(importUndoUntil(receipt, 30), new Date(NOW.getTime() + 30 * 86_400_000));
  assert.deepEqual(importUndoUntil(receipt, null), new Date(NOW.getTime() + 30 * 86_400_000), 'unknown retention: the adapter’s default');
  assert.deepEqual(importUndoUntil(receipt, 90), new Date(NOW.getTime() + 90 * 86_400_000));
  assert.equal(importUndoExpired(receipt, new Date(NOW.getTime() + 30 * 86_400_000), null), false, 'available up to the instant itself');
  assert.equal(importUndoExpired(receipt, new Date(NOW.getTime() + 30 * 86_400_000 + 1000), null), true);
  assert.equal(importUndoUntilText(receipt, NOW, 30), 'The whole import is one batch, so you can undo it in one step until 10:30 on Thursday 31 December.');
  assert.equal(importUndoUntilText(receipt, NOW, 60), 'The whole import is one batch, so you can undo it in one step until 10:30 on Saturday, 30 January 2027.');
  assert.equal(importUndoExpiredText(null), 'Undo isn’t available: deleted entries are kept for 30 days, and this import is older than that.');
});

test('ADR-021: the retention check runs on the app’s clock: a device clock a year ahead does not expire a fresh import', async (t) => {
  // Stream D's finding: undo used the device clock, so these tests would fail after 31 Dec 2026.
  const deviceNow = NOW.getTime() + 400 * 86_400_000;
  t.mock.method(Date, 'now', () => deviceNow);
  assert.ok(Date.now() - NOW.getTime() > 30 * 86_400_000, 'the device clock is well past the 30-day retention period');
  const h = await createHarness({ user: 'sam', createConnection: withRetention(30, () => false) });
  const victimId = await annotateVictim(h);
  const before = h.state.events.map(contentOf).sort();
  const { batch, request } = await samImport(h);
  assert.ok((await h.commands.importRota(request)).ok);
  const seen: (string | undefined)[] = [];
  const undo = h.controller.rota.undo.bind(h.controller.rota);
  t.mock.method(h.controller.rota, 'undo', (receipt: Parameters<typeof undo>[0], repo: Parameters<typeof undo>[1], meta: Parameters<typeof undo>[2]) => {
    seen.push(meta.now);
    return undo(receipt, repo, meta);
  });
  await h.commands.undoImport(batch.batchId);
  assert.deepEqual(seen, [toInstant(NOW)], 'undo is given the controller clock');
  assert.equal(h.state.imports[0]!.undone, true);
  assert.equal(h.state.toast?.message, 'Import undone. Your calendar is back as it was.');
  assert.equal(h.state.records[victimId]!.notes, 'Bring the ward badge');
  assert.deepEqual(h.state.events.map(contentOf).sort(), before);
});

test('sync-005: undoing a delete that is already restored elsewhere (not_deleted) succeeds, with no error', async () => {
  const h = await createHarness();
  const id = uuid();
  assert.deepEqual(
    await h.commands.saveEvent({ calendarId: 'family', title: 'Cinema night', allDay: false, date: '2026-12-11', start: '19:00', end: '21:00', location: '', notes: '' }, id),
    { ok: true },
  );
  const view = h.state.events.find((e) => e.eventId === id)!;
  await h.commands.deleteEvent(view.id);
  const undo = h.state.toast!.undo!;
  // Sam brings it back first, on another device.
  const sam = await h.demo().demo.asPartner(async (partner) => {
    const tomb = await partner.listEvents({ window: { start: '2026-12-01T00:00:00Z', end: '2026-12-31T00:00:00Z' }, includeDeleted: true });
    const t = tomb.ok ? tomb.value.find((e) => e.id === view.eventId)! : null;
    return partner.restoreEvent(view.eventId, { operationId: uuid(), expectedRevision: t!.revision });
  });
  assert.ok(sam.ok && sam.value.ok);
  await h.idle();
  await h.commands.undo(undo);
  assert.notEqual(h.state.toast?.tone, 'error');
  assert.equal(h.state.toast?.message, 'Restored “Cinema night”');
  assert.ok(!h.state.records[view.eventId]!.deletedAt, 'shown as back');
});
