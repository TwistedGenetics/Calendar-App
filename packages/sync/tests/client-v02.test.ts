// Contract v0.2 behaviour of the client (in-process transport): explicit restore,
// tombstone updates conflict, calendar renames, rejected-create retraction,
// SyncState.rejected / authProblem, change-feed paging and conflict bases.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, ChangeSet } from '@synclife/contracts';
import { EVENTS, IDS, SCENARIOS } from '@synclife/contracts/fixtures';
import { connectLocalClient, createFixtureSeed, createMemoryBackend } from '@synclife/sync';
import type { MemoryBackend, MemoryKeyValueStore } from '@synclife/sync';
import { ManualClock, WINDOW, draft, expectErr, expectOk, op, rev, setup, uuid } from './helpers';

function clientFor(backend: MemoryBackend, userId: string) {
  return connectLocalClient<MemoryKeyValueStore>(backend, userId, { realtime: false });
}

async function visible(client: { listEvents: (q: { window: typeof WINDOW; includeDeleted?: boolean }) => Promise<unknown> }, includeDeleted = false) {
  const r = (await client.listEvents({ window: WINDOW, includeDeleted })) as { ok: true; value: CalendarEvent[] } | { ok: false };
  if (!r.ok) assert.fail('listEvents failed');
  return new Map(r.value.map((e) => [e.id, e]));
}

describe('v0.2 restore and tombstones through the client', () => {
  test(SCENARIOS.restoreKeepsIdentity, async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    const seen: ChangeSet[] = [];
    jamie.client.subscribe((c) => seen.push(c));
    const dinner = EVENTS.familyDinner;
    const tomb = expectOk(await jamie.client.deleteEvent(dinner.id, rev(1)));
    assert.equal(tomb.revision, 2);
    // A stale restore (behind the tombstone) is a conflict, recorded with local { kind: 'restore' } (v0.3, sync-004).
    const stale = rev(1);
    expectErr(await jamie.client.restoreEvent(dinner.id, stale), 'conflict');
    assert.deepEqual(jamie.client.getSyncState().conflicts.map((c) => [c.operationId, c.local]), [[stale.operationId, { kind: 'restore' }]]);
    expectOk(await jamie.client.resolveConflict(stale.operationId, { choose: 'remote' }));
    const restored = expectOk(await jamie.client.restoreEvent(dinner.id, rev(2)));
    assert.equal(restored.id, dinner.id);
    assert.equal(restored.revision, 3);
    assert.equal(restored.deletedAt, undefined);
    assert.equal(restored.title, dinner.title, 'content is kept on the server and comes back');
    assert.equal(backend.inspect.event(dinner.id)?.revision, 3);
    assert.equal(backend.inspect.eventCount(IDS.household), 11, 'no new event was created');
    const last = seen.at(-1)!;
    assert.deepEqual(last.events.map((e) => [e.id, e.deletedAt]), [[dinner.id, undefined]], 'subscribers see the same event come back');
    const ev = (await visible(jamie.client)).get(dinner.id);
    assert.equal(ev?.revision, 3);
  });

  test('updating a tombstone is a conflict (recorded), and resolving with "local" restores then edits atomically', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    expectOk(await jamie.client.deleteEvent(EVENTS.familyDinner.id, rev(1)));
    const meta = rev(2);
    const e = expectErr(await jamie.client.updateEvent(EVENTS.familyDinner.id, { notes: 'Still on' }, meta), 'conflict');
    assert.equal(e.reason, 'event_deleted');
    const conflicts = jamie.client.getSyncState().conflicts;
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!.operationId, meta.operationId);
    const r = expectOk(await jamie.client.resolveConflict(meta.operationId, { choose: 'local' }));
    assert.equal(r.revision, 4, 'restore (3) + update (4)');
    assert.equal(r.notes, 'Still on');
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.deletedAt, undefined);
  });

  test('resolveConflict needs the server; a stale single write is recorded with its operation ID', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    const meta = rev(5);
    expectErr(await jamie.client.updateEvent(EVENTS.familyDinner.id, { title: 'Stale' }, meta), 'conflict');
    const c = jamie.client.getSyncState().conflicts[0]!;
    assert.equal(c.operationId, meta.operationId);
    // A retry with the same operation ID reports the same pending conflict.
    expectErr(await jamie.client.updateEvent(EVENTS.familyDinner.id, { title: 'Stale' }, meta), 'conflict');
    jamie.transport.setOnline(false);
    expectErr(await jamie.client.resolveConflict(c.operationId, { choose: 'local' }), 'offline');
    expectOk(await jamie.client.resolveConflict(c.operationId, { choose: 'remote' }), 'choosing remote works offline (nothing to send)');
    jamie.transport.setOnline(true);
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.title, EVENTS.familyDinner.title);
  });

  test('a replayed conflict carries the base version (three-way view)', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    jamie.transport.setOnline(false);
    expectOk(await jamie.client.updateEvent(EVENTS.familyDinner.id, { title: 'Jamie' }, rev(1)));
    expectOk(await sam.client.updateEvent(EVENTS.familyDinner.id, { notes: 'Sam' }, rev(1)));
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    const c = jamie.client.getSyncState().conflicts[0]!;
    assert.equal(c.base?.revision, 1);
    assert.equal(c.base?.title, EVENTS.familyDinner.title);
    assert.equal(c.remote.notes, 'Sam');
  });
});

describe('v0.2 calendars', () => {
  test('updateCalendar: either partner renames Family, only the owner renames a work calendar, revisions checked, online only', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const family = expectOk(await jamie.client.updateCalendar(IDS.family, { name: 'Home' }, rev(1)));
    assert.equal(family.name, 'Home');
    assert.equal(family.revision, 2);
    expectErr(await jamie.client.updateCalendar(IDS.samWork, { name: 'Mine now' }, rev(1)), 'unauthorized');
    expectErr(backend.updateCalendar(jamie.token, IDS.samWork, { name: 'Direct' }, rev(1)), 'unauthorized');
    expectErr(backend.updateCalendar(jamie.token, IDS.jamieWork, { name: 'x', color: '#000000' }, rev(1)), 'invalid');
    expectErr(backend.updateCalendar(jamie.token, IDS.outsiderWork, { name: 'x' }, rev(1)), 'unauthorized');
    const stale = expectErr(await sam.client.updateCalendar(IDS.family, { name: 'Ours' }, rev(1)), 'conflict');
    assert.equal((stale.current as { name: string }).name, 'Home');
    expectOk(await sam.client.sync());
    const cals = expectOk(await sam.client.listCalendars());
    assert.equal(cals.find((c) => c.id === IDS.family)?.name, 'Home');
    expectOk(await sam.client.updateCalendar(IDS.samWork, { name: 'Sam Rota' }, rev(1)));
    sam.transport.setOnline(false);
    expectErr(await sam.client.updateCalendar(IDS.family, { name: 'Offline' }, rev(2)), 'offline');
  });
});

describe('v0.2 rejected operations and auth problems', () => {
  test('an optimistic create the server rejects is retracted with a tombstone and listed in SyncState.rejected', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    await jamie.client.start();
    const seen: CalendarEvent[] = [];
    jamie.client.subscribe((c) => seen.push(...c.events));
    jamie.transport.setOnline(false);
    // Locally plausible, but the server checks that the series exists in the same calendar.
    const d = draft(IDS.family, { recurrenceOf: { seriesId: uuid(), originalStartDate: '2026-12-10' } });
    const optimistic = expectOk(await jamie.client.createEvent(d, op()));
    assert.equal(optimistic.id, d.id);
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    const state = jamie.client.getSyncState();
    assert.equal(state.pendingOperations, 0);
    assert.equal(state.rejected?.length, 1);
    assert.equal(state.rejected![0]!.kind, 'create');
    assert.deepEqual(state.rejected![0]!.eventIds, [d.id]);
    const retraction = seen.filter((e) => e.id === d.id).at(-1)!;
    assert.ok(retraction.deletedAt, 'subscribers receive a tombstone for the retracted create');
    assert.ok(!(await visible(jamie.client, true)).has(d.id));
    await jamie.client.dismissRejected(state.rejected![0]!.operationId);
    assert.equal(jamie.client.getSyncState().rejected?.length, 0);
  });

  test('authProblem: invalid_token keeps the queue; membership_revoked wipes the cache', async () => {
    const { backend } = setup();
    const jamie = clientFor(backend, IDS.jamie);
    const sam = clientFor(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    jamie.transport.setOnline(false);
    expectOk(await jamie.client.createEvent(draft(IDS.family), op()));
    expectOk(backend.signOut(jamie.token));
    jamie.transport.setOnline(true);
    await jamie.client.whenIdle();
    assert.equal(jamie.client.getSyncState().authProblem, 'invalid_token');
    assert.equal(jamie.client.getSyncState().pendingOperations, 1);

    expectOk(backend.removePartner(backend.auth.issueToken(IDS.jamie)));
    await sam.client.sync();
    const s = sam.client.getSyncState();
    assert.equal(s.authProblem, 'membership_revoked');
    assert.equal(expectErr(await sam.client.listCalendars(), 'unauthorized').reason, 'membership_revoked');
    assert.equal(Object.keys(sam.store.snapshot()).filter((k) => k.startsWith('synclife.sync.v1:event:')).length, 0, 'cache wiped');
  });
});

describe('v0.2 change-feed paging', () => {
  test('pullChanges pages with hasMore; sync() follows the pages to the end', async () => {
    const clock = new ManualClock();
    const backend = createMemoryBackend({ seed: createFixtureSeed(), clock: clock.now, pageSize: 4 });
    const token = backend.auth.issueToken(IDS.sam);
    let cursor: string | null = null;
    const ids: string[] = [];
    let pages = 0;
    for (;;) {
      const page: ChangeSet = expectOk(backend.pullChanges(token, cursor));
      pages++;
      assert.ok(page.events.length + page.calendars.length <= 4);
      ids.push(...page.events.map((e) => e.id), ...page.calendars.map((c) => c.id));
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    assert.equal(pages, 4, '3 calendars + 11 events in pages of 4');
    assert.equal(new Set(ids).size, 14);
    assert.equal(expectOk(backend.pullChanges(token, cursor)).events.length, 0);

    const sam = clientFor(backend, IDS.sam);
    expectOk(await sam.client.start());
    assert.equal((await visible(sam.client)).size, 10, 'every live event arrived across pages');
    assert.equal(expectOk(await sam.client.listCalendars()).length, 3);
  });
});
