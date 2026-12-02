// Cross-stream test for SL-DATA-001 (ISS-031), streams C and D: a rota import that
// UPDATES one shift and REMOVES two others, approved with @synclife/rota-import's
// approve() and undone with undoReceipt(), against the real sync client (durable
// cache and queue, JSON hop) and the authoritative backend core. Undo must bring
// every field of every touched event back exactly: on the server, in the
// importer's view, in the importer's persisted cache after a restart, and on the
// partner's device. Also: undo while offline changes nothing, and undo after a
// later edit on another device is refused whole. Synthetic data only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, DraftBatch, DraftShift, EventDraft, ImportReceipt, LocalDate, LocalTime } from '@synclife/contracts';
import { EVENTS, FIXTURE_NOW, FIXTURE_ZONE, IDS } from '@synclife/contracts/fixtures';
import { createRotaAdapter, undoReceipt } from '@synclife/rota-import';
import { connectLocalClient, createInProcessTransport, createSyncClient } from '@synclife/sync';
import type { MemoryBackend, MemoryKeyValueStore } from '@synclife/sync';
import { WINDOW, content, expectErr, expectOk, op, rev, setup, uuid } from './helpers';

const CODES = [
  { code: 'E', label: 'Early', kind: 'shift' as const },
  { code: 'L', label: 'Late', kind: 'shift' as const },
  { code: 'N', label: 'Night', kind: 'shift' as const },
  { code: 'OFF', label: 'Rest day', kind: 'off' as const },
];

const shiftDraft = (title: string, start: string, end: string, extra: Partial<Record<string, unknown>>): EventDraft =>
  ({ id: uuid(), calendarId: IDS.samWork, title, kind: 'shift', timing: 'timed', start, end, zone: FIXTURE_ZONE, ...extra }) as EventDraft;

/** Sam's existing work calendar before the new rota arrives (every field the rota can meet). */
function existingShifts() {
  return {
    // The new rota changes this one (Early -> Late, longer break, new provenance).
    updated: shiftDraft('Early', '2027-01-05T07:00:00Z', '2027-01-05T15:00:00Z', {
      shiftCode: 'E',
      breakMinutes: 30,
      location: 'Ward 7 (synthetic)',
      notes: 'Bring the access badge; parking at the back (synthetic)',
      source: { type: 'manual' },
    }),
    // The new rota shows a rest day here; the user chooses to remove it.
    restDay: shiftDraft('Early', '2027-01-06T07:00:00Z', '2027-01-06T15:00:00Z', {
      shiftCode: 'E',
      breakMinutes: 15,
      location: 'Ward 9 (synthetic)',
      notes: 'Handover with the day team at 14:45 (synthetic)',
    }),
    // Blank on the new rota; the user chooses to remove it. Overnight, from an older import.
    blank: shiftDraft('Night', '2027-01-07T21:00:00Z', '2027-01-08T07:30:00Z', {
      shiftCode: 'N',
      breakMinutes: 45,
      location: 'Ward 7 (synthetic)',
      notes: 'Night lead (synthetic)',
      source: { type: 'rota-import', importBatchId: uuid(), sourceFingerprint: 'older-synthetic-rota-0001' },
    }),
    // Blank too, but the user keeps it.
    kept: shiftDraft('Early', '2027-01-09T07:00:00Z', '2027-01-09T15:00:00Z', { shiftCode: 'E', notes: 'Swapped with a colleague (synthetic)' }),
    // Not rota-relevant: never touched.
    meeting: { ...shiftDraft('Team meeting', '2027-01-05T16:00:00Z', '2027-01-05T17:00:00Z', { location: 'Room 2 (synthetic)' }), kind: 'meeting' } as EventDraft,
  };
}

function cell(date: LocalDate, code: string, kind: DraftShift['kind'], start: LocalTime | null, end: LocalTime | null, breakMinutes: number | null): DraftShift {
  const ev = <T>(value: T) => ({ value, confidence: 0.99 });
  return { draftId: uuid(), date: ev(date), code: ev(code), start: ev(start), end: ev(end), endsNextDay: false, breakMinutes: ev(breakMinutes), kind, unresolved: [] };
}

/** The new (synthetic) rota for Sam's row, 5-9 January 2027. */
function newRota(): DraftBatch {
  return {
    batchId: uuid(),
    sourceFingerprint: 'new-synthetic-rota-0002',
    templateId: uuid(),
    ownerId: IDS.sam,
    calendarId: IDS.samWork,
    personRow: { value: 'Sam (synthetic)', confidence: 0.99 },
    dateRange: { start: '2027-01-05', end: '2027-01-09' },
    zone: FIXTURE_ZONE,
    codes: CODES,
    coveredDates: ['2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09'],
    shifts: [cell('2027-01-05', 'L', 'shift', '13:00', '21:00', 45), cell('2027-01-06', 'OFF', 'off', null, null, null), cell('2027-01-08', 'E', 'shift', '07:00', '15:00', 30)],
    warnings: [],
    createdAt: FIXTURE_NOW,
  };
}

function client(backend: MemoryBackend, userId: string) {
  return connectLocalClient<MemoryKeyValueStore>(backend, userId, { realtime: false });
}

async function listed(repo: { listEvents: (q: { window: typeof WINDOW; includeDeleted?: boolean }) => Promise<unknown> }) {
  const r = (await repo.listEvents({ window: WINDOW, includeDeleted: true })) as { ok: true; value: CalendarEvent[] } | { ok: false };
  if (!r.ok) assert.fail('listEvents failed');
  return new Map(r.value.map((e) => [e.id, e]));
}

/** Seeds Sam's calendar through the client, then imports the new rota with approve(). */
async function importScenario() {
  const { backend, tokens } = setup();
  const sam = client(backend, IDS.sam);
  const jamie = client(backend, IDS.jamie);
  await sam.client.start();
  await jamie.client.start();
  const drafts = existingShifts();
  const before: Record<keyof typeof drafts, CalendarEvent> = {} as never;
  for (const [k, d] of Object.entries(drafts) as [keyof typeof drafts, EventDraft][]) before[k] = expectOk(await sam.client.createEvent(d, op()));
  const family = backend.inspect.event(EVENTS.familyDinner.id)!; // a control: never touched
  expectOk(await jamie.client.sync());

  const rota = createRotaAdapter();
  const live = [...(await listed(sam.client)).values()].filter((e) => !e.deletedAt);
  const proposal = rota.compare(newRota(), live);
  assert.deepEqual(proposal.updates.map((u) => u.existing.id), [before.updated.id], 'the 5th is an update');
  assert.equal(proposal.additions.length, 2, 'rest-day marker on the 6th, new Early on the 8th');
  assert.deepEqual(proposal.possibleCancellations.map((c) => c.existing.id).sort(), [before.restDay.id, before.blank.id, before.kept.id].sort());
  assert.equal(proposal.blocked, false);

  const approved = await rota.approve(proposal, { excluded: [], removeCancelled: [before.restDay.id, before.blank.id] }, sam.client, {
    operationId: uuid(),
    approvedBy: IDS.sam,
    now: FIXTURE_NOW,
  });
  const receipt: ImportReceipt = expectOk(approved, 'approve');
  assert.deepEqual(receipt.applied.operations.map((o) => o.op).sort(), ['create', 'create', 'delete', 'delete', 'update']);
  assert.deepEqual(receipt.inverse.operations.filter((o) => o.op === 'restore').map((o) => o.op === 'restore' && o.id).sort(), [before.restDay.id, before.blank.id].sort());
  return { backend, tokens, sam, jamie, before, family, receipt };
}

describe('cross-stream: rota import (update + remove) and undo restore every field (SL-DATA-001)', () => {
  test('approve -> app restart -> offline undo refused -> undo: exact on server, view, persisted cache and partner', async () => {
    const { backend, tokens, sam, jamie, before, family, receipt } = await importScenario();

    // After the import: the update applied, the two removals are COMPLETE tombstones everywhere.
    const afterImport = backend.inspect.event(before.updated.id)!;
    assert.deepEqual(afterImport.timing === 'timed' && [afterImport.title, afterImport.shiftCode, afterImport.breakMinutes, afterImport.start, afterImport.source?.type], ['Late', 'L', 45, '2027-01-05T13:00:00Z', 'rota-import']);
    assert.equal(afterImport.notes, before.updated.notes, 'the import never touches notes');
    for (const removed of [before.restDay, before.blank]) {
      assert.ok(backend.inspect.event(removed.id)?.deletedAt);
      assert.deepEqual(content(backend.inspect.event(removed.id)), content(removed), 'server tombstone');
      assert.deepEqual(content((await listed(sam.client)).get(removed.id)), content(removed), 'importer’s cached tombstone');
    }
    expectOk(await jamie.client.sync());
    assert.deepEqual(content((await listed(jamie.client)).get(before.restDay.id)), content(before.restDay), 'partner’s cached tombstone');

    // The importer's app restarts from its persisted cache, offline.
    sam.client.dispose();
    const transport = createInProcessTransport(backend, { getToken: () => tokens.sam, online: false });
    const restarted = createSyncClient({ transport, store: sam.store, realtime: false });
    const serverBefore = new Map([...Object.values(before)].map((e) => [e.id, backend.inspect.event(e.id)]));

    // Offline undo: refused as a whole, nothing queued, nothing changed (rota imports need a connection).
    expectErr(await undoReceipt(receipt, restarted, { operationId: uuid() }), 'offline');
    assert.equal(restarted.getSyncState().pendingOperations, 0);
    for (const [id, e] of serverBefore) assert.deepEqual(backend.inspect.event(id), e);
    assert.deepEqual(content((await listed(restarted)).get(before.blank.id)), content(before.blank), 'the restarted cache still has the complete tombstone');

    // Back online: undo.
    transport.setOnline(true);
    await restarted.whenIdle();
    expectOk(await undoReceipt(receipt, restarted, { operationId: uuid() }), 'undo');
    assert.equal(restarted.getSyncState().pendingOperations, 0);

    // Every touched event is back exactly (only revision, editor and edit time moved on).
    const view = await listed(restarted);
    for (const key of ['updated', 'restDay', 'blank'] as const) {
      const original = before[key];
      const server = backend.inspect.event(original.id)!;
      assert.equal(server.deletedAt, undefined, `${key} is live`);
      assert.deepEqual(content(server), content(original), `${key}: server`);
      assert.deepEqual(content(view.get(original.id)), content(original), `${key}: importer’s view`);
      assert.equal(view.get(original.id)?.revision, server.revision);
    }
    // What the import added is gone (tombstoned); what it did not touch is identical.
    for (const o of receipt.applied.operations) if (o.op === 'create') assert.ok(backend.inspect.event(o.draft.id)?.deletedAt, 'added event undone');
    for (const key of ['kept', 'meeting'] as const) assert.deepEqual(backend.inspect.event(before[key].id), before[key], `${key} untouched`);
    assert.deepEqual(backend.inspect.event(family.id), family);

    // The persisted cache (another restart, offline) and the partner agree.
    restarted.dispose();
    const third = createSyncClient({ transport: createInProcessTransport(backend, { getToken: () => tokens.sam, online: false }), store: sam.store, realtime: false });
    const cached = await listed(third);
    expectOk(await jamie.client.sync());
    const partner = await listed(jamie.client);
    for (const key of ['updated', 'restDay', 'blank'] as const) {
      assert.deepEqual(content(cached.get(before[key].id)), content(before[key]), `${key}: persisted cache`);
      assert.deepEqual(content(partner.get(before[key].id)), content(before[key]), `${key}: partner`);
      assert.equal(partner.get(before[key].id)?.deletedAt, undefined);
    }
  });

  test('a later edit on another device makes the undo a conflict; nothing is undone and the edit is kept', async () => {
    const { backend, sam, before, receipt } = await importScenario();
    // Sam's phone (another device, same account) brings the rest-day shift back and adds a note.
    const phone = connectLocalClient<MemoryKeyValueStore>(backend, IDS.sam, { realtime: false });
    await phone.client.start();
    expectOk(await phone.client.restoreEvent(before.restDay.id, rev(2)));
    const edited = expectOk(await phone.client.updateEvent(before.restDay.id, { notes: 'Swapped back in (synthetic)' }, rev(3)));
    const serverBefore = new Map([...Object.values(before)].map((e) => [e.id, backend.inspect.event(e.id)]));
    for (const o of receipt.applied.operations) if (o.op === 'create') serverBefore.set(o.draft.id, backend.inspect.event(o.draft.id));

    // The laptop has not synced: its cache passes undo()'s pre-check, so the server's atomic check refuses the batch.
    const stale = await undoReceipt(receipt, sam.client, { operationId: uuid() });
    expectErr(stale, 'conflict', 'stale cache: refused by the server');
    for (const [id, e] of serverBefore) assert.deepEqual(backend.inspect.event(id), e, 'nothing was undone');
    assert.deepEqual(backend.inspect.event(before.restDay.id), edited);
    assert.equal(sam.client.getSyncState().pendingOperations, 0);

    // After syncing, undo()'s own pre-check reports the changed shift.
    expectOk(await sam.client.sync());
    const e = expectErr(await undoReceipt(receipt, sam.client, { operationId: uuid() }), 'conflict', 'synced cache: refused by the pre-check');
    const conflicts = (e.current as { conflicts: { eventId: string }[] }).conflicts;
    assert.deepEqual(conflicts.map((c) => c.eventId), [before.restDay.id]);
    for (const [id, ev] of serverBefore) assert.deepEqual(backend.inspect.event(id), ev);
    assert.deepEqual((await listed(sam.client)).get(before.restDay.id), edited, 'the edit is shown and kept');
  });
});
