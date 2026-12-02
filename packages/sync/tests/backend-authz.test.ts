// Direct API ("backend called without the client") authorisation tests:
// AUTHZ_MATRIX CRUD for Jamie, Sam and the outsider, role tampering and
// cross-household isolation. Identity comes only from the token.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTHZ_MATRIX, EVENTS, IDS, OUTSIDER_CALENDAR, SCENARIOS } from '@synclife/contracts/fixtures';
import { SYNC_IDS } from '@synclife/sync';
import { USER, WINDOW, draft, expectErr, expectOk, op, reason, rev, setup } from './helpers';

const TARGET = { jamieWork: EVENTS.jamieOffice, samWork: EVENTS.samEarly, family: EVENTS.familyDinner } as const;

describe('AUTHZ_MATRIX via direct API calls', () => {
  for (const row of AUTHZ_MATRIX) {
    test(`${row.actor} on ${row.calendar}: read=${row.read} write=${row.write}`, () => {
      const { backend, tokens } = setup();
      const token = tokens[row.actor];
      const calendarId = IDS[row.calendar];
      const target = TARGET[row.calendar];

      // Read: filtered list, unfiltered list, calendar list and change feed all agree.
      const filtered = backend.listEvents(token, { window: WINDOW, calendarIds: [calendarId] });
      if (row.read) assert.ok(expectOk(filtered).some((e) => e.id === target.id));
      else expectErr(filtered, 'unauthorized');
      const all = expectOk(backend.listEvents(token, { window: WINDOW, includeDeleted: true }));
      assert.equal(all.some((e) => e.calendarId === calendarId), row.read);
      const calendars = expectOk(backend.listCalendars(token));
      assert.equal(calendars.some((c) => c.id === calendarId), row.read);
      const feed = expectOk(backend.pullChanges(token, null));
      assert.equal(feed.events.some((e) => e.calendarId === calendarId), row.read);
      assert.equal(feed.calendars.some((c) => c.id === calendarId), row.read);

      // Create.
      const d = draft(calendarId);
      const created = backend.createEvent(token, d, op());
      if (row.write) {
        const e = expectOk(created);
        assert.equal(e.createdBy, USER[row.actor], 'author comes from the token');
        assert.equal(e.householdId, IDS.household, 'household comes from the calendar');
        assert.equal(e.revision, 1);
      } else {
        expectErr(created, 'unauthorized');
        assert.equal(backend.inspect.event(d.id), undefined);
      }

      // Update an existing event in the calendar.
      const updated = backend.updateEvent(token, target.id, { title: 'Changed by test' }, rev(target.revision));
      if (row.write) {
        const e = expectOk(updated);
        assert.equal(e.revision, target.revision + 1);
        assert.equal(e.updatedBy, USER[row.actor]);
        assert.equal(e.createdBy, target.createdBy, 'author is immutable');
      } else {
        expectErr(updated, 'unauthorized');
        assert.equal(backend.inspect.event(target.id)?.title, target.title);
      }

      // Delete (soft): returns a tombstone.
      const expected = row.write ? target.revision + 1 : target.revision;
      const deleted = backend.deleteEvent(token, target.id, rev(expected));
      if (row.write) {
        const t = expectOk(deleted);
        assert.ok(t.deletedAt);
        assert.equal(t.revision, expected + 1);
      } else {
        expectErr(deleted, 'unauthorized');
        assert.equal(backend.inspect.event(target.id)?.deletedAt, undefined);
      }

      // Batch writes follow the same rule.
      const batch = backend.applyBatch(token, { batchId: crypto.randomUUID(), operations: [{ op: 'create', draft: draft(calendarId) }] }, op());
      if (row.write) expectOk(batch);
      else expectErr(batch, 'unauthorized');
    });
  }
});

describe('role tampering (SCENARIOS.roleTampering)', () => {
  test(SCENARIOS.roleTampering, () => {
    const { backend, tokens } = setup();
    const base = draft(IDS.family);
    for (const [key, value] of Object.entries({
      role: 'owner',
      householdId: IDS.otherHousehold,
      createdBy: IDS.sam,
      updatedBy: IDS.sam,
      revision: 99,
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2030-01-01T00:00:00Z',
      deletedAt: '2026-12-01T00:00:00Z',
      ownerId: IDS.jamie,
    })) {
      const e = expectErr(backend.createEvent(tokens.jamie, { ...base, [key]: value }, op()), 'invalid', `draft with ${key}`);
      assert.ok(e.issues && e.issues.length > 0);
    }
    assert.equal(backend.inspect.event(base.id), undefined);
  });

  test('patches cannot touch ids, calendar, author, revision, household, tombstone or roles', () => {
    const { backend, tokens } = setup();
    const target = EVENTS.familyDinner;
    for (const [key, value] of Object.entries({
      id: crypto.randomUUID(),
      calendarId: IDS.jamieWork,
      householdId: IDS.otherHousehold,
      createdBy: IDS.sam,
      updatedBy: IDS.sam,
      revision: 7,
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2030-01-01T00:00:00Z',
      deletedAt: null,
      role: 'admin',
    })) {
      expectErr(backend.updateEvent(tokens.sam, target.id, { title: 'x', [key]: value }, rev(1)), 'invalid', `patch with ${key}`);
    }
    expectErr(backend.updateEvent(tokens.sam, target.id, {}, rev(1)), 'invalid', 'empty patch');
    expectErr(backend.updateEvent(tokens.sam, target.id, { title: null }, rev(1)), 'invalid', 'required field cannot be cleared');
    assert.equal(backend.inspect.event(target.id)?.revision, 1);
  });

  test('write metadata is strict: no user, role or household can be smuggled in', () => {
    const { backend, tokens } = setup();
    expectErr(backend.createEvent(tokens.sam, draft(IDS.jamieWork), { operationId: crypto.randomUUID(), userId: IDS.jamie }), 'invalid');
    expectErr(backend.createEvent(tokens.sam, draft(IDS.jamieWork), { operationId: crypto.randomUUID(), role: 'owner' }), 'invalid');
    expectErr(backend.updateEvent(tokens.sam, EVENTS.jamieOffice.id, { title: 'x' }, { ...rev(1), actingAs: IDS.jamie }), 'invalid');
    expectErr(backend.createEvent(tokens.sam, draft(IDS.family), { operationId: 'not-a-uuid' }), 'invalid');
    // Without the smuggled field, Sam is still Sam: Jamie's work calendar stays read-only to him.
    expectErr(backend.createEvent(tokens.sam, draft(IDS.jamieWork), op()), 'unauthorized');
  });

  test('missing, forged and revoked tokens are rejected before anything else', () => {
    const { backend, tokens } = setup();
    for (const bad of ['', 'slt_forged', IDS.jamie, `${tokens.jamie}x`]) {
      const e = expectErr(backend.listEvents(bad, { window: WINDOW }), 'unauthorized');
      assert.equal(reason(e, 'auth'), 'invalid_token');
    }
    expectOk(backend.signOut(tokens.jamie));
    assert.equal(reason(expectErr(backend.createEvent(tokens.jamie, draft(IDS.family), op()), 'unauthorized'), 'auth'), 'invalid_token');
    // A fresh sign-in works again.
    const fresh = backend.auth.issueToken(IDS.jamie);
    expectOk(backend.getSession(fresh));
  });

  test('an event cannot be moved to a calendar the caller cannot write', () => {
    const { backend, tokens } = setup();
    // calendarId is not patchable at all, so a family event cannot be pushed into Sam's work calendar.
    expectErr(backend.updateEvent(tokens.jamie, EVENTS.familyDinner.id, { calendarId: IDS.samWork }, rev(1)), 'invalid');
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.calendarId, IDS.family);
  });
});

describe('cross-household isolation (SCENARIOS.crossHousehold)', () => {
  test(SCENARIOS.crossHousehold, () => {
    const { backend, tokens } = setup();
    const session = expectOk(backend.getSession(tokens.outsider));
    assert.equal(session.householdId, IDS.otherHousehold);
    for (const calendarId of [IDS.jamieWork, IDS.samWork, IDS.family]) {
      expectErr(backend.listEvents(tokens.outsider, { window: WINDOW, calendarIds: [calendarId] }), 'unauthorized');
      expectErr(backend.createEvent(tokens.outsider, draft(calendarId), op()), 'unauthorized');
    }
    for (const e of [EVENTS.jamieOffice, EVENTS.samEarly, EVENTS.familyDinner]) {
      expectErr(backend.updateEvent(tokens.outsider, e.id, { title: 'pwned' }, rev(e.revision)), 'unauthorized');
      expectErr(backend.deleteEvent(tokens.outsider, e.id, rev(e.revision)), 'unauthorized');
    }
    // Jamie cannot read or write the outsider's calendar.
    expectErr(backend.listEvents(tokens.jamie, { window: WINDOW, calendarIds: [OUTSIDER_CALENDAR.id] }), 'unauthorized');
    expectErr(backend.createEvent(tokens.jamie, draft(OUTSIDER_CALENDAR.id), op()), 'unauthorized');
    expectErr(backend.updateEvent(tokens.jamie, SYNC_IDS.outsiderEvent, { title: 'x' }, rev(1)), 'unauthorized');
    expectErr(
      backend.applyBatch(tokens.jamie, { batchId: crypto.randomUUID(), operations: [{ op: 'delete', id: SYNC_IDS.outsiderEvent, expectedRevision: 1 }] }, op()),
      'unauthorized',
    );
    assert.equal(backend.inspect.event(SYNC_IDS.outsiderEvent)?.title, 'Outsider shift');
    assert.equal(backend.inspect.event(EVENTS.familyDinner.id)?.title, EVENTS.familyDinner.title);
  });

  test('feeds and lists never mix households', () => {
    const { backend, tokens } = setup();
    const jamieFeed = expectOk(backend.pullChanges(tokens.jamie, null));
    assert.ok(jamieFeed.events.every((e) => e.householdId === IDS.household));
    assert.ok(!jamieFeed.events.some((e) => e.id === SYNC_IDS.outsiderEvent));
    assert.equal(jamieFeed.calendars.length, 3);
    const outsiderFeed = expectOk(backend.pullChanges(tokens.outsider, null));
    assert.deepEqual(outsiderFeed.events.map((e) => e.id), [SYNC_IDS.outsiderEvent]);
    assert.ok(outsiderFeed.calendars.every((c) => c.householdId === IDS.otherHousehold));
    // A cursor from the other household is refused rather than interpreted.
    const e = expectErr(backend.pullChanges(tokens.jamie, outsiderFeed.cursor), 'invalid');
    assert.equal(reason(e, 'cursor'), 'invalid_cursor');
  });

  test('reusing another household’s event ID discloses nothing about it', () => {
    const { backend, tokens } = setup();
    const e = expectErr(backend.createEvent(tokens.jamie, draft(IDS.family, { id: SYNC_IDS.outsiderEvent }), op()), 'invalid');
    assert.equal(e.current, undefined);
    assert.equal(e.reason, 'id_in_use', 'the same reason as a purged ID (sync-005)');
    assert.ok(!JSON.stringify(e).includes('Outsider shift'));
  });
});
