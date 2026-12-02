// Client RepositoryAdapter over the in-process transport: cache, durable queue,
// optimistic apply, offline/online, ordered replay, idempotency, conflicts,
// tombstones, batches, clock skew, sync state and sign-out.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, SyncState } from '@synclife/contracts';
import { AUTHZ_MATRIX, EVENTS, IDS, SCENARIOS } from '@synclife/contracts/fixtures';
import { connectLocalClient, createInProcessTransport, createMemoryKeyValueStore, createSyncClient } from '@synclife/sync';
import type { MemoryBackend, MemoryKeyValueStore } from '@synclife/sync';
import { DAY, ManualClock, USER, WINDOW, draft, expectErr, expectOk, op, reason, rev, setup, uuid } from './helpers';

const PREFIX = 'synclife.sync.v1:';

function clientFor(backend: MemoryBackend, userId: string, options: { realtime?: boolean; clock?: () => string; store?: MemoryKeyValueStore } = {}) {
  return connectLocalClient<MemoryKeyValueStore>(backend, userId, { realtime: false, ...options });
}

function prefixed(store: MemoryKeyValueStore): Record<string, string> {
  return Object.fromEntries(Object.entries(store.snapshot()).filter(([k]) => k.startsWith(PREFIX)));
}

async function visible(client: { listEvents: (q: { window: typeof WINDOW; includeDeleted?: boolean }) => Promise<unknown> }, includeDeleted = false) {
  const r = (await client.listEvents({ window: WINDOW, includeDeleted })) as { ok: true; value: CalendarEvent[] } | { ok: false };
  if (!r.ok) assert.fail('listEvents failed');
  return new Map(r.value.map((e) => [e.id, e]));
}

describe('bootstrap and reads', () => {
  test('start() caches session, calendars and events; reads work offline afterwards', async () => {
    const { backend } = setup();
    const { client, transport } = clientFor(backend, IDS.jamie);
    const state = expectOk(await client.start());
    assert.equal(state.status, 'online');
    assert.equal(state.pendingOperations, 0);
    assert.ok(state.lastSyncedAt);
    assert.equal(expectOk(await client.getSession()).userId, IDS.jamie);
    assert.equal(expectOk(await client.listCalendars()).length, 3);
    const expected = Object.values(EVENTS).filter((e) => !e.deletedAt).map((e) => e.id).sort();
    assert.deepEqual([...(await visible(client)).keys()].sort(), expected);

    transport.setOnline(false);
    assert.equal(client.getSyncState().status, 'offline');
    assert.equal(expectOk(await client.getSession()).userId, IDS.jamie, 'cached session');
    assert.deepEqual([...(await visible(client)).keys()].sort(), expected, 'cached events');
    assert.ok((await visible(client, true)).get(EVENTS.deletedAppointment.id)?.deletedAt);
  });

  test('AUTHZ_MATRIX through the client mirrors the server (local checks are presentation only)', async () => {
    const { backend } = setup();
    for (const row of AUTHZ_MATRIX) {
      const { client, transport } = clientFor(backend, USER[row.actor]);
      expectOk(await client.start());
      const calendarId = IDS[row.calendar];
      const read = await client.listEvents({ window: WINDOW, calendarIds: [calendarId] });
      if (row.read) expectOk(read);
      else expectErr(read, 'unauthorized');
      const created = await client.createEvent(draft(calendarId), op());
      if (row.write) expectOk(created);
      else {
        expectErr(created, 'unauthorized');
        assert.equal(transport.delivered.createEvent, undefined, 'refused locally, nothing sent');
        // A tampered client that skips the local check is still refused by the server.
        expectErr(await transport.call('createEvent', draft(calendarId), op()), 'unauthorized');
      }
      assert.equal(client.getSyncState().pendingOperations, 0);
      client.dispose();
    }
  });

  test('role tampering through the client is rejected before queueing, and by the server if sent raw', async () => {
    const { backend } = setup();
    const { client, transport } = clientFor(backend, IDS.sam);
    await client.start();
    const base = draft(IDS.jamieWork);
    expectErr(await client.createEvent({ ...base, role: 'owner' } as never, op()), 'invalid');
    expectErr(await client.createEvent({ ...base, createdBy: IDS.jamie } as never, op()), 'invalid');
    expectErr(await client.updateEvent(EVENTS.familyDinner.id, { createdBy: IDS.jamie } as never, rev(1)), 'invalid');
    expectErr(await client.updateEvent(EVENTS.familyDinner.id, { title: 'x' }, { ...rev(1), role: 'owner' } as never), 'invalid');
    assert.equal(client.getSyncState().pendingOperations, 0);
    expectErr(await transport.call('createEvent', { ...base, householdId: IDS.household } as never, op()), 'invalid');
    expectErr(await transport.call('updateEvent', EVENTS.jamieOffice.id, { title: 'x' }, rev(1)), 'unauthorized');
    assert.equal(backend.inspect.event(EVENTS.jamieOffice.id)?.title, 'Office');
  });
});

describe('writes', () => {
  test('online writes return the server result with server timestamps', async () => {
    const { backend, clock } = setup();
    const clientClock = new ManualClock('2030-01-01T00:00:00Z');
    const { client } = clientFor(backend, IDS.jamie, { clock: clientClock.now });
    await client.start();
    const d = draft(IDS.family);
    const created = expectOk(await client.createEvent(d, op()));
    assert.equal(created.revision, 1);
    assert.equal(created.createdAt, clock.now(), 'server clock, not the skewed client clock');
    assert.deepEqual(backend.inspect.event(d.id), created);
    const updated = expectOk(await client.updateEvent(d.id, { title: 'Renamed', location: 'Park' }, rev(1)));
    assert.equal(updated.revision, 2);
    const kept = expectOk(await client.updateEvent(d.id, { title: 'Renamed again', location: undefined }, rev(2)));
    assert.equal(kept.location, 'Park', 'v0.2: undefined leaves a field unchanged');
    const cleared = expectOk(await client.updateEvent(d.id, { location: null }, rev(3)));
    assert.ok(!('location' in cleared), 'v0.2: null clears an optional field');
    const tomb = expectOk(await client.deleteEvent(d.id, rev(4)));
    assert.ok(tomb.deletedAt);
    assert.equal(client.getSyncState().pendingOperations, 0);
  });

  test(`offline replay: ${SCENARIOS.offlineReplay}`, async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();

    jamie.transport.setOnline(false);
    const picnic = draft(IDS.family, { title: 'Picnic' });
    const temp = draft(IDS.family, { title: 'Temporary' });
    const metas = [op(), rev(1), rev(1), op(), rev(1), rev(1)];
    const optimistic = expectOk(await jamie.client.createEvent(picnic, metas[0]!));
    assert.equal(optimistic.revision, 1);
    assert.equal(expectOk(await jamie.client.updateEvent(picnic.id, { title: 'Picnic in the park' }, metas[1] as never)).revision, 2);
    expectOk(await jamie.client.deleteEvent(EVENTS.familyDinner.id, metas[2] as never));
    expectOk(await jamie.client.createEvent(temp, metas[3]!));
    expectOk(await jamie.client.deleteEvent(temp.id, metas[4] as never));
    expectOk(await jamie.client.updateEvent(EVENTS.lakeDistrict.id, { notes: 'Pack boots' }, metas[5] as never));

    let state = jamie.client.getSyncState();
    assert.equal(state.status, 'offline');
    assert.equal(state.pendingOperations, 6);
    let view = await visible(jamie.client);
    assert.equal(view.get(picnic.id)?.title, 'Picnic in the park');
    assert.ok(!view.has(EVENTS.familyDinner.id) && !view.has(temp.id));
    assert.equal(backend.inspect.event(picnic.id), undefined, 'nothing reached the server');

    // Durable queue with unique operation IDs.
    const queue = JSON.parse(jamie.store.snapshot()[`${PREFIX}queue`]!) as { operationId: string; seq: number }[];
    assert.equal(queue.length, 6);
    assert.equal(new Set(queue.map((q) => q.operationId)).size, 6);
    assert.deepEqual(queue.map((q) => q.operationId), metas.map((m) => m.operationId));

    // Sam deletes his own shift meanwhile.
    expectOk(await sam.client.deleteEvent(EVENTS.samEarly.id, rev(1)));
    const samCursor = expectOk(backend.pullChanges(backend.auth.issueToken(IDS.sam), null)).cursor;

    // Jamie's app restarts while still offline: the queue and view survive.
    jamie.client.dispose();
    const transport = createInProcessTransport(backend, { getToken: () => jamie.token, online: false });
    const restarted = createSyncClient({ transport, store: jamie.store, realtime: false });
    expectOk(await restarted.start());
    assert.equal(restarted.getSyncState().pendingOperations, 6);
    view = await visible(restarted);
    assert.equal(view.get(picnic.id)?.title, 'Picnic in the park');

    // Reconnect: ordered replay, then pull (including Sam's delete).
    transport.setOnline(true);
    await restarted.whenIdle();
    state = restarted.getSyncState();
    assert.equal(state.pendingOperations, 0);
    assert.equal(state.conflicts.length, 0);
    assert.equal(state.status, 'online');
    assert.deepEqual(transport.delivered, { getSession: 1, createEvent: 2, updateEvent: 2, deleteEvent: 2, pullChanges: 1 });
    assert.equal(backend.inspect.event(picnic.id)?.title, 'Picnic in the park');
    assert.equal(backend.inspect.event(picnic.id)?.revision, 2);
    assert.ok(backend.inspect.event(EVENTS.familyDinner.id)?.deletedAt);
    assert.ok(backend.inspect.event(temp.id)?.deletedAt);
    assert.equal(backend.inspect.event(EVENTS.lakeDistrict.id)?.notes, 'Pack boots');
    const feed = expectOk(backend.pullChanges(backend.auth.issueToken(IDS.sam), samCursor));
    assert.deepEqual(
      feed.events.map((e) => e.id),
      [picnic.id, EVENTS.familyDinner.id, temp.id, EVENTS.lakeDistrict.id],
      'server applied the queue in order',
    );
    const all = await visible(restarted, true);
    assert.ok(all.get(EVENTS.samEarly.id)?.deletedAt, 'server delete arrived as a tombstone');
    assert.ok(!(await visible(restarted)).has(EVENTS.samEarly.id));
  });

  test('a queued change whose server write failed transiently is retried with the same operation ID', async () => {
    const { backend } = setup();
    const { client, transport } = clientFor(backend, IDS.jamie);
    await client.start();
    const before = backend.inspect.eventCount();
    const d = draft(IDS.family);
    const meta = op();
    transport.injectFaults('drop-response');
    const r = expectOk(await client.createEvent(d, meta));
    assert.equal(r.id, d.id);
    assert.equal(client.getSyncState().pendingOperations, 1);
    assert.equal(client.getSyncState().status, 'offline', 'lost response shows as offline');
    assert.ok(backend.inspect.event(d.id), 'the server did apply it');

    expectOk(await client.sync());
    assert.equal(client.getSyncState().pendingOperations, 0);
    assert.equal(transport.delivered.createEvent, 2, 'retried once');
    assert.equal(backend.inspect.eventCount(), before + 1, 'exactly one event');

    // Duplicate call from the UI with the same operation ID: same event, nothing sent.
    assert.deepEqual(expectOk(await client.createEvent(d, meta)), backend.inspect.event(d.id));
    assert.equal(transport.delivered.createEvent, 2);
    expectErr(await client.createEvent(draft(IDS.family), meta), 'invalid', 'same operation ID, different request');

    // Server error: kept in the queue and retried on the next sync.
    transport.injectFaults('server-error');
    expectOk(await client.updateEvent(d.id, { title: 'Retry me' }, rev(1)));
    assert.equal(client.getSyncState().pendingOperations, 1);
    assert.equal(client.getLastError()?.code, 'unknown');
    expectOk(await client.sync());
    assert.equal(client.getSyncState().pendingOperations, 0);
    assert.equal(backend.inspect.event(d.id)?.title, 'Retry me');
  });

  test(`duplicate retry at the client: ${SCENARIOS.retryIsIdempotent}`, async () => {
    const { backend } = setup();
    const { client, transport } = clientFor(backend, IDS.sam);
    await client.start();
    const d = draft(IDS.family);
    const meta = op();
    const [a, b] = await Promise.all([client.createEvent(d, meta), client.createEvent(d, meta)]);
    assert.deepEqual(expectOk(b), expectOk(a));
    await client.whenIdle();
    assert.equal(transport.delivered.createEvent, 1);
    assert.equal(expectOk(backend.listEvents(backend.auth.issueToken(IDS.sam), { window: WINDOW })).filter((e) => e.id === d.id).length, 1);
  });
});

describe('conflicts are surfaced, never silently overwritten', () => {
  async function conflictOnDinner() {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    jamie.transport.setOnline(false);
    expectOk(await jamie.client.updateEvent(EVENTS.familyDinner.id, { title: 'Dinner (Jamie)' }, rev(1)));
    expectOk(await jamie.client.updateEvent(EVENTS.familyDinner.id, { location: 'Our place' }, rev(2)));
    expectOk(await sam.client.updateEvent(EVENTS.familyDinner.id, { title: 'Dinner (Sam)' }, rev(1)));
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    return { backend, jamie, sam };
  }

  test(SCENARIOS.conflictingEdits, async () => {
    const { backend, jamie } = await conflictOnDinner();
    const state = jamie.client.getSyncState();
    assert.equal(state.pendingOperations, 0);
    assert.equal(state.conflicts.length, 1);
    const c = state.conflicts[0]!;
    assert.equal(c.eventId, EVENTS.familyDinner.id);
    assert.deepEqual(c.local, { kind: 'update', patch: { title: 'Dinner (Jamie)', location: 'Our place' } }, 'later queued edits fold into the conflict');
    assert.equal(c.remote.title, 'Dinner (Sam)');
    assert.equal(c.remote.revision, 2);
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.title, 'Dinner (Sam)', 'server keeps the first write');
    assert.equal((await visible(jamie.client)).get(EVENTS.familyDinner.id)?.title, 'Dinner (Sam)', 'view shows the authoritative version');

    const resolved = expectOk(await jamie.client.resolveConflict(c.operationId, { choose: 'local' }));
    assert.equal(resolved.title, 'Dinner (Jamie)');
    assert.equal(resolved.location, 'Our place');
    assert.equal(resolved.revision, 3);
    assert.equal(jamie.client.getSyncState().conflicts.length, 0);
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.title, 'Dinner (Jamie)');
  });

  test('resolve with remote keeps the server version and sends nothing', async () => {
    const { backend, jamie } = await conflictOnDinner();
    const c = jamie.client.getSyncState().conflicts[0]!;
    const sent = jamie.transport.delivered.updateEvent;
    const r = expectOk(await jamie.client.resolveConflict(c.operationId, { choose: 'remote' }));
    assert.equal(r.title, 'Dinner (Sam)');
    assert.equal(jamie.transport.delivered.updateEvent, sent);
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.revision, 2);
    assert.equal(jamie.client.getSyncState().conflicts.length, 0);
    expectErr(await jamie.client.resolveConflict(c.operationId, { choose: 'remote' }), 'not_found');
  });

  test('resolve with a merged patch', async () => {
    const { backend, jamie } = await conflictOnDinner();
    const c = jamie.client.getSyncState().conflicts[0]!;
    expectErr(await jamie.client.resolveConflict(c.operationId, { merged: { createdBy: IDS.jamie } as never }), 'invalid');
    assert.equal(jamie.client.getSyncState().conflicts.length, 1, 'an invalid resolution keeps the conflict');
    const r = expectOk(await jamie.client.resolveConflict(c.operationId, { merged: { title: 'Dinner (Jamie & Sam)', location: 'Our place' } }));
    assert.equal(r.revision, 3);
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.title, 'Dinner (Jamie & Sam)');
  });

  test('if the remote changes again before resolving, the resolution conflicts again', async () => {
    const { backend, jamie, sam } = await conflictOnDinner();
    const c = jamie.client.getSyncState().conflicts[0]!;
    expectOk(await sam.client.updateEvent(EVENTS.familyDinner.id, { title: 'Dinner (Sam, again)' }, rev(2)));
    const e = expectErr(await jamie.client.resolveConflict(c.operationId, { choose: 'local' }), 'conflict');
    assert.equal((e.current as CalendarEvent).revision, 3);
    const conflicts = jamie.client.getSyncState().conflicts;
    assert.equal(conflicts.length, 1);
    assert.notEqual(conflicts[0]!.operationId, c.operationId);
    assert.equal(conflicts[0]!.remote.title, 'Dinner (Sam, again)');
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.title, 'Dinner (Sam, again)');
  });

  test('an online write against a stale cache returns the conflict and records it', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    expectOk(backend.updateEvent(backend.auth.issueToken(IDS.sam), EVENTS.lakeDistrict.id, { title: 'Lakes (Sam)' }, rev(1)));
    const e = expectErr(await jamie.client.updateEvent(EVENTS.lakeDistrict.id, { title: 'Lakes (Jamie)' }, rev(1)), 'conflict');
    assert.equal((e.current as CalendarEvent).title, 'Lakes (Sam)');
    assert.equal(jamie.client.getSyncState().conflicts.length, 1);
    assert.equal(backend.inspect.event(EVENTS.lakeDistrict.id)?.title, 'Lakes (Sam)');
  });

  test('edit versus remote delete: choosing local restores the event with the edit', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    jamie.transport.setOnline(false);
    expectOk(await jamie.client.updateEvent(EVENTS.familyDinner.id, { notes: 'Bring dessert' }, rev(1)));
    expectOk(await sam.client.deleteEvent(EVENTS.familyDinner.id, rev(1)));
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    const c = jamie.client.getSyncState().conflicts[0]!;
    assert.ok(c.remote.deletedAt, 'remote side is the tombstone');
    assert.ok(!(await visible(jamie.client)).has(EVENTS.familyDinner.id));
    const restored = expectOk(await jamie.client.resolveConflict(c.operationId, { choose: 'local' }));
    assert.equal(restored.deletedAt, undefined);
    assert.equal(restored.notes, 'Bring dessert');
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.deletedAt, undefined);
  });

  test('delete versus delete is not a conflict', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    jamie.transport.setOnline(false);
    expectOk(await jamie.client.deleteEvent(EVENTS.familyDinner.id, rev(1)));
    expectOk(await sam.client.deleteEvent(EVENTS.familyDinner.id, rev(1)));
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    assert.equal(jamie.client.getSyncState().conflicts.length, 0);
    assert.ok(backend.inspect.event(EVENTS.familyDinner.id)?.deletedAt);
  });
});

describe('deletes propagate as tombstones', () => {
  test('the partner’s client receives the tombstone; cached tombstones keep every field (SL-DATA-001)', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const seen: CalendarEvent[] = [];
    sam.client.subscribe((c) => seen.push(...c.events));
    expectOk(await jamie.client.deleteEvent(EVENTS.jamieOffice.id, rev(1)));
    expectOk(await sam.client.sync());
    assert.ok(!(await visible(sam.client)).has(EVENTS.jamieOffice.id));
    const tomb = (await visible(sam.client, true)).get(EVENTS.jamieOffice.id)!;
    assert.ok(tomb.deletedAt);
    assert.equal(tomb.location, 'Canal Street office', 'a cached tombstone keeps its content, so a restore is exact');
    assert.ok(seen.some((e) => e.id === EVENTS.jamieOffice.id && e.deletedAt), 'subscribers were notified');
    assert.ok(JSON.stringify(sam.store.snapshot()).includes('Canal Street office'), 'persisted whole (cleared on sign-out)');
  });

  test('realtime hint: the partner pulls automatically when the server reports changes', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie, { realtime: true });
    const sam = clientFor(backend, IDS.sam, { realtime: true });
    await jamie.client.start();
    await sam.client.start();
    const d = draft(IDS.family, { title: 'Film night' });
    expectOk(await sam.client.createEvent(d, op()));
    await jamie.client.whenIdle();
    assert.equal((await visible(jamie.client)).get(d.id)?.title, 'Film night');
    jamie.client.dispose();
    sam.client.dispose();
  });
});

describe('batches through the client', () => {
  test('atomic: a locally invalid operation queues nothing', async () => {
    const { backend } = setup();
    const { client, transport } = clientFor(backend, IDS.sam);
    await client.start();
    const ok1 = draft(IDS.samWork);
    const e = expectErr(
      await client.applyBatch({ batchId: uuid(), operations: [{ op: 'create', draft: ok1 }, { op: 'create', draft: draft(IDS.jamieWork) }] }, op()),
      'unauthorized',
    );
    assert.equal(e.issues?.[0]?.path, 'operations.1');
    assert.equal(client.getSyncState().pendingOperations, 0);
    assert.equal(transport.delivered.applyBatch, undefined);
    assert.equal(backend.inspect.event(ok1.id), undefined);

    const d = draft(IDS.samWork, { kind: 'shift', title: 'Late' });
    const r = expectOk(await client.applyBatch({ batchId: uuid(), operations: [{ op: 'create', draft: d }, { op: 'update', id: EVENTS.samNight.id, patch: { notes: 'Swap?' }, expectedRevision: 1 }] }, op()));
    assert.deepEqual(r.events.map((x) => x.revision), [1, 2]);
    assert.equal(backend.inspect.event(EVENTS.samNight.id)?.notes, 'Swap?');
  });

  test('v0.2: applyBatch needs the server: offline returns offline and queues nothing; an online conflict is returned, not recorded', async () => {
    const { backend } = setup();
    const phone = clientFor(backend, IDS.sam);
    const laptop = clientFor(backend, IDS.sam);
    await phone.client.start();
    await laptop.client.start();
    const d = draft(IDS.samWork, { title: 'Imported early' });
    const batch = { batchId: uuid(), operations: [{ op: 'create' as const, draft: d }, { op: 'update' as const, id: EVENTS.samEarly.id, patch: { title: 'Early (import)' }, expectedRevision: 1 }] };
    phone.transport.setOnline(false);
    expectErr(await phone.client.applyBatch(batch, op()), 'offline');
    assert.equal(phone.client.getSyncState().pendingOperations, 0);
    assert.ok(!(await visible(phone.client)).has(d.id));
    expectOk(await laptop.client.updateEvent(EVENTS.samEarly.id, { title: 'Early (laptop)' }, rev(1)));
    phone.transport.setOnline(true);
    await phone.client.whenIdle();
    const meta = op();
    const e = expectErr(await phone.client.applyBatch(batch, meta), 'conflict');
    assert.equal(e.issues?.[0]?.path, 'operations.1');
    assert.equal(phone.client.getSyncState().conflicts.length, 0, 'batch conflicts are not recorded');
    assert.equal(phone.client.getSyncState().rejected?.length, 0);
    assert.equal(backend.inspect.event(d.id), undefined, 'no partial batch on the server');
    // The caller re-plans with the current revision; a retry with the same operation ID returns the same outcome.
    expectErr(await phone.client.applyBatch(batch, meta), 'conflict');
    const replanned = { ...batch, batchId: uuid(), operations: [batch.operations[0]!, { ...batch.operations[1]!, expectedRevision: 2 }] };
    const r = expectOk(await phone.client.applyBatch(replanned, op()));
    assert.deepEqual(r.events.map((x) => x.revision), [1, 3]);
    assert.equal((await visible(phone.client)).get(EVENTS.samEarly.id)?.title, 'Early (import)');
  });
});

describe('clock skew', () => {
  test('a later client wall clock does not win: commit order and revisions decide', async () => {
    const { backend, clock } = setup();
    const jamie = clientFor(backend, IDS.jamie, { clock: new ManualClock('2027-06-01T00:00:00Z').now });
    const sam = clientFor(backend, IDS.sam, { clock: new ManualClock('2025-01-01T00:00:00Z').now });
    await jamie.client.start();
    await sam.client.start();
    jamie.transport.setOnline(false);
    expectOk(await jamie.client.updateEvent(EVENTS.familyDinner.id, { title: 'Jamie (clock ahead)' }, rev(1)));
    const d = draft(IDS.family);
    expectOk(await jamie.client.createEvent(d, op()));
    clock.advance(DAY);
    expectOk(await sam.client.updateEvent(EVENTS.familyDinner.id, { title: 'Sam (clock behind)' }, rev(1)));
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.title, 'Sam (clock behind)');
    assert.equal(jamie.client.getSyncState().conflicts.length, 1);
    assert.equal(backend.inspect.event(d.id)?.createdAt, clock.now(), 'server timestamp, not the client clock');
  });
});

describe('sync state notifications', () => {
  test('status, pending count and conflicts are reported as they change', async () => {
    const { backend } = setup();
    const { client, transport } = clientFor(backend, IDS.jamie);
    await client.start();
    const states: SyncState[] = [];
    client.onSyncState((s) => states.push(s));
    transport.setOnline(false);
    expectOk(await client.createEvent(draft(IDS.family), op()));
    transport.setOnline(true);
    await client.whenIdle();
    const summary = states.map((s) => `${s.status}:${s.pendingOperations}`);
    assert.equal(summary[0], 'offline:0');
    assert.ok(summary.includes('offline:1'));
    assert.ok(summary.includes('syncing:1'));
    assert.equal(summary.at(-1), 'online:0');
  });
});

describe('authentication, revocation and sign-out', () => {
  test('sign-out clears the cache and queue and revokes the token', async () => {
    const { backend } = setup();
    const { client, transport, store, token } = clientFor(backend, IDS.jamie);
    await client.start();
    assert.ok(Object.keys(prefixed(store)).length > 5);
    assert.ok(!JSON.stringify(store.snapshot()).includes(token), 'tokens are never cached');
    transport.setOnline(false);
    expectOk(await client.createEvent(draft(IDS.family), op()));
    transport.setOnline(true);
    await client.whenIdle();
    await client.signOut();
    assert.deepEqual(prefixed(store), {});
    const state = client.getSyncState();
    assert.equal(state.pendingOperations, 0);
    assert.equal(state.conflicts.length, 0);
    assert.equal(reason(expectErr(backend.getSession(token), 'unauthorized'), 'auth'), 'invalid_token');
    expectErr(await client.listEvents({ window: WINDOW }), 'unauthorized');
  });

  test('clear() works offline and discards pending operations', async () => {
    const { backend } = setup();
    const { client, transport, store } = clientFor(backend, IDS.jamie);
    await client.start();
    transport.setOnline(false);
    const d = draft(IDS.family);
    expectOk(await client.createEvent(d, op()));
    await client.clear();
    assert.deepEqual(prefixed(store), {});
    expectErr(await client.listEvents({ window: WINDOW }), 'offline');
    transport.setOnline(true);
    await client.whenIdle();
    assert.equal(backend.inspect.event(d.id), undefined, 'cleared operations are never replayed');
  });

  test('revocation: a removed partner’s client wipes its cache on next contact', async () => {
    const { backend, tokens } = setup();
    const sam = clientFor(backend, IDS.sam);
    await sam.client.start();
    expectOk(backend.removePartner(tokens.jamie));
    const e = expectErr(await sam.client.sync(), 'unauthorized');
    assert.equal(reason(e, 'auth'), 'membership_revoked');
    assert.deepEqual(prefixed(sam.store), {});
  });

  test('an expired token keeps queued writes until the user signs in again', async () => {
    const { backend } = setup();
    let token = backend.auth.issueToken(IDS.jamie);
    const transport = createInProcessTransport(backend, { getToken: () => token });
    const client = createSyncClient({ transport, store: createMemoryKeyValueStore(), realtime: false });
    await client.start();
    expectOk(backend.signOut(token));
    const d = draft(IDS.family);
    expectOk(await client.createEvent(d, op()));
    assert.equal(client.getSyncState().pendingOperations, 1);
    assert.equal(reason(client.getLastError()!, 'auth'), 'invalid_token');
    token = backend.auth.issueToken(IDS.jamie);
    expectOk(await client.sync());
    assert.equal(client.getSyncState().pendingOperations, 0);
    assert.ok(backend.inspect.event(d.id));
  });

  test('a different account on the same device never sees or replays the previous cache', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    jamie.transport.setOnline(false);
    const d = draft(IDS.family, { title: 'Jamie offline secret' });
    expectOk(await jamie.client.createEvent(d, op()));
    jamie.client.dispose();
    const outsider = connectLocalClient(backend, IDS.outsider, { realtime: false, store: jamie.store });
    // First call is a read, before start(): the cached identity is verified before anything is served or sent.
    const calendars = expectOk(await outsider.client.listCalendars());
    assert.ok(calendars.every((c) => c.householdId === IDS.otherHousehold));
    assert.equal(outsider.transport.delivered.createEvent, undefined, 'queued op was not replayed under another identity');
    assert.equal(backend.inspect.event(d.id), undefined);
    assert.ok(!JSON.stringify(jamie.store.snapshot()).includes('Jamie offline secret'));
    const events = await visible(outsider.client, true);
    assert.ok([...events.values()].every((e) => e.householdId === IDS.otherHousehold));
  });
});

describe('persisted cache is a trust boundary', () => {
  test('corrupted entries are dropped and repaired by a full re-pull', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    jamie.client.dispose();
    await jamie.store.set(`${PREFIX}event:${EVENTS.familyDinner.id}`, '{"title":"tampered","role":"owner"}');
    await jamie.store.set(`${PREFIX}event:${EVENTS.samEarly.id}`, 'not json');
    await jamie.store.set(`${PREFIX}queue`, JSON.stringify([{ operationId: uuid(), kind: 'create', draft: { title: 'no id' }, seq: 1, enqueuedAt: 'x', attempts: 0 }]));
    const transport = createInProcessTransport(backend, { getToken: () => jamie.token, online: false });
    const client = createSyncClient({ transport, store: jamie.store, realtime: false });
    await client.start();
    let view = await visible(client);
    assert.ok(!view.has(EVENTS.familyDinner.id) && !view.has(EVENTS.samEarly.id));
    assert.equal(client.getSyncState().pendingOperations, 0);
    assert.equal(client.getRejectedOperations().length, 1, 'unreadable queued change is reported, not sent');
    transport.setOnline(true);
    await client.whenIdle();
    view = await visible(client);
    assert.equal(view.get(EVENTS.familyDinner.id)?.title, EVENTS.familyDinner.title);
    assert.ok(view.has(EVENTS.samEarly.id));
  });
});
