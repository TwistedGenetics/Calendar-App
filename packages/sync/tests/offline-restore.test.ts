// sync-004 (contract v0.3, approved in Review 02): an offline restoreEvent is
// checked and authorised locally, applied optimistically, queued durably under its
// operation ID and returns the optimistic event. On replay, a restore that meets a
// newer revision (the partner edited, re-deleted or restored the event) becomes a
// ConflictRecord with local { kind: 'restore' } and never overwrites. Resolution
// 'local' re-attempts the restore at the current revision (nothing to do if the
// event is already live); 'remote' keeps the server's version. Synthetic data only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, EventDraft } from '@synclife/contracts';
import { FIXTURE_ZONE, IDS } from '@synclife/contracts/fixtures';
import { connectLocalClient, createInProcessTransport, createSyncClient } from '@synclife/sync';
import type { MemoryBackend, MemoryKeyValueStore } from '@synclife/sync';
import { WINDOW, content, expectErr, expectOk, op, rev, setup, uuid } from './helpers';

const PREFIX = 'synclife.sync.v1:';

function family(extra: Partial<Record<string, unknown>> = {}): EventDraft {
  return {
    id: uuid(),
    calendarId: IDS.family,
    title: 'Dentist (synthetic)',
    kind: 'appointment',
    timing: 'timed',
    start: '2027-02-03T09:00:00Z',
    end: '2027-02-03T09:30:00Z',
    zone: FIXTURE_ZONE,
    location: 'High Street surgery (synthetic)',
    notes: 'Bring the reminder letter (synthetic)',
    ...extra,
  } as EventDraft;
}

function client(backend: MemoryBackend, userId: string) {
  return connectLocalClient<MemoryKeyValueStore>(backend, userId, { realtime: false });
}

function restart(backend: MemoryBackend, token: string, store: MemoryKeyValueStore, online: boolean) {
  const transport = createInProcessTransport(backend, { getToken: () => token, online });
  return { client: createSyncClient({ transport, store, realtime: false }), transport };
}

async function view(c: { listEvents: (q: { window: typeof WINDOW; includeDeleted?: boolean }) => Promise<unknown> }) {
  const r = (await c.listEvents({ window: WINDOW, includeDeleted: true })) as { ok: true; value: CalendarEvent[] } | { ok: false };
  if (!r.ok) assert.fail('listEvents failed');
  return new Map(r.value.map((e) => [e.id, e]));
}

/** Jamie creates and deletes a Family event; both devices know the tombstone (revision 2). */
async function deleted() {
  const { backend, tokens } = setup();
  const jamie = client(backend, IDS.jamie);
  const sam = client(backend, IDS.sam);
  await jamie.client.start();
  await sam.client.start();
  const original = expectOk(await jamie.client.createEvent(family(), op()));
  expectOk(await jamie.client.deleteEvent(original.id, rev(1)));
  expectOk(await sam.client.sync());
  return { backend, tokens, jamie, sam, original };
}

describe('offline restore: queue path', () => {
  test('optimistic, durable under its operation ID, idempotent, and replayed exactly after a restart mid-queue', async () => {
    const { backend, tokens, jamie, original } = await deleted();
    jamie.transport.setOnline(false);
    const meta = rev(2);
    const optimistic = expectOk(await jamie.client.restoreEvent(original.id, meta));
    assert.equal(optimistic.deletedAt, undefined);
    assert.deepEqual(content(optimistic), content(original), 'every field');
    const again = expectOk(await jamie.client.restoreEvent(original.id, meta));
    assert.deepEqual(again, optimistic, 'the same operation ID gives the same result');
    expectErr(await jamie.client.restoreEvent(original.id, { ...meta, expectedRevision: 1 }), 'invalid', 'the operation ID is not reusable for another request');
    // An edit made offline after the restore queues behind it.
    expectOk(await jamie.client.updateEvent(original.id, { title: 'Dentist, moved (synthetic)' }, rev(3)));
    const queue = JSON.parse(jamie.store.snapshot()[`${PREFIX}queue`]!) as { kind: string; operationId: string }[];
    assert.deepEqual(queue.map((q) => q.kind), ['restore', 'update']);
    assert.equal(queue[0]!.operationId, meta.operationId);

    // The app restarts while still offline: the queue and the optimistic view come back.
    jamie.client.dispose();
    const second = restart(backend, tokens.jamie, jamie.store, false);
    const offlineView = await view(second.client);
    assert.deepEqual(content(offlineView.get(original.id)), { ...content(original), title: 'Dentist, moved (synthetic)' });
    assert.equal(second.client.getSyncState().pendingOperations, 2);
    assert.ok(backend.inspect.event(original.id)?.deletedAt, 'nothing was sent');

    second.transport.setOnline(true);
    await second.client.whenIdle();
    const server = backend.inspect.event(original.id)!;
    assert.deepEqual([server.revision, server.deletedAt, server.title], [4, undefined, 'Dentist, moved (synthetic)']);
    assert.deepEqual({ ...content(server), title: original.title }, content(original), 'every other field came back');
    assert.deepEqual(second.client.getSyncState().conflicts, []);
    assert.equal(second.client.getSyncState().pendingOperations, 0);
  });

  test('a restore delivered but unanswered (lost response), then a restart: replayed once, not twice', async () => {
    const { backend, tokens, jamie, original } = await deleted();
    jamie.transport.injectFaults('drop-response');
    expectOk(await jamie.client.restoreEvent(original.id, rev(2)));
    assert.equal(backend.inspect.event(original.id)?.revision, 3, 'the server applied it');
    jamie.transport.setOnline(false);
    jamie.client.dispose();
    const second = restart(backend, tokens.jamie, jamie.store, true);
    expectOk(await second.client.start());
    assert.equal(backend.inspect.event(original.id)?.revision, 3, 'the replay was answered from the operation log');
    assert.deepEqual(second.client.getSyncState().conflicts, []);
    assert.deepEqual(content((await view(second.client)).get(original.id)), content(original));
  });

  test('checked and authorised locally: the partner’s work calendar, a live event, an unknown event', async () => {
    const { backend } = setup();
    const jamie = client(backend, IDS.jamie);
    const sam = client(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const work = expectOk(await sam.client.createEvent({ ...family(), calendarId: IDS.samWork, kind: 'shift' } as EventDraft, op()));
    expectOk(await sam.client.deleteEvent(work.id, rev(1)));
    expectOk(await jamie.client.sync());
    jamie.transport.setOnline(false);
    expectErr(await jamie.client.restoreEvent(work.id, rev(2)), 'unauthorized');
    const live = expectOk(await jamie.client.createEvent(family(), op()));
    assert.equal(expectErr(await jamie.client.restoreEvent(live.id, rev(1)), 'conflict').reason, 'not_deleted');
    expectErr(await jamie.client.restoreEvent(uuid(), rev(1)), 'not_found');
    assert.equal(jamie.client.getSyncState().pendingOperations, 1, 'only the create is queued');
  });
});

describe('offline restore: revision-aware conflicts (never overwrite)', () => {
  async function queuedRestoreThen(partner: (sam: ReturnType<typeof client>, id: string) => Promise<void>) {
    const ctx = await deleted();
    ctx.jamie.transport.setOnline(false);
    const meta = rev(2);
    expectOk(await ctx.jamie.client.restoreEvent(ctx.original.id, meta));
    await partner(ctx.sam, ctx.original.id);
    const before = ctx.backend.inspect.event(ctx.original.id)!;
    ctx.jamie.transport.setOnline(true);
    await ctx.jamie.client.whenIdle();
    const conflicts = ctx.jamie.client.getSyncState().conflicts;
    assert.equal(conflicts.length, 1);
    assert.deepEqual([conflicts[0]!.operationId, conflicts[0]!.local], [meta.operationId, { kind: 'restore' }]);
    assert.deepEqual(conflicts[0]!.remote, before, 'the record carries the server version');
    assert.ok(conflicts[0]!.base?.deletedAt, 'and the tombstone the restore started from');
    assert.deepEqual(ctx.backend.inspect.event(ctx.original.id), before, 'nothing was overwritten');
    assert.deepEqual((await view(ctx.jamie.client)).get(ctx.original.id), before, 'the server version is shown');
    return { ...ctx, meta, before };
  }

  test('the partner restored and edited it: conflict; "remote" keeps their version and sends nothing', async () => {
    const ctx = await queuedRestoreThen(async (sam, id) => {
      expectOk(await sam.client.restoreEvent(id, rev(2)));
      expectOk(await sam.client.updateEvent(id, { notes: 'Sam rebooked it (synthetic)' }, rev(3)));
    });
    const kept = expectOk(await ctx.jamie.client.resolveConflict(ctx.meta.operationId, { choose: 'remote' }));
    assert.deepEqual(kept, ctx.before);
    assert.deepEqual(ctx.backend.inspect.event(ctx.original.id), ctx.before);
    assert.deepEqual(ctx.jamie.client.getSyncState().conflicts, []);
  });

  test('the partner restored it: conflict; "local" finds it already back and writes nothing', async () => {
    const ctx = await queuedRestoreThen(async (sam, id) => {
      expectOk(await sam.client.restoreEvent(id, rev(2)));
    });
    const resolved = expectOk(await ctx.jamie.client.resolveConflict(ctx.meta.operationId, { choose: 'local' }));
    assert.deepEqual(resolved, ctx.before);
    assert.equal(ctx.backend.inspect.event(ctx.original.id)?.revision, 3, 'no write');
    assert.deepEqual(ctx.jamie.client.getSyncState().conflicts, []);
  });

  test('the partner restored and deleted it again: conflict; "local" restores at the current revision, every field intact', async () => {
    const ctx = await queuedRestoreThen(async (sam, id) => {
      expectOk(await sam.client.restoreEvent(id, rev(2)));
      expectOk(await sam.client.deleteEvent(id, rev(3)));
    });
    assert.equal(ctx.before.revision, 4);
    const restored = expectOk(await ctx.jamie.client.resolveConflict(ctx.meta.operationId, { choose: 'local' }));
    assert.deepEqual([restored.revision, restored.deletedAt], [5, undefined]);
    assert.deepEqual(content(ctx.backend.inspect.event(ctx.original.id)), content(ctx.original));
    assert.deepEqual(ctx.jamie.client.getSyncState().conflicts, []);
  });

  test('a restore and an edit queued behind it: the conflict folds them; "local" restores and applies the edit', async () => {
    const ctx = await deleted();
    ctx.jamie.transport.setOnline(false);
    const meta = rev(2);
    expectOk(await ctx.jamie.client.restoreEvent(ctx.original.id, meta));
    expectOk(await ctx.jamie.client.updateEvent(ctx.original.id, { title: 'Dentist, moved (synthetic)' }, rev(3)));
    expectOk(await ctx.sam.client.restoreEvent(ctx.original.id, rev(2)));
    expectOk(await ctx.sam.client.deleteEvent(ctx.original.id, rev(3)));
    ctx.jamie.transport.setOnline(true);
    await ctx.jamie.client.whenIdle();
    const [record] = ctx.jamie.client.getSyncState().conflicts;
    assert.deepEqual(record?.local, { kind: 'update', patch: { title: 'Dentist, moved (synthetic)' } });
    assert.equal(ctx.jamie.client.getSyncState().pendingOperations, 0, 'the follower was folded into the record');
    expectOk(await ctx.jamie.client.resolveConflict(meta.operationId, { choose: 'local' }));
    const server = ctx.backend.inspect.event(ctx.original.id)!;
    assert.deepEqual([server.deletedAt, server.title, server.revision], [undefined, 'Dentist, moved (synthetic)', 6]);
  });

  test('a stale local restore (the cache already knows a newer tombstone) is recorded without sending', async () => {
    const ctx = await deleted();
    expectOk(await ctx.sam.client.restoreEvent(ctx.original.id, rev(2)));
    expectOk(await ctx.sam.client.deleteEvent(ctx.original.id, rev(3)));
    expectOk(await ctx.jamie.client.sync());
    ctx.jamie.transport.setOnline(false);
    const meta = rev(2);
    expectErr(await ctx.jamie.client.restoreEvent(ctx.original.id, meta), 'conflict');
    assert.deepEqual(ctx.jamie.client.getSyncState().conflicts.map((c) => [c.operationId, c.local, c.remote.revision]), [[meta.operationId, { kind: 'restore' }, 4]]);
    assert.equal(ctx.jamie.client.getSyncState().pendingOperations, 0);
  });

  test('a restore conflict survives a restart', async () => {
    const ctx = await queuedRestoreThen(async (sam, id) => {
      expectOk(await sam.client.restoreEvent(id, rev(2)));
      expectOk(await sam.client.updateEvent(id, { notes: 'x (synthetic)' }, rev(3)));
    });
    await ctx.jamie.client.whenIdle();
    ctx.jamie.client.dispose();
    const second = restart(ctx.backend, ctx.tokens.jamie, ctx.jamie.store, false);
    expectOk(await second.client.start());
    assert.deepEqual(second.client.getSyncState().conflicts.map((c) => [c.operationId, c.local]), [[ctx.meta.operationId, { kind: 'restore' }]]);
  });
});
