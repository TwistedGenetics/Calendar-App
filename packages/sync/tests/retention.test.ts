// ADR-021 deleted-event retention (contract v0.3 rule 6): tombstones stay whole for
// the retention period (default 30 days, 7-365), then are purged on the server and in
// client caches. Restoring a purged event is not_found / restore_expired; a client
// whose cursor predates the purge re-pulls in full and never resurrects a purged
// event; a create cannot reuse a purged ID. Synthetic data only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, ChangeSet, EventDraft } from '@synclife/contracts';
import { FIXTURE_ZONE, IDS } from '@synclife/contracts/fixtures';
import { connectLocalClient, createFixtureSeed, createMemoryBackend } from '@synclife/sync';
import type { MemoryKeyValueStore } from '@synclife/sync';
import { DAY, ManualClock, WINDOW, expectErr, expectOk, op, rev, uuid } from './helpers';

const PREFIX = 'synclife.sync.v1:';
const draft = (): EventDraft =>
  ({ id: uuid(), calendarId: IDS.family, title: 'Picnic (synthetic)', kind: 'social', timing: 'timed', start: '2026-12-20T12:00:00Z', end: '2026-12-20T14:00:00Z', zone: FIXTURE_ZONE, notes: 'Bring the blanket (synthetic)' }) as EventDraft;
/** Backend and clients on one manual clock; seed tokens outlive the test's months. */
function world() {
  const clock = new ManualClock();
  const backend = createMemoryBackend({ seed: createFixtureSeed(), clock: clock.now, sessionTtlMinutes: 400 * 24 * 60 });
  const tokens = { jamie: backend.auth.issueToken(IDS.jamie), sam: backend.auth.issueToken(IDS.sam), outsider: backend.auth.issueToken(IDS.outsider) };
  const client = (userId: string) => connectLocalClient<MemoryKeyValueStore>(backend, userId, { realtime: false, clock: clock.now });
  return { clock, backend, tokens, client };
}

async function listed(c: { listEvents: (q: { window: typeof WINDOW; includeDeleted?: boolean }) => Promise<unknown> }) {
  const r = (await c.listEvents({ window: WINDOW, includeDeleted: true })) as { ok: true; value: CalendarEvent[] } | { ok: false };
  if (!r.ok) assert.fail('listEvents failed');
  return new Map(r.value.map((e) => [e.id, e]));
}

describe('retention on the server (core)', () => {
  test('restorable within the period; purged after it: restore_expired, no reuse of the ID; Session.retention says how long', async () => {
    const { backend, clock, tokens } = world();
    assert.deepEqual(expectOk(backend.getSession(tokens.jamie)).retention, { deletedEventDays: 30 });
    const kept = expectOk(backend.createEvent(tokens.jamie, draft(), op()));
    expectOk(backend.deleteEvent(tokens.jamie, kept.id, rev(1)));
    clock.advance(29 * DAY);
    backend.maintenance();
    assert.ok(backend.inspect.event(kept.id)?.deletedAt, 'day 29: the tombstone is kept');
    expectOk(backend.restoreEvent(tokens.sam, kept.id, rev(2)), 'day 29: still restorable');

    const gone = expectOk(backend.createEvent(tokens.jamie, draft(), op()));
    expectOk(backend.deleteEvent(tokens.jamie, gone.id, rev(1)));
    clock.advance(30 * DAY + 1000);
    assert.ok(backend.maintenance().tombstones >= 1);
    assert.equal(backend.inspect.event(gone.id), undefined, 'the tombstone and its content are gone');
    assert.equal(expectErr(backend.restoreEvent(tokens.jamie, gone.id, rev(2)), 'not_found').reason, 'restore_expired');
    assert.equal(expectErr(backend.applyBatch(tokens.jamie, { batchId: uuid(), operations: [{ op: 'restore', id: gone.id, expectedRevision: 2 }] }, op()), 'not_found').reason, 'restore_expired', 'an import undo too');
    assert.equal(expectErr(backend.updateEvent(tokens.jamie, gone.id, { title: 'x' }, rev(2)), 'not_found').reason, 'restore_expired');
    expectErr(backend.createEvent(tokens.jamie, { ...draft(), id: gone.id }, op()), 'invalid', 'a purged ID is never reused');
    const outsider = expectErr(backend.restoreEvent(tokens.outsider, gone.id, rev(2)), 'not_found');
    assert.notEqual(outsider.reason, 'restore_expired', 'another household learns nothing');
  });

  test('a series tombstone that a remaining event still names is kept until that event goes too', () => {
    const { backend, clock, tokens } = world();
    const series = expectOk(backend.createEvent(tokens.jamie, { ...draft(), title: 'Swim (synthetic series)', recurrence: { freq: 'weekly', interval: 1 } } as EventDraft, op()));
    const moved = expectOk(backend.createEvent(tokens.jamie, { ...draft(), title: 'Swim (moved, synthetic)', recurrenceOf: { seriesId: series.id, originalStartDate: '2026-12-27' } } as EventDraft, op()));
    expectOk(backend.deleteEvent(tokens.jamie, series.id, rev(1)));
    clock.advance(31 * DAY);
    backend.maintenance();
    assert.ok(backend.inspect.event(series.id)?.deletedAt, 'the series is still named by a live event');
    expectOk(backend.updateEvent(tokens.sam, moved.id, { notes: 'Still editable (synthetic)' }, rev(1)), 'the remaining event stays editable');
    expectOk(backend.deleteEvent(tokens.sam, moved.id, rev(2)));
    clock.advance(31 * DAY);
    backend.maintenance();
    assert.deepEqual([backend.inspect.event(series.id), backend.inspect.event(moved.id)], [undefined, undefined], 'both go once the occurrence is old too');
    assert.equal(expectErr(backend.restoreEvent(tokens.jamie, moved.id, rev(3)), 'not_found').reason, 'restore_expired');
  });

  test('the period is configurable within 7-365 days', () => {
    const clock = new ManualClock();
    const week = createMemoryBackend({ seed: createFixtureSeed(), clock: clock.now, deletedEventRetentionDays: 7 });
    const t = week.auth.issueToken(IDS.jamie);
    assert.deepEqual(expectOk(week.getSession(t)).retention, { deletedEventDays: 7 });
    const e = expectOk(week.createEvent(t, draft(), op()));
    expectOk(week.deleteEvent(t, e.id, rev(1)));
    clock.advance(7 * DAY + 1000);
    week.maintenance();
    assert.equal(week.inspect.event(e.id), undefined, 'purged after 7 days');
    for (const bad of [6, 366, 30.5]) assert.throws(() => createMemoryBackend({ deletedEventRetentionDays: bad }), /retention/);
  });
});

describe('retention in clients', () => {
  test('a cursor older than the purge forces a full re-pull: the purged event is not resurrected, subscribers see it go', async () => {
    const { backend, clock, client } = world();
    const jamie = client(IDS.jamie);
    const sam = client(IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const e = expectOk(await jamie.client.createEvent(draft(), op()));
    expectOk(await sam.client.sync());
    assert.ok((await listed(sam.client)).get(e.id), 'Sam has it live');
    // Sam goes quiet; Jamie deletes it; the period passes and the server purges.
    expectOk(await jamie.client.deleteEvent(e.id, rev(1)));
    clock.advance(31 * DAY);
    backend.maintenance();
    const seen: ChangeSet[] = [];
    sam.client.subscribe((c) => seen.push(c));
    expectOk(await sam.client.sync());
    assert.equal((await listed(sam.client)).get(e.id), undefined, 'not in the cache, live or deleted');
    assert.equal(sam.store.snapshot()[`${PREFIX}event:${e.id}`], undefined, 'nor persisted');
    assert.ok(seen.some((c) => c.events.some((x) => x.id === e.id && x.deletedAt)), 'subscribers were told it is gone');
    const other = expectOk(await jamie.client.createEvent(draft(), op()));
    expectOk(await sam.client.sync());
    assert.ok((await listed(sam.client)).get(other.id), 'and syncing goes on normally');
  });

  test('a client also drops its own expired tombstones; restoring one locally is restore_expired and queues nothing', async () => {
    const { clock, client } = world();
    const jamie = client(IDS.jamie);
    await jamie.client.start();
    const e = expectOk(await jamie.client.createEvent(draft(), op()));
    expectOk(await jamie.client.deleteEvent(e.id, rev(1)));
    clock.advance(31 * DAY);
    jamie.transport.setOnline(false);
    assert.equal(expectErr(await jamie.client.restoreEvent(e.id, rev(2)), 'not_found').reason, 'restore_expired');
    assert.equal(jamie.client.getSyncState().pendingOperations, 0);
    jamie.transport.setOnline(true);
    expectOk(await jamie.client.sync());
    assert.equal((await listed(jamie.client)).get(e.id), undefined, 'the cached tombstone was purged too');
  });

  test('a restore queued before the period ended but replayed after the purge is refused (restore_expired), never resurrected', async () => {
    const { backend, clock, client } = world();
    const jamie = client(IDS.jamie);
    await jamie.client.start();
    const e = expectOk(await jamie.client.createEvent(draft(), op()));
    expectOk(await jamie.client.deleteEvent(e.id, rev(1)));
    clock.advance(29 * DAY);
    jamie.transport.setOnline(false);
    expectOk(await jamie.client.restoreEvent(e.id, rev(2)), 'day 29, offline: queued');
    clock.advance(2 * DAY);
    backend.maintenance();
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    const state = jamie.client.getSyncState();
    assert.equal(state.pendingOperations, 0);
    assert.deepEqual(state.rejected?.map((r) => [r.kind, r.eventIds, r.error.reason]), [['restore', [e.id], 'restore_expired']]);
    assert.equal(backend.inspect.event(e.id), undefined);
    assert.equal((await listed(jamie.client)).get(e.id), undefined, 'the optimistic restore was retracted');
  });
});
