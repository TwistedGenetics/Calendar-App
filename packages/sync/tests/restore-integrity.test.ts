// SL-DATA-001 (ISS-031): a restore brings back EVERY field of the deleted event,
// on the authoritative core (server path), in the client cache (including after a
// restart and for caches written before the fix), through the durable queue
// (offline undo), and under revision conflicts, where nothing is overwritten.
// Synthetic data only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, EventDraft } from '@synclife/contracts';
import { FIXTURE_ZONE, IDS } from '@synclife/contracts/fixtures';
import { connectLocalClient, createInProcessTransport, createSyncClient } from '@synclife/sync';
import type { MemoryBackend, MemoryKeyValueStore } from '@synclife/sync';
import { WINDOW, content, expectErr, expectOk, op, rev, setup, uuid } from './helpers';

const PREFIX = 'synclife.sync.v1:';

/** A Family series with every optional field the contract has. */
function fullSeries(): EventDraft {
  return {
    id: uuid(),
    calendarId: IDS.family,
    title: 'Swimming lessons (synthetic)',
    kind: 'social',
    timing: 'timed',
    start: '2027-01-05T17:30:00Z',
    end: '2027-01-05T18:15:00Z',
    zone: FIXTURE_ZONE,
    location: 'Leisure centre, pool 2 (synthetic)',
    notes: 'Bring goggles and the blue towel.\nPay the term fee by the 10th. (synthetic)',
    breakMinutes: 5,
    shiftCode: 'SW',
    recurrence: { freq: 'weekly', interval: 1, byWeekday: ['TU', 'TH'], until: '2027-03-30', exceptions: ['2027-01-12'] },
    source: { type: 'rota-import', importBatchId: uuid(), sourceFingerprint: 'synthetic-fingerprint-0001' },
  } as EventDraft;
}

/** A moved occurrence of the series (recurrenceOf) and an all-day event, both with notes and location. */
function exceptionOf(seriesId: string): EventDraft {
  return {
    id: uuid(),
    calendarId: IDS.family,
    title: 'Swimming (moved, synthetic)',
    kind: 'social',
    timing: 'timed',
    start: '2027-01-13T17:30:00Z',
    end: '2027-01-13T18:15:00Z',
    zone: FIXTURE_ZONE,
    location: 'Pool 1 (synthetic)',
    notes: 'Moved because of a gala (synthetic)',
    recurrenceOf: { seriesId, originalStartDate: '2027-01-12' },
  } as EventDraft;
}

function allDay(): EventDraft {
  return {
    id: uuid(),
    calendarId: IDS.family,
    title: 'Grandparents visit (synthetic)',
    kind: 'holiday',
    timing: 'all-day',
    startDate: '2027-01-20',
    endDate: '2027-01-23',
    zone: FIXTURE_ZONE,
    location: 'Spare room (synthetic)',
    notes: 'Clean sheets, collect from the station at 11:00 (synthetic)',
  } as EventDraft;
}

function clientFor(backend: MemoryBackend, userId: string, store?: MemoryKeyValueStore, online = true) {
  return connectLocalClient<MemoryKeyValueStore>(backend, userId, { realtime: false, online, ...(store ? { store } : {}) });
}

/** A second app instance on the same persisted cache (an app restart), with its own transport. */
function restart(backend: MemoryBackend, token: string, store: MemoryKeyValueStore, online: boolean) {
  const transport = createInProcessTransport(backend, { getToken: () => token, online });
  const client = createSyncClient({ transport, store, realtime: false });
  return { client, transport };
}

async function listed(client: { listEvents: (q: { window: typeof WINDOW; includeDeleted?: boolean }) => Promise<unknown> }, includeDeleted = true) {
  const r = (await client.listEvents({ window: WINDOW, includeDeleted })) as { ok: true; value: CalendarEvent[] } | { ok: false };
  if (!r.ok) assert.fail('listEvents failed');
  return new Map(r.value.map((e) => [e.id, e]));
}

describe('SL-DATA-001 server path: restore keeps every field', () => {
  test('single restore and batch restore bring back every field of timed, all-day and exception events', () => {
    const { backend, tokens } = setup();
    const series = expectOk(backend.createEvent(tokens.jamie, fullSeries(), op()));
    const moved = expectOk(backend.createEvent(tokens.jamie, exceptionOf(series.id), op()));
    const day = expectOk(backend.createEvent(tokens.sam, allDay(), op()));
    for (const e of [series, moved, day]) {
      const tomb = expectOk(backend.deleteEvent(tokens.jamie, e.id, rev(e.revision)));
      assert.deepEqual(content(tomb), content(e), 'the server tombstone is complete');
      assert.deepEqual(content(backend.inspect.event(e.id)), content(e));
    }
    const restored = expectOk(backend.restoreEvent(tokens.sam, series.id, rev(2)));
    assert.deepEqual(content(restored), content(series));
    assert.deepEqual([restored.revision, restored.updatedBy, restored.deletedAt], [3, IDS.sam, undefined]);
    const batch = expectOk(
      backend.applyBatch(tokens.jamie, { batchId: uuid(), operations: [{ op: 'restore', id: moved.id, expectedRevision: 2 }, { op: 'restore', id: day.id, expectedRevision: 2 }] }, op()),
    );
    assert.deepEqual(batch.events.map(content), [content(moved), content(day)]);
    assert.deepEqual(content(backend.inspect.event(day.id)), content(day));
  });

  test('restore of an import-style batch (update + delete) through its inverse is exact, null clears added fields', () => {
    const { backend, tokens } = setup();
    const shift = expectOk(
      backend.createEvent(
        tokens.sam,
        { id: uuid(), calendarId: IDS.samWork, title: 'Early', kind: 'shift', timing: 'timed', start: '2027-01-05T07:00:00Z', end: '2027-01-05T15:00:00Z', zone: FIXTURE_ZONE, notes: 'Badge (synthetic)', location: 'Ward 7' } as EventDraft,
        op(),
      ),
    );
    const removed = expectOk(
      backend.createEvent(
        tokens.sam,
        { id: uuid(), calendarId: IDS.samWork, title: 'Early', kind: 'shift', shiftCode: 'E', breakMinutes: 30, timing: 'timed', start: '2027-01-06T07:00:00Z', end: '2027-01-06T15:00:00Z', zone: FIXTURE_ZONE, notes: 'Handover (synthetic)', location: 'Ward 9' } as EventDraft,
        op(),
      ),
    );
    const applied = expectOk(
      backend.applyBatch(
        tokens.sam,
        {
          batchId: uuid(),
          operations: [
            { op: 'update', id: shift.id, patch: { title: 'Late', shiftCode: 'L', breakMinutes: 45, start: '2027-01-05T13:00:00Z', end: '2027-01-05T21:00:00Z' }, expectedRevision: 1 },
            { op: 'delete', id: removed.id, expectedRevision: 1 },
          ],
        },
        op(),
      ),
    );
    assert.equal(applied.events[1]!.notes, 'Handover (synthetic)');
    expectOk(
      backend.applyBatch(
        tokens.sam,
        {
          batchId: uuid(),
          operations: [
            { op: 'restore', id: removed.id, expectedRevision: 2 },
            { op: 'update', id: shift.id, patch: { title: 'Early', shiftCode: null, breakMinutes: null, start: '2027-01-05T07:00:00Z', end: '2027-01-05T15:00:00Z' }, expectedRevision: 2 },
          ],
        },
        op(),
      ),
    );
    assert.deepEqual(content(backend.inspect.event(shift.id)), content(shift));
    assert.deepEqual(content(backend.inspect.event(removed.id)), content(removed));
  });
});

describe('SL-DATA-001 cache path', () => {
  test('a partner’s cached tombstone keeps every field, survives a restart, and an online restore matches the original', async () => {
    const { backend, tokens } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const series = expectOk(await jamie.client.createEvent(fullSeries(), op()));
    const day = expectOk(await jamie.client.createEvent(allDay(), op()));
    expectOk(await sam.client.sync());
    expectOk(await jamie.client.deleteEvent(series.id, rev(1)));
    expectOk(await jamie.client.deleteEvent(day.id, rev(1)));
    expectOk(await sam.client.sync());

    const tomb = (await listed(sam.client)).get(series.id);
    assert.ok(tomb?.deletedAt);
    assert.deepEqual(content(tomb), content(series), 'cached tombstone is complete');
    const persisted = JSON.parse(sam.store.snapshot()[`${PREFIX}event:${series.id}`]!) as CalendarEvent;
    assert.deepEqual(content(persisted), content(series), 'and persisted complete');

    // Restart offline from the persisted cache: still complete.
    sam.client.dispose();
    const again = restart(backend, tokens.sam, sam.store, false);
    const cached = await listed(again.client);
    assert.deepEqual(content(cached.get(series.id)), content(series));
    assert.deepEqual(content(cached.get(day.id)), content(day));

    again.transport.setOnline(true);
    await again.client.whenIdle();
    const restored = expectOk(await again.client.restoreEvent(day.id, rev(2)));
    assert.deepEqual(content(restored), content(day));
    assert.deepEqual(content((await listed(again.client, false)).get(day.id)), content(day));
    assert.deepEqual(content(backend.inspect.event(day.id)), content(day));
  });

  test('a cache written before the fix (tombstones without notes or location) is re-pulled once and becomes complete', async () => {
    const { backend, tokens } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    const day = expectOk(await jamie.client.createEvent(allDay(), op()));
    expectOk(await jamie.client.deleteEvent(day.id, rev(1)));
    expectOk(await jamie.client.sync()); // the cursor is now past the delete: a normal pull would not resend it
    await jamie.client.whenIdle();
    jamie.client.dispose();

    // Rewrite the persisted cache the way the sprint 2 client left it.
    const store = jamie.store;
    const key = `${PREFIX}event:${day.id}`;
    const old = JSON.parse(store.snapshot()[key]!) as Record<string, unknown>;
    delete old.notes;
    delete old.location;
    await store.set(key, JSON.stringify(old));
    const meta = JSON.parse(store.snapshot()[`${PREFIX}meta`]!) as Record<string, unknown>;
    delete meta.format;
    await store.set(`${PREFIX}meta`, JSON.stringify(meta));

    const offline = restart(backend, tokens.jamie, store, false);
    assert.equal((await listed(offline.client)).get(day.id)?.notes, undefined, 'the legacy tombstone, as stored');
    offline.client.dispose();
    const online = restart(backend, tokens.jamie, store, true);
    expectOk(await online.client.start());
    assert.deepEqual(content((await listed(online.client)).get(day.id)), content(day), 'the full feed replaced it');
    assert.equal((JSON.parse(store.snapshot()[`${PREFIX}meta`]!) as { format?: number }).format, 2);
    assert.deepEqual(content(expectOk(await online.client.restoreEvent(day.id, rev(2)))), content(day));
  });
});

describe('SL-DATA-001 offline undo through the durable queue', () => {
  test('offline, restoreEvent is applied optimistically with every field, queued, and replayed exactly (v0.3, sync-004)', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    const series = expectOk(await jamie.client.createEvent(fullSeries(), op()));
    expectOk(await jamie.client.deleteEvent(series.id, rev(1)));
    jamie.transport.setOnline(false);
    const optimistic = expectOk(await jamie.client.restoreEvent(series.id, rev(2)));
    assert.deepEqual(content(optimistic), content(series), 'the optimistic event is complete');
    assert.equal(optimistic.deletedAt, undefined);
    assert.equal(jamie.client.getSyncState().pendingOperations, 1);
    assert.ok(backend.inspect.event(series.id)?.deletedAt, 'nothing reached the server yet');
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    assert.equal(jamie.client.getSyncState().pendingOperations, 0);
    assert.deepEqual(content(backend.inspect.event(series.id)), content(series));
  });

  for (const fault of ['drop-request', 'drop-response'] as const) {
    test(`a restore queued by a lost connection (${fault}) is complete optimistically, after a restart and after replay`, async () => {
      const { backend, tokens } = setup();
      const jamie = clientFor(backend, IDS.jamie);
      await jamie.client.start();
      const series = expectOk(await jamie.client.createEvent(fullSeries(), op()));
      const moved = expectOk(await jamie.client.createEvent(exceptionOf(series.id), op()));
      expectOk(await jamie.client.deleteEvent(moved.id, rev(1)));

      // The undo is sent, but the connection drops: it stays in the durable queue.
      jamie.transport.injectFaults(fault);
      const optimistic = expectOk(await jamie.client.restoreEvent(moved.id, rev(2)));
      assert.equal(jamie.client.getSyncState().pendingOperations, 1);
      assert.equal(optimistic.deletedAt, undefined);
      assert.deepEqual(content(optimistic), content(moved), 'the optimistic restore has every field');
      const queue = JSON.parse(jamie.store.snapshot()[`${PREFIX}queue`]!) as { kind: string; id: string }[];
      assert.deepEqual(queue.map((q) => [q.kind, q.id]), [['restore', moved.id]]);

      // App restart while still offline: the queued restore is replayed onto the complete cached tombstone.
      jamie.client.dispose();
      const again = restart(backend, tokens.jamie, jamie.store, false);
      const view = await listed(again.client, false);
      assert.deepEqual(content(view.get(moved.id)), content(moved), 'after a restart, offline');
      assert.equal(again.client.getSyncState().pendingOperations, 1);

      again.transport.setOnline(true);
      await again.client.whenIdle();
      assert.equal(again.client.getSyncState().pendingOperations, 0);
      const server = backend.inspect.event(moved.id)!;
      assert.equal(server.revision, 3, 'restored once (idempotent replay)');
      assert.deepEqual(content(server), content(moved), 'the server copy');
      assert.deepEqual(content((await listed(again.client, false)).get(moved.id)), content(moved), 'the confirmed copy');
      assert.equal(again.client.getSyncState().rejected?.length ?? 0, 0);
    });
  }

  test('"keep my edit" after a remote delete (queued restore + update) keeps every other field', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const day = expectOk(await jamie.client.createEvent(allDay(), op()));
    expectOk(await sam.client.sync());
    expectOk(await jamie.client.deleteEvent(day.id, rev(1)));
    const meta = rev(1);
    expectErr(await sam.client.updateEvent(day.id, { title: 'Grandparents visit (edited)' }, meta), 'conflict');
    const resolved = expectOk(await sam.client.resolveConflict(meta.operationId, { choose: 'local' }));
    assert.deepEqual(content(resolved), { ...content(day), title: 'Grandparents visit (edited)' });
    assert.deepEqual(content(backend.inspect.event(day.id)), { ...content(day), title: 'Grandparents visit (edited)' });
  });
});

describe('SL-DATA-001 revision conflicts: nothing is overwritten or lost', () => {
  test('the partner restored and edited after the delete: my undo is a recorded restore conflict; their version is kept and shown', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const day = expectOk(await jamie.client.createEvent(allDay(), op()));
    expectOk(await sam.client.sync());
    expectOk(await jamie.client.deleteEvent(day.id, rev(1)));
    expectOk(await sam.client.sync());
    expectOk(await sam.client.restoreEvent(day.id, rev(2)));
    const edited = expectOk(await sam.client.updateEvent(day.id, { notes: 'Sam: they arrive on Thursday instead (synthetic)' }, rev(3)));

    // Jamie's cache still holds the tombstone (rev 2): the undo reaches the server and conflicts there.
    const meta = rev(2);
    const e = expectErr(await jamie.client.restoreEvent(day.id, meta), 'conflict');
    assert.equal(e.reason, 'not_deleted');
    assert.deepEqual(backend.inspect.event(day.id), edited, 'the partner’s edit is untouched');
    assert.deepEqual((await listed(jamie.client)).get(day.id), edited, 'and is in my cache at once, without waiting for a pull');
    const [record] = jamie.client.getSyncState().conflicts;
    assert.deepEqual([record?.operationId, record?.local, record?.remote], [meta.operationId, { kind: 'restore' }, edited]);
    assert.equal(record?.base?.deletedAt !== undefined, true, 'base: the tombstone the restore started from');
    assert.equal(jamie.client.getSyncState().pendingOperations, 0);
    assert.deepEqual({ ...content(edited), notes: day.notes }, content(day), 'every other field is the original');
  });

  test('a queued restore whose replay conflicts is a recorded restore conflict; the partner’s version stays and nothing is lost', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const series = expectOk(await jamie.client.createEvent(fullSeries(), op()));
    expectOk(await sam.client.sync());
    expectOk(await jamie.client.deleteEvent(series.id, rev(1)));
    jamie.transport.injectFaults('drop-request');
    const meta = rev(2);
    expectOk(await jamie.client.restoreEvent(series.id, meta));
    jamie.transport.setOnline(false);
    assert.equal(jamie.client.getSyncState().pendingOperations, 1);

    // Meanwhile the partner restores it and changes the location.
    expectOk(await sam.client.sync());
    expectOk(await sam.client.restoreEvent(series.id, rev(2)));
    const theirs = expectOk(await sam.client.updateEvent(series.id, { location: 'Leisure centre, pool 3 (synthetic)' }, rev(3)));

    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    const state = jamie.client.getSyncState();
    assert.equal(state.pendingOperations, 0);
    assert.equal(state.rejected?.length ?? 0, 0);
    assert.deepEqual(state.conflicts.map((c) => [c.operationId, c.local, c.remote.revision]), [[meta.operationId, { kind: 'restore' }, 4]]);
    assert.deepEqual(backend.inspect.event(series.id), theirs);
    assert.deepEqual((await listed(jamie.client)).get(series.id), theirs);
  });

  test('a stale undo (expected revision behind the tombstone) is refused without writing', async () => {
    const { backend, tokens } = setup();
    const day = expectOk(backend.createEvent(tokens.jamie, allDay(), op()));
    expectOk(backend.deleteEvent(tokens.jamie, day.id, rev(1)));
    const tomb = backend.inspect.event(day.id);
    const e = expectErr(backend.restoreEvent(tokens.sam, day.id, rev(1)), 'conflict');
    assert.equal(e.reason, 'revision_mismatch');
    assert.deepEqual(content(e.current as CalendarEvent), content(day), 'the conflict carries the complete tombstone');
    assert.deepEqual(backend.inspect.event(day.id), tomb);
  });
});
