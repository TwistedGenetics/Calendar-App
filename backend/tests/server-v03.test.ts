// Contract v0.3 on the self-hosted server (node:sqlite):
//  - schema 1 -> 2 upgrade of a database built here with the sprint 2/3 schema:
//    backup file first (0600, the old data), every row kept, idempotent, refuses a
//    newer or unversioned database, and the upgraded server serves the old data;
//  - ADR-021 retention over HTTP: purge, restore_expired, cursor_expired, Session.retention;
//  - v0.3 event fields stored as JSON: leaveCoversWork (clear with null), 'ics-import';
//  - contractVersion in /v1/health.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONTRACT_VERSION } from '@synclife/contracts';
import type { CalendarEvent } from '@synclife/contracts';
import { EVENTS, IDS } from '@synclife/contracts/fixtures';
import { createMemoryKeyValueStore, createMemorySecureStorage, createRemoteConnection } from '@synclife/sync';
import { startSyncServer } from '../server/app';
import { SCHEMA_V1, SCHEMA_VERSION, openSqliteStore } from '../server/sqlite-store';
import { DAY, TEST_SCRYPT, api, errOf, okValue, op, rev, startTestServer, uuid, waitFor } from './server-helpers';
import type { TestServer } from './server-helpers';

const dir = mkdtempSync(path.join(tmpdir(), 'synclife-v03-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** A database exactly as sprint 2/3 servers left it (schema 1), with synthetic rows. */
function makeV1Database(file: string): { token: string; eventId: string } {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA_V1);
  db.exec('PRAGMA user_version = 1');
  const now = '2026-12-01T10:00:00.000Z';
  const ins = (sql: string, ...v: (string | number | null)[]) => db.prepare(sql).run(...v);
  ins('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)', IDS.jamie, 'jamie@example.test', 'Jamie', 'J', null, now);
  ins('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)', IDS.sam, 'sam@example.test', 'Sam', 'S', null, now);
  ins('INSERT INTO households VALUES (?, ?, ?, ?, ?)', IDS.household, 'Jamie & Sam', 'active', 4, now);
  ins('INSERT INTO members VALUES (?, ?, ?, ?)', IDS.household, IDS.jamie, now, null);
  ins('INSERT INTO members VALUES (?, ?, ?, ?)', IDS.household, IDS.sam, now, null);
  const cal = (id: string, kind: 'work' | 'family', owner: string | null, name: string, seq: number) =>
    ins('INSERT INTO calendars VALUES (?, ?, ?, ?, ?, ?)', id, IDS.household, kind, owner, seq, JSON.stringify({ id, householdId: IDS.household, kind, ownerId: owner, name, color: '#4389EE', revision: 1, createdAt: now, updatedAt: now }));
  cal(IDS.jamieWork, 'work', IDS.jamie, 'Jamie Work', 1);
  cal(IDS.samWork, 'work', IDS.sam, 'Sam Work', 2);
  cal(IDS.family, 'family', null, 'Family', 3);
  const e = EVENTS.familyDinner;
  ins('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)', e.id, IDS.household, IDS.family, 4, 0, JSON.stringify(e));
  const token = `slt_${'v1synthetictoken'.padEnd(43, 'x')}`;
  ins('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', sha(token), IDS.jamie, now, '2027-12-01T00:00:00.000Z', null);
  db.close();
  return { token, eventId: e.id };
}

describe('SQLite schema 1 -> 2', () => {
  test('backup first, rows kept, idempotent; the upgraded server serves the old data and the new features', async () => {
    const file = path.join(dir, 'old.db');
    const { token, eventId } = makeV1Database(file);
    const backups: string[] = [];
    const store = openSqliteStore(file, { onBackup: (f) => backups.push(f), now: () => new Date('2026-12-02T09:00:00Z') });
    assert.equal(Number((store.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), SCHEMA_VERSION);
    assert.equal(backups.length, 1);
    assert.match(path.basename(backups[0]!), /^old\.db\.schema-v1-20261202T090000Z\.bak$/);
    assert.equal(statSync(backups[0]!).mode & 0o777, 0o600, 'owner-only');
    const old = new DatabaseSync(backups[0]!, { readOnly: true });
    assert.equal(Number((old.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 1, 'the backup is the old database');
    assert.equal(Number((old.prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n), 1);
    old.close();
    // Every row kept; new tables and columns present with neutral defaults.
    assert.equal(store.getEvent(eventId)?.event.title, EVENTS.familyDinner.title);
    assert.equal(store.getSession(sha(token))?.familyId, null);
    assert.equal(store.getHousehold(IDS.household)?.purgedSeq, 0);
    const tables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    for (const t of ['session_families', 'refresh_tokens', 'purged_events']) assert.ok(tables.includes(t), t);
    store.close();

    // Idempotent: opening again changes nothing and writes no second backup.
    const again = openSqliteStore(file, { onBackup: (f) => backups.push(f) });
    again.close();
    assert.equal(backups.length, 1);

    // The upgraded database serves the old token and data, and takes v0.3 fields.
    const server = await startSyncServer({ dbPath: file, port: 0, scrypt: TEST_SCRYPT, sessionTtlMinutes: 400 * 24 * 60 });
    try {
      const listed = okValue<CalendarEvent[]>(await api(server.url, 'POST', '/v1/events/query', { token, body: { query: { window: { start: '2026-01-01T00:00:00Z', end: '2027-12-31T00:00:00Z' } } } }));
      assert.ok(listed.some((e) => e.id === eventId));
      const draft = { id: uuid(), calendarId: IDS.jamieWork, title: 'Leave (synthetic)', kind: 'leave', timing: 'all-day', startDate: '2027-03-01', endDate: '2027-03-03', zone: 'Europe/London', leaveCoversWork: true, source: { type: 'ics-import', importBatchId: uuid(), sourceFingerprint: 'synthetic-ics-0002' } };
      const created = okValue<CalendarEvent>(await api(server.url, 'POST', '/v1/events', { token, body: { draft, meta: op() } }));
      assert.deepEqual([created.leaveCoversWork, created.source?.type], [true, 'ics-import']);
      const cleared = okValue<CalendarEvent>(await api(server.url, 'PATCH', `/v1/events/${draft.id}`, { token, body: { patch: { leaveCoversWork: null }, meta: rev(1) } }));
      assert.ok(!('leaveCoversWork' in cleared));
      assert.ok(!('leaveCoversWork' in server.core.inspect.event(draft.id)!), 'stored without it');
    } finally {
      await server.stop();
    }
  });

  test('refuses a newer database and an unversioned one that has tables; a failed open leaves the file untouched', () => {
    const newer = path.join(dir, 'newer.db');
    makeV1Database(newer);
    const db = new DatabaseSync(newer);
    db.exec('PRAGMA user_version = 99');
    db.close();
    assert.throws(() => openSqliteStore(newer), /newer than this server .*refusing to downgrade/);
    const check = new DatabaseSync(newer, { readOnly: true });
    assert.equal(Number((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 99);
    check.close();
    const odd = path.join(dir, 'odd.db');
    const o = new DatabaseSync(odd);
    o.exec('CREATE TABLE something (x INTEGER)');
    o.close();
    assert.throws(() => openSqliteStore(odd), /no schema version/);
    assert.deepEqual(
      readdirSync(dir).filter((f) => f.startsWith('newer.db.') || f.startsWith('odd.db.')),
      [],
      'no backup was written for a refused file',
    );
  });
});

describe('retention over HTTP (ADR-021)', () => {
  let t: TestServer;
  let jamie: string;
  before(async () => {
    t = await startTestServer({ sessionTtlMinutes: 400 * 24 * 60 });
    jamie = t.server.core.auth.issueToken(IDS.jamie);
  });
  after(async () => {
    await t.stop();
  });

  test('purged after the period: restore_expired (404), an old cursor is cursor_expired (400), the period is in the session', async () => {
    assert.deepEqual(okValue<{ retention: unknown }>(await api(t.url, 'GET', '/v1/session', { token: jamie })).retention, { deletedEventDays: 30 });
    const id = uuid();
    okValue(await api(t.url, 'POST', '/v1/events', { token: jamie, body: { draft: { id, calendarId: IDS.family, title: 'Old (synthetic)', kind: 'other', timing: 'timed', start: '2026-12-20T10:00:00Z', end: '2026-12-20T11:00:00Z', zone: 'Europe/London', notes: 'n' }, meta: op() } }));
    const before = okValue<{ cursor: string }>(await api(t.url, 'GET', '/v1/changes', { token: jamie })).cursor;
    okValue(await api(t.url, 'POST', `/v1/events/${id}/delete`, { token: jamie, body: { meta: rev(1) } }));
    t.clock.advance(31 * DAY);
    t.server.core.maintenance();
    const row = t.server.store.db.prepare('SELECT id FROM events WHERE id = ?').get(id);
    assert.equal(row, undefined, 'the row and its content are gone from SQLite');
    const marker = t.server.store.db.prepare('SELECT * FROM purged_events WHERE id = ?').get(id) as Record<string, unknown>;
    assert.deepEqual(Object.keys(marker).sort(), ['household_id', 'id', 'purged_at'], 'only the ID is remembered');
    assert.equal(errOf(await api(t.url, 'POST', `/v1/events/${id}/restore`, { token: jamie, body: { meta: rev(2) } }), 404, 'not_found').reason, 'restore_expired');
    const stale = errOf(await api(t.url, 'GET', `/v1/changes?cursor=${encodeURIComponent(before)}`, { token: jamie }), 400, 'invalid');
    assert.equal(stale.reason, 'cursor_expired');
    const full = okValue<{ events: CalendarEvent[] }>(await api(t.url, 'GET', '/v1/changes', { token: jamie }));
    assert.ok(!full.events.some((e) => e.id === id), 'a full pull does not mention it');
  });
});

describe('retention keeps a named series (SQLite)', () => {
  test('a series tombstone named by a remaining event is kept until that event is purged too', async () => {
    const t = await startTestServer({ sessionTtlMinutes: 400 * 24 * 60 });
    try {
      const jamie = t.server.core.auth.issueToken(IDS.jamie);
      const base = { calendarId: IDS.family, kind: 'social', timing: 'timed', start: '2026-12-20T10:00:00Z', end: '2026-12-20T11:00:00Z', zone: 'Europe/London' };
      const seriesId = uuid();
      const movedId = uuid();
      okValue(await api(t.url, 'POST', '/v1/events', { token: jamie, body: { draft: { ...base, id: seriesId, title: 'Swim (synthetic series)', recurrence: { freq: 'weekly', interval: 1 } }, meta: op() } }));
      okValue(await api(t.url, 'POST', '/v1/events', { token: jamie, body: { draft: { ...base, id: movedId, title: 'Swim (moved, synthetic)', recurrenceOf: { seriesId, originalStartDate: '2026-12-27' } }, meta: op() } }));
      okValue(await api(t.url, 'POST', `/v1/events/${seriesId}/delete`, { token: jamie, body: { meta: rev(1) } }));
      t.clock.advance(31 * DAY);
      t.server.core.maintenance();
      const kept = t.server.store.db.prepare('SELECT count(*) AS n FROM events WHERE id = ?').get(seriesId) as { n: number };
      assert.equal(Number(kept.n), 1, 'the series is still named by a live event');
      okValue(await api(t.url, 'PATCH', `/v1/events/${movedId}`, { token: jamie, body: { patch: { notes: 'Still editable' }, meta: rev(1) } }));
      okValue(await api(t.url, 'POST', `/v1/events/${movedId}/delete`, { token: jamie, body: { meta: rev(2) } }));
      t.clock.advance(31 * DAY);
      assert.ok(t.server.core.maintenance().tombstones >= 2);
      const left = t.server.store.db.prepare('SELECT count(*) AS n FROM events WHERE id IN (?, ?)').get(seriesId, movedId) as { n: number };
      assert.equal(Number(left.n), 0);
    } finally {
      await t.stop();
    }
  });
});

describe('/v1/health', () => {
  test('reports the contract version', async () => {
    const t = await startTestServer({ seed: false });
    try {
      assert.deepEqual(okValue(await api(t.url, 'GET', '/v1/health')), { status: 'ok', protocol: 1, contractVersion: CONTRACT_VERSION });
    } finally {
      await t.stop();
    }
  });
});

describe('client contract-version check', () => {
  test('warns once when the server’s contract has another major version; not for a minor difference', async () => {
    const t = await startTestServer({ seed: false });
    const opened: { close(): void }[] = [];
    try {
      const run = async (serverVersion: string, email: string) => {
        const warnings: { server: string; client: string }[] = [];
        const c = createRemoteConnection({
          baseUrl: t.url,
          secureStorage: createMemorySecureStorage(),
          store: createMemoryKeyValueStore(),
          syncIntervalMs: 0,
          onContractMismatch: (i) => warnings.push(i),
          fetch: async (input, init) => {
            if (String(input).endsWith('/v1/health')) return new Response(JSON.stringify({ ok: true, value: { status: 'ok', protocol: 1, contractVersion: serverVersion } }), { status: 200, headers: { 'content-type': 'application/json' } });
            return fetch(input, init);
          },
        });
        opened.push(c);
        assert.ok((await c.auth.signUp({ email, password: 'correct horse battery staple', displayName: 'V' })).ok);
        await new Promise((r) => setTimeout(r, 100));
        return warnings;
      };
      const major = await run('1.0.0', 'major@example.test');
      await waitFor(() => major.length > 0, 'warned');
      assert.deepEqual(major, [{ server: '1.0.0', client: CONTRACT_VERSION }]);
      assert.deepEqual(await run('0.9.1', 'minor@example.test'), []);
    } finally {
      for (const c of opened) c.close();
      await t.stop();
    }
  });
});
