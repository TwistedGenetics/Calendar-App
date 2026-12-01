import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_EVENTS, AUTHZ_MATRIX, EVENTS, IDS, OUTSIDER_CALENDAR } from '@synclife/contracts/fixtures';
import { parseCalendarEvent } from '@synclife/contracts';
import type { CalendarEvent, ChangeSet, EventDraft, Result, SyncState } from '@synclife/contracts';
import { createMockRepository, MockServer } from '../../src/adapters/mockRepository';
import { fixtureWorld } from '../../src/data/world';
import { sequentialUuids } from '../../src/domain/ids';

// Contract fixtures (shared with every stream) on a frozen server clock.
const CLOCK = '2026-12-01T10:30:00Z';
const newServer = () => new MockServer(fixtureWorld(ALL_EVENTS), { now: () => CLOCK });
const USERS = { jamie: IDS.jamie, sam: IDS.sam, outsider: IDS.outsider } as const;
const CALS = { jamieWork: IDS.jamieWork, samWork: IDS.samWork, family: IDS.family } as const;
const DECEMBER = { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' };
/** A live (non-deleted, non-recurring) December fixture event in each calendar. */
const TARGET = { jamieWork: EVENTS.jamieOffice, samWork: EVENTS.samEarly, family: EVENTS.familyDinner } as const;

const id = sequentialUuids('d000');
const draft = (calendarId: string, extra: Partial<EventDraft> = {}): EventDraft =>
  ({ id: id(), calendarId, title: 'Test event', kind: 'other', timing: 'timed', start: '2026-12-10T10:00:00Z', end: '2026-12-10T11:00:00Z', zone: 'Europe/London', ...extra }) as EventDraft;
const op = () => ({ operationId: id() });
const code = <T>(r: Result<T>) => (r.ok ? 'ok' : r.error.code);
function value<T>(r: Result<T>): T {
  if (!r.ok) assert.fail(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.value;
}

test('AUTHZ_MATRIX: reads and writes for Jamie, Sam and an outsider on all three calendars', async () => {
  for (const row of AUTHZ_MATRIX) {
    const label = `${row.actor} on ${row.calendar}`;
    const repo = createMockRepository(newServer(), USERS[row.actor], { newId: id });
    const calendarId = CALS[row.calendar];
    const target = TARGET[row.calendar];

    const read = await repo.listEvents({ window: DECEMBER, calendarIds: [calendarId] });
    assert.equal(code(read), row.read ? 'ok' : 'unauthorized', `read ${label}`);
    if (read.ok) assert.ok(read.value.some((e) => e.id === target.id), `read ${label} returns its events`);
    const feed = value(await repo.pullChanges(null));
    assert.equal(feed.events.some((e) => e.calendarId === calendarId), row.read, `change feed ${label}`);

    const expected = row.write ? 'ok' : 'unauthorized';
    assert.equal(code(await repo.createEvent(draft(calendarId), op())), expected, `create ${label}`);
    assert.equal(code(await repo.updateEvent(target.id, { title: 'Changed' }, { ...op(), expectedRevision: 1 })), expected, `update ${label}`);
    const del = await repo.deleteEvent(target.id, { ...op(), expectedRevision: row.write ? 2 : 1 });
    assert.equal(code(del), expected, `delete ${label}`);
  }
});

test('membership comes from the signed-in identity; outsiders see only their own household', async () => {
  const server = newServer();
  const outsider = createMockRepository(server, IDS.outsider, { newId: id });
  const calendars = value(await outsider.listCalendars());
  assert.deepEqual(calendars.map((c) => c.id), [OUTSIDER_CALENDAR.id]);
  const jamie = createMockRepository(server, IDS.jamie, { newId: id });
  const session = value(await jamie.getSession());
  assert.equal(session.householdId, IDS.household);
  assert.deepEqual(session.members.map((m) => m.userId), [IDS.jamie, IDS.sam]);
  // Cross-household: Jamie can neither read nor write the outsider's calendar.
  assert.equal(code(await jamie.listEvents({ window: DECEMBER, calendarIds: [OUTSIDER_CALENDAR.id] })), 'unauthorized');
  assert.equal(code(await jamie.createEvent(draft(OUTSIDER_CALENDAR.id), op())), 'unauthorized');
  // A user in no household at all gets nothing.
  const stranger = createMockRepository(server, '00000000-0000-4000-8000-0000000001ff', { newId: id });
  assert.equal(code(await stranger.getSession()), 'unauthorized');
  assert.equal(code(await stranger.createEvent(draft(IDS.family), op())), 'unauthorized');
});

test('role tampering: server-managed or unknown fields in drafts and patches are rejected as invalid', async () => {
  const repo = createMockRepository(newServer(), IDS.jamie, { newId: id });
  for (const smuggled of [{ householdId: IDS.otherHousehold }, { createdBy: IDS.sam }, { revision: 9 }, { role: 'owner' }]) {
    const r = await repo.createEvent({ ...draft(IDS.family), ...smuggled } as EventDraft, op());
    assert.equal(code(r), 'invalid', JSON.stringify(smuggled));
  }
  const patch = await repo.updateEvent(EVENTS.familyDinner.id, { role: 'owner' } as never, { ...op(), expectedRevision: 1 });
  assert.equal(code(patch), 'invalid');
  const move = await repo.updateEvent(EVENTS.familyDinner.id, { calendarId: IDS.jamieWork } as never, { ...op(), expectedRevision: 1 });
  assert.equal(code(move), 'invalid', 'calendar cannot change through an update');
  const bad = await repo.createEvent(draft(IDS.family, { end: '2026-12-10T09:00:00Z' }), op());
  assert.equal(code(bad), 'invalid', 'end before start');
  if (!bad.ok) assert.equal(bad.error.issues?.[0]?.path, 'end');
});

test('SCENARIOS.conflictingEdits: second writer from revision 1 gets conflict with the current event, never overwritten', async () => {
  const server = newServer();
  const jamie = createMockRepository(server, IDS.jamie, { newId: id });
  const sam = createMockRepository(server, IDS.sam, { newId: id });
  const first = value(await jamie.updateEvent(EVENTS.familyDinner.id, { location: 'Bella Cucina' }, { ...op(), expectedRevision: 1 }));
  assert.equal(first.revision, 2);
  const second = await sam.updateEvent(EVENTS.familyDinner.id, { title: 'Dinner moved' }, { ...op(), expectedRevision: 1 });
  assert.equal(code(second), 'conflict');
  if (!second.ok) assert.deepEqual(second.error.current, first);
  assert.equal(value(server.getEvent(IDS.jamie, EVENTS.familyDinner.id)).title, EVENTS.familyDinner.title, 'not overwritten');
  const conflicts = sam.getSyncState().conflicts;
  assert.equal(conflicts.length, 1, 'recorded for explicit resolution');
  assert.equal(conflicts[0]!.remote.revision, 2);
  assert.deepEqual(conflicts[0]!.local, { kind: 'update', patch: { title: 'Dinner moved' } });
});

test('SCENARIOS.retryIsIdempotent: same operation ID returns the same event and writes once', async () => {
  const server = newServer();
  const repo = createMockRepository(server, IDS.jamie, { newId: id });
  const d = draft(IDS.family);
  const meta = op();
  const a = value(await repo.createEvent(d, meta));
  const b = value(await repo.createEvent(d, meta));
  assert.deepEqual(a, b);
  const listed = value(await repo.listEvents({ window: DECEMBER }));
  assert.equal(listed.filter((e) => e.id === d.id).length, 1);
  // Reusing the ID for a different change is refused rather than silently applied.
  assert.equal(code(await repo.createEvent({ ...d, title: 'Other' }, meta)), 'invalid');
  // An update retried after the event moved on still returns its original result.
  const upd = { ...op(), expectedRevision: 1 };
  const u1 = value(await repo.updateEvent(d.id, { title: 'Renamed' }, upd));
  value(await repo.updateEvent(d.id, { notes: 'later' }, { ...op(), expectedRevision: 2 }));
  assert.deepEqual(value(await repo.updateEvent(d.id, { title: 'Renamed' }, upd)), u1);
  assert.equal(code(await repo.createEvent(d, { operationId: 'not-a-uuid' })), 'invalid');
});

test('applyBatch is atomic: one failing operation means nothing is stored', async () => {
  const server = newServer();
  const repo = createMockRepository(server, IDS.jamie, { newId: id });
  const before = value(await repo.pullChanges(null)).cursor;
  const created = draft(IDS.family);
  const stale = await repo.applyBatch(
    { batchId: id(), operations: [{ op: 'create', draft: created }, { op: 'update', id: EVENTS.familyDinner.id, patch: { title: 'x' }, expectedRevision: 7 }] },
    op(),
  );
  assert.equal(code(stale), 'conflict');
  if (!stale.ok) assert.equal(stale.error.issues?.[0]?.path, 'operations.1');
  const denied = await repo.applyBatch({ batchId: id(), operations: [{ op: 'create', draft: created }, { op: 'create', draft: draft(IDS.samWork) }] }, op());
  assert.equal(code(denied), 'unauthorized');
  assert.equal(value(await repo.pullChanges(before)).events.length, 0, 'no change reached the feed');
  assert.equal(code(server.getEvent(IDS.jamie, created.id)), 'not_found');

  const ok = value(
    await repo.applyBatch(
      {
        batchId: id(),
        operations: [
          { op: 'create', draft: created },
          { op: 'update', id: EVENTS.familyDinner.id, patch: { title: 'Dinner (batch)' }, expectedRevision: 1 },
          { op: 'delete', id: EVENTS.jamieOffice.id, expectedRevision: 1 },
        ],
      },
      op(),
    ),
  );
  assert.deepEqual(ok.events.map((e) => [e.id, e.revision, !!e.deletedAt]), [
    [created.id, 1, false],
    [EVENTS.familyDinner.id, 2, false],
    [EVENTS.jamieOffice.id, 2, true],
  ]);
  assert.equal(value(await repo.pullChanges(before)).events.length, 3);
});

test('deletes are soft: tombstones are hidden from lists but synced through the change feed', async () => {
  const repo = createMockRepository(newServer(), IDS.sam, { newId: id });
  const live = value(await repo.listEvents({ window: DECEMBER }));
  assert.ok(!live.some((e) => e.id === EVENTS.deletedAppointment.id), 'fixture tombstone hidden');
  const cursor = value(await repo.pullChanges(null)).cursor;
  const tomb = value(await repo.deleteEvent(EVENTS.samEarly.id, { ...op(), expectedRevision: 1 }));
  assert.equal(tomb.revision, 2);
  assert.equal(tomb.deletedAt, CLOCK);
  assert.equal(tomb.updatedBy, IDS.sam);
  assert.ok(parseCalendarEvent(tomb).ok, 'tombstone is a valid contract event');
  assert.ok(!value(await repo.listEvents({ window: DECEMBER })).some((e) => e.id === tomb.id));
  assert.ok(value(await repo.listEvents({ window: DECEMBER, includeDeleted: true })).some((e) => e.id === tomb.id));
  assert.deepEqual(value(await repo.pullChanges(cursor)).events, [tomb]);
  assert.equal(code(await repo.updateEvent(tomb.id, { title: 'x' }, { ...op(), expectedRevision: 2 })), 'not_found');
  assert.equal(code(await repo.updateEvent(tomb.id, { title: 'x' }, { ...op(), expectedRevision: 1 })), 'conflict');
});

test('subscribe delivers the partner’s changes; pullChanges is cursor based', async () => {
  const server = newServer();
  const jamie = createMockRepository(server, IDS.jamie, { newId: id });
  const sam = createMockRepository(server, IDS.sam, { newId: id });
  const seen: ChangeSet[] = [];
  const off = jamie.subscribe((c) => seen.push(c));
  const cursor = value(await jamie.pullChanges(null)).cursor;
  const made = value(await sam.createEvent(draft(IDS.family, { title: 'From Sam' }), op()));
  assert.deepEqual(seen.flatMap((c) => c.events), [made]);
  const since = value(await jamie.pullChanges(cursor));
  assert.deepEqual(since.events, [made]);
  assert.notEqual(since.cursor, cursor);
  assert.equal(value(await jamie.pullChanges(since.cursor)).events.length, 0);
  assert.equal(code(await jamie.pullChanges('mock:999999')), 'invalid');
  off();
  value(await sam.createEvent(draft(IDS.family), op()));
  assert.equal(seen.length, 1, 'no delivery after unsubscribe');
});

test('SCENARIOS.offlineReplay: offline writes queue, replay in order on reconnect, batches need a connection', async () => {
  const server = newServer();
  const jamie = createMockRepository(server, IDS.jamie, { newId: id });
  const sam = createMockRepository(server, IDS.sam, { newId: id });
  const states: SyncState[] = [];
  jamie.onSyncState((s) => states.push(s));
  await jamie.setOnline(false);
  assert.equal(jamie.getSyncState().status, 'offline');

  const d = draft(IDS.family, { title: 'Offline plan' });
  const created = value(await jamie.createEvent(d, op()));
  const edited = value(await jamie.updateEvent(d.id, { title: 'Offline plan (edited)' }, { ...op(), expectedRevision: created.revision }));
  value(await jamie.deleteEvent(EVENTS.familyDinner.id, { ...op(), expectedRevision: 1 }));
  assert.equal(jamie.getSyncState().pendingOperations, 3);
  assert.equal(code(server.getEvent(IDS.sam, d.id)), 'not_found', 'nothing reached the server yet');
  assert.ok(value(await jamie.listEvents({ window: DECEMBER })).some((e) => e.title === 'Offline plan (edited)'), 'optimistic local view');
  assert.equal(code(await jamie.createEvent(draft(IDS.samWork), op())), 'unauthorized', 'checked locally with the same rules');
  assert.equal(code(await jamie.applyBatch({ batchId: id(), operations: [{ op: 'create', draft: draft(IDS.family) }] }, op())), 'offline');
  assert.equal(code(await jamie.pullChanges(null)), 'offline');

  await jamie.setOnline(true);
  assert.deepEqual(
    states.map((s) => s.status),
    ['offline', 'offline', 'offline', 'offline', 'syncing', 'online'],
  );
  const after = jamie.getSyncState();
  assert.equal(after.pendingOperations, 0);
  assert.equal(after.conflicts.length, 0);
  assert.deepEqual(value(server.getEvent(IDS.sam, d.id)), { ...edited, updatedAt: CLOCK });
  assert.ok(value(server.getEvent(IDS.sam, EVENTS.familyDinner.id)).deletedAt, 'delete replayed');
  assert.ok(value(await sam.pullChanges(null)).events.some((e) => e.id === EVENTS.familyDinner.id && e.deletedAt), 'partner sees the tombstone');
});

test('offline edit that conflicts on replay is surfaced, then resolved explicitly (keep mine / keep theirs)', async () => {
  const server = newServer();
  const jamie = createMockRepository(server, IDS.jamie, { newId: id });
  const sam = createMockRepository(server, IDS.sam, { newId: id });
  const delivered: CalendarEvent[] = [];
  jamie.subscribe((c) => delivered.push(...c.events));
  await jamie.setOnline(false);
  value(await jamie.updateEvent(EVENTS.familyDinner.id, { notes: 'Bring dessert' }, { ...op(), expectedRevision: 1 }));
  const theirs = value(await sam.updateEvent(EVENTS.familyDinner.id, { location: 'Trattoria' }, { ...op(), expectedRevision: 1 }));
  await jamie.setOnline(true);
  const [conflict] = jamie.getSyncState().conflicts;
  assert.ok(conflict, 'conflict recorded, not silently resolved');
  assert.deepEqual(conflict.remote, theirs);
  assert.deepEqual(delivered.at(-1), theirs, 'local view now shows the authoritative version');

  const kept = value(await jamie.resolveConflict(conflict.operationId, { choose: 'local' }));
  assert.equal(kept.revision, 3);
  assert.equal(kept.notes, 'Bring dessert');
  assert.equal(kept.location, 'Trattoria', 'my change is applied on top of theirs');
  assert.equal(jamie.getSyncState().conflicts.length, 0);
  assert.equal(code(await jamie.resolveConflict(conflict.operationId, { choose: 'local' })), 'not_found');

  // Keep theirs: the local change is dropped and nothing is written.
  const r = await sam.updateEvent(EVENTS.familyDinner.id, { title: 'Stale' }, { ...op(), expectedRevision: 2 });
  assert.equal(code(r), 'conflict');
  const opId = sam.getSyncState().conflicts[0]!.operationId;
  assert.deepEqual(value(await sam.resolveConflict(opId, { choose: 'remote' })), kept);
  assert.equal(value(server.getEvent(IDS.sam, EVENTS.familyDinner.id)).revision, 3);
});

test('calendar rename (proposed ui-001): owner-only for work calendars, either partner for Family, revision checked', async () => {
  const server = newServer();
  const jamie = createMockRepository(server, IDS.jamie, { newId: id });
  const sam = createMockRepository(server, IDS.sam, { newId: id });
  assert.equal(code(await sam.updateCalendar(IDS.jamieWork, { name: 'Mine now' }, { ...op(), expectedRevision: 1 })), 'unauthorized');
  const renamed = value(await jamie.updateCalendar(IDS.jamieWork, { name: 'Jamie Office' }, { ...op(), expectedRevision: 1 }));
  assert.equal(renamed.revision, 2);
  assert.equal(code(await jamie.updateCalendar(IDS.jamieWork, { name: 'Again' }, { ...op(), expectedRevision: 1 })), 'conflict');
  assert.equal(code(await sam.updateCalendar(IDS.family, { name: 'Home' }, { ...op(), expectedRevision: 1 })), 'ok');
  assert.equal(code(await jamie.updateCalendar(IDS.family, { name: '' }, { ...op(), expectedRevision: 2 })), 'invalid');
  assert.equal(code(await jamie.updateCalendar(IDS.family, { ownerId: IDS.jamie } as never, { ...op(), expectedRevision: 2 })), 'invalid');
  const feed = value(await sam.pullChanges(null));
  assert.equal(feed.calendars.find((c) => c.id === IDS.jamieWork)!.name, 'Jamie Office');
});
