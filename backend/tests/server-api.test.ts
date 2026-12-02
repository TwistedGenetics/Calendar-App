// The calendar API over real HTTP with direct requests (no client library):
// AUTHZ_MATRIX for Jamie, Sam and an outsider, role tampering, cross-household,
// conflicts, restore keeps identity, null clears, paging, export/restore,
// SQL-injection-shaped inputs, oversized and malformed bodies, CORS and headers.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Calendar, CalendarEvent, ChangeSet } from '@synclife/contracts';
import { AUTHZ_MATRIX, EVENTS, IDS, SCENARIOS } from '@synclife/contracts/fixtures';
import type { HouseholdBackup, RestoreSummary } from '@synclife/sync';
import { ORIGIN, api, errOf, okValue, op, rev, startTestServer, uuid } from './server-helpers';
import type { TestServer } from './server-helpers';

type Actor = 'jamie' | 'sam' | 'outsider';
const CAL = { jamieWork: IDS.jamieWork, samWork: IDS.samWork, family: IDS.family } as const;
const WINDOW = { start: '2026-01-01T00:00:00Z', end: '2027-12-31T00:00:00Z' };

function draft(calendarId: string, extra: Record<string, unknown> = {}) {
  return { id: uuid(), calendarId, title: 'Synthetic', kind: 'other', timing: 'timed', start: '2026-12-10T10:00:00Z', end: '2026-12-10T11:00:00Z', zone: 'Europe/London', ...extra };
}

async function withServer(fn: (t: TestServer, tokens: Record<Actor, string>) => Promise<void>, options: Parameters<typeof startTestServer>[0] = {}) {
  const t = await startTestServer(options);
  try {
    const tokens = { jamie: t.server.core.auth.issueToken(IDS.jamie), sam: t.server.core.auth.issueToken(IDS.sam), outsider: t.server.core.auth.issueToken(IDS.outsider) };
    await fn(t, tokens);
  } finally {
    await t.stop();
  }
}

describe('AUTHZ_MATRIX over HTTP (direct requests)', () => {
  let t: TestServer;
  let tokens: Record<Actor, string>;
  before(async () => {
    t = await startTestServer();
    tokens = { jamie: t.server.core.auth.issueToken(IDS.jamie), sam: t.server.core.auth.issueToken(IDS.sam), outsider: t.server.core.auth.issueToken(IDS.outsider) };
  });
  after(async () => {
    await t.stop();
  });

  for (const row of AUTHZ_MATRIX) {
    test(`${row.actor} on ${row.calendar}: read=${row.read} write=${row.write}`, async () => {
      const token = tokens[row.actor];
      const calendarId = CAL[row.calendar];
      const read = await api(t.url, 'POST', '/v1/events/query', { token, body: { query: { window: WINDOW, calendarIds: [calendarId] } } });
      if (row.read) assert.ok(okValue<CalendarEvent[]>(read).length > 0);
      else errOf(read, 403, 'unauthorized');

      // Create, update, delete, restore - each allowed exactly when `write` is.
      const d = draft(calendarId);
      const created = await api(t.url, 'POST', '/v1/events', { token, body: { draft: d, meta: op() } });
      const fixture = Object.values(EVENTS).find((e) => e.calendarId === calendarId && !e.deletedAt)!;
      const current = t.server.core.inspect.event(fixture.id)!;
      const updated = await api(t.url, 'PATCH', `/v1/events/${current.id}`, { token, body: { patch: { notes: `by ${row.actor}` }, meta: rev(current.revision) } });
      if (row.write) {
        okValue(created);
        const u = okValue<CalendarEvent>(updated);
        const del = okValue<CalendarEvent>(await api(t.url, 'POST', `/v1/events/${u.id}/delete`, { token, body: { meta: rev(u.revision) } }));
        const back = okValue<CalendarEvent>(await api(t.url, 'POST', `/v1/events/${u.id}/restore`, { token, body: { meta: rev(del.revision) } }));
        assert.equal(back.id, u.id);
      } else {
        errOf(created, 403, 'unauthorized');
        errOf(updated, 403, 'unauthorized');
        errOf(await api(t.url, 'POST', `/v1/events/${current.id}/delete`, { token, body: { meta: rev(current.revision) } }), 403);
        errOf(await api(t.url, 'POST', `/v1/events/${current.id}/restore`, { token, body: { meta: rev(current.revision) } }), 403);
        assert.equal(t.server.core.inspect.event(d.id), undefined);
      }
    });
  }

  test(`role tampering: ${SCENARIOS.roleTampering}`, async () => {
    for (const extra of [{ householdId: IDS.household }, { createdBy: IDS.sam }, { role: 'owner' }, { revision: 7 }, { deletedAt: '2026-12-01T00:00:00Z' }]) {
      errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, body: { draft: draft(IDS.samWork, extra), meta: op() } }), 400, 'invalid', JSON.stringify(extra));
    }
    errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, body: { draft: draft(IDS.family), meta: { ...op(), role: 'admin' } } }), 400);
    errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, body: { draft: draft(IDS.family), meta: op(), userId: IDS.sam } }), 400);
    errOf(await api(t.url, 'PATCH', `/v1/events/${EVENTS.samEarly.id}`, { token: tokens.jamie, body: { patch: { createdBy: IDS.jamie }, meta: rev(1) } }), 400);
    errOf(await api(t.url, 'PATCH', `/v1/events/${EVENTS.familyDinner.id}`, { token: tokens.jamie, body: { patch: { calendarId: IDS.jamieWork }, meta: rev(1) } }), 400);
    errOf(await api(t.url, 'PATCH', `/v1/calendars/${IDS.samWork}`, { token: tokens.jamie, body: { patch: { ownerId: IDS.jamie }, meta: rev(1) } }), 400);
    errOf(await api(t.url, 'PATCH', `/v1/calendars/${IDS.samWork}`, { token: tokens.jamie, body: { patch: { name: 'Mine' }, meta: rev(1) } }), 403);
  });

  test(`cross-household: ${SCENARIOS.crossHousehold}`, async () => {
    errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, body: { draft: draft(IDS.outsiderWork), meta: op() } }), 403);
    errOf(await api(t.url, 'POST', '/v1/events/query', { token: tokens.jamie, body: { query: { window: WINDOW, calendarIds: [IDS.outsiderWork] } } }), 403);
    const outsiderEvents = okValue<CalendarEvent[]>(await api(t.url, 'POST', '/v1/events/query', { token: tokens.outsider, body: { query: { window: WINDOW } } }));
    assert.ok(outsiderEvents.length > 0 && outsiderEvents.every((e) => e.householdId === IDS.otherHousehold));
    const target = outsiderEvents[0]!;
    errOf(await api(t.url, 'PATCH', `/v1/events/${target.id}`, { token: tokens.jamie, body: { patch: { title: 'x' }, meta: rev(target.revision) } }), 403);
    errOf(await api(t.url, 'PATCH', `/v1/events/${EVENTS.familyDinner.id}`, { token: tokens.outsider, body: { patch: { title: 'x' }, meta: rev(1) } }), 403);
    const feed = okValue<ChangeSet>(await api(t.url, 'GET', '/v1/changes', { token: tokens.outsider }));
    assert.ok(feed.events.every((e) => e.householdId === IDS.otherHousehold) && feed.calendars.every((c) => c.householdId === IDS.otherHousehold));
    errOf(await api(t.url, 'GET', `/v1/changes?cursor=${encodeURIComponent(okValue<ChangeSet>(await api(t.url, 'GET', '/v1/changes', { token: tokens.jamie })).cursor)}`, { token: tokens.outsider }), 400);
    const backup = okValue<HouseholdBackup>(await api(t.url, 'GET', '/v1/export', { token: tokens.outsider }));
    assert.equal(backup.household.id, IDS.otherHousehold);
  });
});

describe('integrity over HTTP', () => {
  test(`conflicting edits: ${SCENARIOS.conflictingEdits}`, () =>
    withServer(async (t, tokens) => {
      const first = okValue<CalendarEvent>(await api(t.url, 'PATCH', `/v1/events/${EVENTS.familyDinner.id}`, { token: tokens.jamie, body: { patch: { title: 'Jamie' }, meta: rev(1) } }));
      assert.equal(first.revision, 2);
      const second = errOf(await api(t.url, 'PATCH', `/v1/events/${EVENTS.familyDinner.id}`, { token: tokens.sam, body: { patch: { title: 'Sam' }, meta: rev(1) } }), 409, 'conflict');
      assert.equal((second.current as CalendarEvent).title, 'Jamie');
      // Retry with the same operation ID is idempotent (same result, one write).
      const meta = op();
      const d = draft(IDS.family);
      const a = okValue<CalendarEvent>(await api(t.url, 'POST', '/v1/events', { token: tokens.sam, body: { draft: d, meta } }));
      const b = okValue<CalendarEvent>(await api(t.url, 'POST', '/v1/events', { token: tokens.sam, body: { draft: d, meta } }));
      assert.deepEqual(a, b);
      assert.equal(errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.sam, body: { draft: { ...d, title: 'Other' }, meta } }), 400).reason, 'operation_id_reused');
    }));

  test(`restore keeps identity: ${SCENARIOS.restoreKeepsIdentity}`, () =>
    withServer(async (t, tokens) => {
      const before = okValue<ChangeSet>(await api(t.url, 'GET', '/v1/changes', { token: tokens.sam }));
      const tomb = okValue<CalendarEvent>(await api(t.url, 'POST', `/v1/events/${EVENTS.familyDinner.id}/delete`, { token: tokens.jamie, body: { meta: rev(1) } }));
      assert.equal(tomb.revision, 2);
      assert.equal(errOf(await api(t.url, 'PATCH', `/v1/events/${EVENTS.familyDinner.id}`, { token: tokens.jamie, body: { patch: { title: 'x' }, meta: rev(2) } }), 409).reason, 'event_deleted');
      const back = okValue<CalendarEvent>(await api(t.url, 'POST', `/v1/events/${EVENTS.familyDinner.id}/restore`, { token: tokens.jamie, body: { meta: rev(2) } }));
      assert.deepEqual([back.id, back.revision, back.deletedAt], [EVENTS.familyDinner.id, 3, undefined]);
      const feed = okValue<ChangeSet>(await api(t.url, 'GET', `/v1/changes?cursor=${encodeURIComponent(before.cursor)}`, { token: tokens.sam }));
      assert.deepEqual(feed.events.map((e) => [e.id, e.revision, e.deletedAt]), [[EVENTS.familyDinner.id, 3, undefined]], 'one event coming back, not a new one');
      // Batch restore op too.
      const t2 = okValue<CalendarEvent>(await api(t.url, 'POST', `/v1/events/${EVENTS.lakeDistrict.id}/delete`, { token: tokens.sam, body: { meta: rev(1) } }));
      const batch = okValue<{ events: CalendarEvent[] }>(
        await api(t.url, 'POST', '/v1/batches', {
          token: tokens.sam,
          body: { batch: { batchId: uuid(), operations: [{ op: 'restore', id: t2.id, expectedRevision: 2 }, { op: 'update', id: t2.id, patch: { notes: 'Back on' }, expectedRevision: 3 }] }, meta: op() },
        }),
      );
      assert.deepEqual(batch.events.map((e) => e.revision), [3, 4]);
    }));

  test(`null clears: ${SCENARIOS.clearOptionalField}`, () =>
    withServer(async (t, tokens) => {
      const e = okValue<CalendarEvent>(await api(t.url, 'PATCH', `/v1/events/${EVENTS.jamieOffice.id}`, { token: tokens.jamie, body: { patch: { location: null, breakMinutes: null }, meta: rev(1) } }));
      assert.ok(!('location' in e) && !('breakMinutes' in e));
      assert.equal(t.server.core.inspect.event(EVENTS.jamieOffice.id)?.location, undefined);
      errOf(await api(t.url, 'PATCH', `/v1/events/${EVENTS.jamieOffice.id}`, { token: tokens.jamie, body: { patch: { title: null }, meta: rev(2) } }), 400);
      errOf(await api(t.url, 'PATCH', `/v1/events/${EVENTS.jamieOffice.id}`, { token: tokens.jamie, body: { patch: {}, meta: rev(2) } }), 400);
      const renamed = okValue<Calendar>(await api(t.url, 'PATCH', `/v1/calendars/${IDS.family}`, { token: tokens.sam, body: { patch: { name: 'Home' }, meta: rev(1) } }));
      assert.equal(renamed.revision, 2);
    }));

  test('change feed pages with hasMore over HTTP', () =>
    withServer(
      async (t, tokens) => {
        let cursor: string | null = null;
        let pages = 0;
        const ids = new Set<string>();
        for (;;) {
          const page: ChangeSet = okValue<ChangeSet>(await api(t.url, 'GET', `/v1/changes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { token: tokens.jamie }));
          pages++;
          for (const e of page.events) ids.add(e.id);
          for (const c of page.calendars) ids.add(c.id);
          cursor = page.cursor;
          if (!page.hasMore) break;
          assert.equal(page.events.length + page.calendars.length, 5);
        }
        assert.equal(pages, 3);
        assert.equal(ids.size, 14);
      },
      { pageSize: 5 },
    ));
});

describe('export and restore (JSON backup)', () => {
  test('round trip: the caller’s writable calendars return to the backup; the partner’s work calendar is untouched', () =>
    withServer(async (t, tokens) => {
      const backup = okValue<HouseholdBackup>(await api(t.url, 'GET', '/v1/export', { token: tokens.jamie }));
      assert.equal(backup.format, 'synclife.household-backup');
      assert.equal(backup.calendars.length, 3);
      assert.equal(backup.events.length, 11, 'tombstones included');
      const text = JSON.stringify(backup);
      for (const secret of ['password', 'token', 'email', 'slt_']) assert.ok(!text.includes(secret), `backup contains ${secret}`);

      // Changes after the backup.
      okValue(await api(t.url, 'PATCH', `/v1/events/${EVENTS.familyDinner.id}`, { token: tokens.sam, body: { patch: { title: 'Changed later' }, meta: rev(1) } }));
      okValue(await api(t.url, 'POST', `/v1/events/${EVENTS.jamieOffice.id}/delete`, { token: tokens.jamie, body: { meta: rev(1) } }));
      const added = draft(IDS.family, { title: 'Added later' });
      okValue(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, body: { draft: added, meta: op() } }));
      okValue(await api(t.url, 'PATCH', `/v1/events/${EVENTS.samEarly.id}`, { token: tokens.sam, body: { patch: { title: 'Sam changed' }, meta: rev(1) } }));
      okValue(await api(t.url, 'PATCH', `/v1/calendars/${IDS.family}`, { token: tokens.sam, body: { patch: { name: 'Renamed' }, meta: rev(1) } }));

      const summary = okValue<RestoreSummary>(await api(t.url, 'POST', '/v1/restore', { token: tokens.jamie, body: { backup, meta: op() } }));
      assert.deepEqual(summary.skippedCalendars, [IDS.samWork]);
      assert.equal(summary.restoredEvents, 2, 'dinner title and office revived');
      assert.equal(summary.tombstonedEvents, 1, 'the event added later');
      assert.equal(summary.renamedCalendars, 1);
      const dinner = t.server.core.inspect.event(EVENTS.familyDinner.id)!;
      assert.equal(dinner.title, EVENTS.familyDinner.title);
      assert.equal(dinner.revision, 3, 'a new revision, same identity');
      assert.equal(t.server.core.inspect.event(EVENTS.jamieOffice.id)!.deletedAt, undefined);
      assert.ok(t.server.core.inspect.event(added.id)!.deletedAt, 'non-destructive: tombstoned, still restorable');
      assert.equal(t.server.core.inspect.event(EVENTS.samEarly.id)!.title, 'Sam changed', 'partner work calendar untouched');
      assert.equal(dinner.updatedBy, IDS.jamie, 'server-managed fields come from the server');

      // A second identical restore changes nothing.
      const again = okValue<RestoreSummary>(await api(t.url, 'POST', '/v1/restore', { token: tokens.jamie, body: { backup, meta: op() } }));
      assert.equal(again.restoredEvents + again.tombstonedEvents, 0);

      // Another household's backup, tampered fields and the outsider are refused.
      const other = okValue<HouseholdBackup>(await api(t.url, 'GET', '/v1/export', { token: tokens.outsider }));
      assert.equal(errOf(await api(t.url, 'POST', '/v1/restore', { token: tokens.jamie, body: { backup: other, meta: op() } }), 400).reason, 'backup_other_household');
      errOf(await api(t.url, 'POST', '/v1/restore', { token: tokens.outsider, body: { backup, meta: op() } }), 400);
      const tampered = { ...backup, events: [{ ...backup.events[0]!, role: 'owner' }] };
      errOf(await api(t.url, 'POST', '/v1/restore', { token: tokens.jamie, body: { backup: tampered, meta: op() } }), 400);
      errOf(await api(t.url, 'POST', '/v1/restore', { token: tokens.jamie, body: { backup: { ...backup, extra: 1 }, meta: op() } }), 400);
    }));
});

describe('hostile input', () => {
  test('SQL-injection-shaped values are stored and matched literally; tables stay intact', () =>
    withServer(async (t, tokens) => {
      const nasty = ["Robert'); DROP TABLE events;--", '" OR ""="', "1' OR '1'='1", '%; DELETE FROM users; --', 'Zoë\'s "quoted" title', "'; PRAGMA writable_schema=1; --"];
      for (const title of nasty) {
        const d = draft(IDS.family, { title, location: title, notes: `${title} notes` });
        const e = okValue<CalendarEvent>(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, body: { draft: d, meta: op() } }));
        assert.equal(e.title, title.trim());
        assert.equal(t.server.core.inspect.event(d.id)?.location, title);
      }
      errOf(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: "' OR 1=1 --@x.y", password: "' OR '1'='1' -- long" } }), 401);
      errOf(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: "x'); DROP TABLE users;--@example.test", password: 'correct horse battery staple', displayName: 'X' } }), 400);
      const quoted = okValue<{ token: string }>(
        await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: "o'hara--@example.test", password: "pass' OR '1'='1 --", displayName: "'); DROP TABLE users;--" } }),
      );
      const me = okValue<{ displayName: string }>(await api(t.url, 'GET', '/v1/account', { token: quoted.token }));
      assert.equal(me.displayName, "'); DROP TABLE users;--");
      okValue(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: "O'HARA--@example.test", password: "pass' OR '1'='1 --" } }));
      errOf(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: "o'hara--@example.test", password: "' OR '1'='1" } }), 401);
      errOf(await api(t.url, 'GET', `/v1/changes?cursor=${encodeURIComponent("' OR 1=1 --")}`, { token: tokens.jamie }), 400);
      errOf(await api(t.url, 'POST', `/v1/events/${encodeURIComponent("1' OR '1'='1")}/delete`, { token: tokens.jamie, body: { meta: rev(1) } }), 400);
      errOf(await api(t.url, 'POST', '/v1/events/%E0%A4%A/delete', { token: tokens.jamie, body: { meta: rev(1) } }), 400, 'invalid', 'malformed escape');
      errOf(await api(t.url, 'PATCH', `/v1/calendars/${encodeURIComponent("x' OR 1=1")}`, { token: tokens.jamie, body: { patch: { name: 'x' }, meta: rev(1) } }), 400);
      errOf(await api(t.url, 'POST', '/v1/events/query', { token: tokens.jamie, body: { query: { window: WINDOW, calendarIds: ["' OR 1=1 --"] } } }), 400);
      const tables = t.server.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
      assert.deepEqual(tables.map((r) => r.name), ['calendars', 'events', 'households', 'invites', 'members', 'operation_log', 'purged_events', 'refresh_tokens', 'session_families', 'sessions', 'users']);
      assert.equal(t.server.core.inspect.eventCount(IDS.household), 11 + nasty.length);
      okValue(await api(t.url, 'GET', '/v1/account', { token: tokens.sam }));
    }));

  test('oversized, wrongly typed and malformed bodies are refused before any work', () =>
    withServer(async (t, tokens) => {
      const big = draft(IDS.family, { notes: 'x'.repeat(70 * 1024) });
      const r = await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, body: { draft: big, meta: op() } });
      assert.equal(errOf(r, 413).reason, 'body_too_large');
      // Chunked (no Content-Length): counted while streaming.
      const chunks = new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < 80; i++) c.enqueue(new TextEncoder().encode('x'.repeat(1024)));
          c.close();
        },
      });
      const res = await fetch(`${t.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.jamie}` }, body: chunks, duplex: 'half' } as RequestInit);
      assert.equal(res.status, 413);
      await res.body?.cancel();
      assert.equal(errOf(await api(t.url, 'POST', '/v1/auth/sign-in', { rawBody: JSON.stringify({ email: 'a@b.cd', password: 'p'.repeat(5000) }), headers: { 'content-type': 'application/json' } }), 413).reason, 'body_too_large');
      assert.equal(errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, rawBody: '{"draft":', headers: { 'content-type': 'application/json' } }), 400).reason, 'malformed_json');
      assert.equal(errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, rawBody: '[]', headers: { 'content-type': 'application/json' } }), 400).reason, 'malformed_json');
      assert.equal(errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, rawBody: JSON.stringify({ draft: draft(IDS.family), meta: op() }), headers: { 'content-type': 'text/plain' } }), 415).reason, 'unsupported_media_type');
      errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, rawBody: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), headers: { 'content-type': 'application/json' } }), 400);
      const polluted = `{"draft":${JSON.stringify(draft(IDS.family))},"meta":${JSON.stringify(op())},"__proto__":{"admin":true}}`;
      errOf(await api(t.url, 'POST', '/v1/events', { token: tokens.jamie, rawBody: polluted, headers: { 'content-type': 'application/json' } }), 400);
      assert.equal(({} as { admin?: boolean }).admin, undefined, 'no prototype pollution');
      const batch = { batchId: uuid(), operations: Array.from({ length: 501 }, () => ({ op: 'create', draft: draft(IDS.family) })) };
      errOf(await api(t.url, 'POST', '/v1/batches', { token: tokens.jamie, body: { batch, meta: op() } }), 400);
      errOf(await api(t.url, 'DELETE', `/v1/events/${EVENTS.familyDinner.id}`, { token: tokens.jamie }), 405);
      errOf(await api(t.url, 'GET', '/v1/nothing-here', { token: tokens.jamie }), 404);
      assert.equal(t.server.core.inspect.eventCount(IDS.household), 11, 'nothing was written');
    }));

  test('CORS allow-list (no wildcard, no credentials mode) and security headers', () =>
    withServer(async (t) => {
      const ok = await api(t.url, 'GET', '/v1/health', { headers: { origin: ORIGIN } });
      assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
      assert.match(ok.headers.get('vary') ?? '', /Origin/);
      assert.equal(ok.headers.get('access-control-allow-credentials'), null);
      const pre = await fetch(`${t.url}/v1/events`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' } });
      assert.equal(pre.status, 204);
      assert.match(pre.headers.get('access-control-allow-headers') ?? '', /Authorization/);
      const bad = await api(t.url, 'GET', '/v1/health', { headers: { origin: 'https://evil.example' } });
      assert.equal(errOf(bad, 403).reason, 'origin_not_allowed');
      assert.equal(bad.headers.get('access-control-allow-origin'), null);
      const badPre = await fetch(`${t.url}/v1/events`, { method: 'OPTIONS', headers: { origin: 'null', 'access-control-request-method': 'POST' } });
      assert.equal(badPre.status, 403);
      for (const [h, v] of Object.entries({
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY',
      })) {
        assert.equal(ok.headers.get(h), v, h);
      }
      assert.match(ok.headers.get('content-security-policy') ?? '', /default-src 'none'/);
      assert.equal(ok.headers.get('strict-transport-security'), null, 'HSTS only when served behind HTTPS (--hsts)');
    }));
});
