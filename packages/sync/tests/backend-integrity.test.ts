// Data integrity on the authoritative backend: optimistic concurrency,
// idempotent retries, atomic batches, change feed, tombstones and clock skew.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENTS, IDS, SCENARIOS } from '@synclife/contracts/fixtures';
import { DAY, WINDOW, draft, expectErr, expectOk, op, rev, setup } from './helpers';

describe('optimistic concurrency', () => {
  test(SCENARIOS.conflictingEdits, () => {
    const { backend, tokens } = setup();
    const dinner = EVENTS.familyDinner;
    const first = expectOk(backend.updateEvent(tokens.jamie, dinner.id, { title: 'Dinner (Jamie)' }, rev(1)));
    assert.equal(first.revision, 2);
    const e = expectErr(backend.updateEvent(tokens.sam, dinner.id, { title: 'Dinner (Sam)' }, rev(1)), 'conflict');
    const current = e.current as typeof first;
    assert.equal(current.revision, 2);
    assert.equal(current.title, 'Dinner (Jamie)');
    assert.equal(backend.inspect.event(dinner.id)?.title, 'Dinner (Jamie)', 'never silently overwritten');
    // A stale delete is a conflict too.
    expectErr(backend.deleteEvent(tokens.sam, dinner.id, rev(1)), 'conflict');
    assert.equal(backend.inspect.event(dinner.id)?.deletedAt, undefined);
  });

  test('tombstones (v0.2): delete is idempotent; any update of a tombstone conflicts; restore is explicit', () => {
    const { backend, tokens } = setup();
    const dinner = EVENTS.familyDinner;
    const t = expectOk(backend.deleteEvent(tokens.jamie, dinner.id, rev(1)));
    assert.equal(t.revision, 2);
    assert.deepEqual(expectOk(backend.deleteEvent(tokens.sam, dinner.id, rev(1))), t, 'second delete returns the same tombstone');
    const c = expectErr(backend.updateEvent(tokens.sam, dinner.id, { title: 'Still on?' }, rev(1)), 'conflict');
    assert.ok((c.current as { deletedAt?: string }).deletedAt);
    const atTombstone = expectErr(backend.updateEvent(tokens.sam, dinner.id, { title: 'Back on' }, rev(2)), 'conflict');
    assert.equal(atTombstone.reason, 'event_deleted', 'an update at the tombstone revision no longer revives it');
    assert.ok(backend.inspect.event(dinner.id)?.deletedAt);
    expectErr(backend.restoreEvent(tokens.sam, dinner.id, rev(1)), 'conflict');
    expectErr(backend.restoreEvent(tokens.outsider, dinner.id, rev(2)), 'unauthorized');
    const restored = expectOk(backend.restoreEvent(tokens.sam, dinner.id, rev(2)));
    assert.equal(restored.id, dinner.id);
    assert.equal(restored.deletedAt, undefined);
    assert.equal(restored.revision, 3);
    assert.equal(expectErr(backend.restoreEvent(tokens.sam, dinner.id, rev(3)), 'conflict').reason, 'not_deleted');
    assert.equal(expectOk(backend.updateEvent(tokens.sam, dinner.id, { title: 'Back on' }, rev(3))).revision, 4);
  });
});

describe('idempotent retries', () => {
  test(SCENARIOS.retryIsIdempotent, () => {
    const { backend, tokens } = setup();
    const d = draft(IDS.family);
    const meta = op();
    const before = backend.inspect.eventCount(IDS.household);
    const pos = backend.inspect.feedPosition(IDS.household);
    const a = expectOk(backend.createEvent(tokens.jamie, d, meta));
    const b = expectOk(backend.createEvent(tokens.jamie, d, meta));
    assert.deepEqual(b, a);
    assert.equal(backend.inspect.eventCount(IDS.household), before + 1);
    assert.equal(backend.inspect.feedPosition(IDS.household), pos + 1);
  });

  test('a retried update after success returns the stored result, not a conflict', () => {
    const { backend, tokens } = setup();
    const meta = rev(1);
    const a = expectOk(backend.updateEvent(tokens.jamie, EVENTS.familyDinner.id, { title: 'Moved' }, meta));
    const b = expectOk(backend.updateEvent(tokens.jamie, EVENTS.familyDinner.id, { title: 'Moved' }, meta));
    assert.deepEqual(b, a);
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.revision, 2);
  });

  test('an operation ID reused for a different request is rejected; IDs are scoped per user', () => {
    const { backend, tokens } = setup();
    const meta = op();
    const jamieEvent = expectOk(backend.createEvent(tokens.jamie, draft(IDS.family), meta));
    expectErr(backend.createEvent(tokens.jamie, draft(IDS.family), meta), 'invalid');
    // Sam using the same operation ID neither replays nor learns about Jamie's request.
    const samEvent = expectOk(backend.createEvent(tokens.sam, draft(IDS.family), meta));
    assert.notEqual(samEvent.id, jamieEvent.id);
    assert.equal(samEvent.createdBy, IDS.sam);
  });
});

describe('atomic batches', () => {
  test('one failing operation rolls back the whole batch', () => {
    const { backend, tokens } = setup();
    const pos = backend.inspect.feedPosition(IDS.household);
    const count = backend.inspect.eventCount();
    const created = draft(IDS.family);
    const e = expectErr(
      backend.applyBatch(
        tokens.jamie,
        {
          batchId: crypto.randomUUID(),
          operations: [
            { op: 'create', draft: created },
            { op: 'update', id: EVENTS.jamieOffice.id, patch: { title: 'Office (moved)' }, expectedRevision: 1 },
            { op: 'delete', id: EVENTS.familyDinner.id, expectedRevision: 5 },
          ],
        },
        op(),
      ),
      'conflict',
    );
    assert.equal(e.issues?.[0]?.path, 'operations.2');
    assert.equal(backend.inspect.event(created.id), undefined);
    assert.equal(backend.inspect.event(EVENTS.jamieOffice.id)?.title, 'Office');
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.deletedAt, undefined);
    assert.equal(backend.inspect.feedPosition(IDS.household), pos, 'feed did not advance');
    assert.equal(backend.inspect.eventCount(), count);

    // Unauthorised operation in the middle: also nothing applied.
    const ok1 = draft(IDS.jamieWork);
    expectErr(
      backend.applyBatch(
        tokens.jamie,
        { batchId: crypto.randomUUID(), operations: [{ op: 'create', draft: ok1 }, { op: 'create', draft: draft(IDS.samWork) }, { op: 'create', draft: draft(IDS.family) }] },
        op(),
      ),
      'unauthorized',
    );
    assert.equal(backend.inspect.event(ok1.id), undefined);
  });

  test('a successful batch applies every operation in order and is idempotent on retry', () => {
    const { backend, tokens } = setup();
    const pos = backend.inspect.feedPosition(IDS.household);
    const d = draft(IDS.samWork, { kind: 'shift', shiftCode: 'E', title: 'Early' });
    const batch = {
      batchId: crypto.randomUUID(),
      operations: [
        { op: 'create', draft: d },
        { op: 'update', id: d.id, patch: { title: 'Early (confirmed)' }, expectedRevision: 1 },
        { op: 'delete', id: EVENTS.samNight.id, expectedRevision: 1 },
      ],
    };
    const meta = op();
    const r = expectOk(backend.applyBatch(tokens.sam, batch, meta));
    assert.deepEqual(r.events.map((e) => e.revision), [1, 2, 2]);
    assert.equal(backend.inspect.event(d.id)?.title, 'Early (confirmed)');
    assert.ok(backend.inspect.event(EVENTS.samNight.id)?.deletedAt);
    assert.equal(backend.inspect.feedPosition(IDS.household), pos + 2, 'one feed entry per touched event');
    assert.deepEqual(expectOk(backend.applyBatch(tokens.sam, batch, meta)), r);
    assert.equal(backend.inspect.feedPosition(IDS.household), pos + 2);
  });

  test('batch shape is strict', () => {
    const { backend, tokens } = setup();
    expectErr(backend.applyBatch(tokens.jamie, { batchId: crypto.randomUUID(), operations: [] }, op()), 'invalid');
    expectErr(backend.applyBatch(tokens.jamie, { batchId: crypto.randomUUID(), operations: [{ op: 'create', draft: draft(IDS.family) }], role: 'x' }, op()), 'invalid');
    expectErr(backend.applyBatch(tokens.jamie, { batchId: crypto.randomUUID(), operations: [{ op: 'purge', id: EVENTS.familyDinner.id }] }, op()), 'invalid');
    expectErr(
      backend.applyBatch(tokens.jamie, { batchId: crypto.randomUUID(), operations: [{ op: 'create', draft: { ...draft(IDS.family), createdBy: IDS.sam } }] }, op()),
      'invalid',
    );
  });
});

describe('change feed and tombstones', () => {
  test('cursor is monotonic and deletes propagate as tombstones', () => {
    const { backend, tokens } = setup();
    const initial = expectOk(backend.pullChanges(tokens.sam, null));
    const tomb = initial.events.find((e) => e.id === EVENTS.deletedAppointment.id);
    assert.ok(tomb?.deletedAt, 'existing tombstones are part of the initial pull');
    assert.equal(expectOk(backend.pullChanges(tokens.sam, initial.cursor)).events.length, 0);

    expectOk(backend.deleteEvent(tokens.jamie, EVENTS.familyDinner.id, rev(1)));
    const created = expectOk(backend.createEvent(tokens.jamie, draft(IDS.family), op()));
    const next = expectOk(backend.pullChanges(tokens.sam, initial.cursor));
    assert.deepEqual(next.events.map((e) => e.id), [EVENTS.familyDinner.id, created.id]);
    assert.ok(next.events[0]!.deletedAt);
    assert.notEqual(next.cursor, initial.cursor);
    // Deleted events are hidden from normal reads but available to sync clients.
    assert.ok(!expectOk(backend.listEvents(tokens.sam, { window: WINDOW })).some((e) => e.id === EVENTS.familyDinner.id));
    assert.ok(expectOk(backend.listEvents(tokens.sam, { window: WINDOW, includeDeleted: true })).some((e) => e.id === EVENTS.familyDinner.id));
  });

  test('malformed or future cursors are rejected', () => {
    const { backend, tokens } = setup();
    expectErr(backend.pullChanges(tokens.jamie, 'garbage'), 'invalid');
    expectErr(backend.pullChanges(tokens.jamie, `${IDS.household}:999999`), 'invalid');
    expectErr(backend.pullChanges(tokens.jamie, 42), 'invalid');
  });
});

describe('clock skew: timestamps are server-assigned and never used for ordering', () => {
  test('server clock moving backwards does not reorder or hide changes', () => {
    const { backend, clock, tokens } = setup();
    const start = expectOk(backend.pullChanges(tokens.sam, null)).cursor;
    const a = expectOk(backend.createEvent(tokens.jamie, draft(IDS.family, { title: 'A' }), op()));
    clock.advance(-365 * DAY);
    const b = expectOk(backend.createEvent(tokens.jamie, draft(IDS.family, { title: 'B' }), op()));
    assert.ok(Date.parse(b.createdAt) < Date.parse(a.createdAt), 'clock went backwards');
    const feed = expectOk(backend.pullChanges(tokens.sam, start));
    assert.deepEqual(feed.events.map((e) => e.title), ['A', 'B'], 'feed order is commit order');
    const afterA = expectOk(backend.pullChanges(tokens.sam, start));
    assert.equal(afterA.events.length, 2);
  });

  test('client-supplied timestamps are rejected and server time is used', () => {
    const { backend, clock, tokens } = setup();
    expectErr(backend.createEvent(tokens.jamie, { ...draft(IDS.family), createdAt: '2030-01-01T00:00:00Z' }, op()), 'invalid');
    expectErr(backend.updateEvent(tokens.jamie, EVENTS.familyDinner.id, { updatedAt: '2030-01-01T00:00:00Z' }, rev(1)), 'invalid');
    const e = expectOk(backend.createEvent(tokens.jamie, draft(IDS.family), op()));
    assert.equal(e.createdAt, clock.now());
    assert.equal(e.updatedAt, clock.now());
  });
});

describe('validation on merge', () => {
  test('end must follow start, also after a partial patch', () => {
    const { backend, tokens } = setup();
    expectErr(backend.createEvent(tokens.jamie, draft(IDS.family, { end: '2026-12-10T09:00:00Z' }), op()), 'invalid');
    expectErr(backend.updateEvent(tokens.jamie, EVENTS.familyDinner.id, { end: '2026-12-03T19:00:00Z' }, rev(1)), 'invalid');
  });

  test('switching timed -> all-day requires the full new timing and drops the old one', () => {
    const { backend, tokens } = setup();
    expectErr(backend.updateEvent(tokens.jamie, EVENTS.familyDinner.id, { timing: 'all-day' }, rev(1)), 'invalid');
    expectErr(backend.updateEvent(tokens.jamie, EVENTS.familyDinner.id, { startDate: '2026-12-03', endDate: '2026-12-04' }, rev(1)), 'invalid');
    const e = expectOk(backend.updateEvent(tokens.jamie, EVENTS.familyDinner.id, { timing: 'all-day', startDate: '2026-12-03', endDate: '2026-12-04' }, rev(1)));
    assert.equal(e.timing, 'all-day');
    assert.ok(!('start' in e) && !('end' in e));
  });

  test('optional fields are cleared with null on the wire', () => {
    const { backend, tokens } = setup();
    const e = expectOk(backend.updateEvent(tokens.jamie, EVENTS.jamieOffice.id, { location: null, breakMinutes: null }, rev(1)));
    assert.ok(!('location' in e) && !('breakMinutes' in e));
  });

  test('recurrence exceptions must point at a series in the same calendar', () => {
    const { backend, tokens } = setup();
    const link = { seriesId: EVENTS.samEarly.id, originalStartDate: '2026-12-01' };
    expectErr(backend.createEvent(tokens.jamie, draft(IDS.family, { recurrenceOf: link }), op()), 'invalid');
    expectOk(backend.createEvent(tokens.jamie, draft(IDS.family, { recurrenceOf: { seriesId: EVENTS.binsSeries.id, originalStartDate: '2026-12-30' } }), op()));
  });

  test('window filter keeps overlapping and recurring events', () => {
    const { backend, tokens } = setup();
    const list = expectOk(backend.listEvents(tokens.jamie, { window: { start: '2027-01-06T00:00:00Z', end: '2027-01-07T00:00:00Z' } }));
    assert.deepEqual(list.map((e) => e.id), [EVENTS.binsSeries.id], 'only the weekly series reaches into January');
    expectErr(backend.listEvents(tokens.jamie, { window: { start: '2027-01-07T00:00:00Z', end: '2027-01-06T00:00:00Z' } }), 'invalid');
    expectErr(backend.listEvents(tokens.jamie, { window: WINDOW, extra: true }), 'invalid');
  });
});
