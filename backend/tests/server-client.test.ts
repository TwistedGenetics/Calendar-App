// createRemoteConnection (the UI's factory) against the real server over HTTP:
// sign-up and pairing through the adapters, Server-Sent Events delivery, the
// offline queue and its replay, conflicts, sign-out, revocation, restart,
// export/restore. Tokens live only in SecureStorage.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, ChangeSet, EventDraft } from '@synclife/contracts';
import { PERSIST_PREFIX, SESSION_KEY, createMemoryDeviceKeyStore, createMemoryKeyValueStore, createMemorySecureStorage, createRemoteConnection, namespacedKey, serverNamespace } from '@synclife/sync';
import type { DeviceKeyStore } from '@synclife/sync';
import type { Connection, MemoryKeyValueStore } from '@synclife/sync';
import { MINUTE, api, errOf, startTestServer, uuid, waitFor } from './server-helpers';
import type { TestServer } from './server-helpers';

const PASSWORD = 'correct horse battery staple';
const WINDOW = { start: '2026-01-01T00:00:00Z', end: '2027-12-31T00:00:00Z' };

/** fetch with an "unplugged" switch: while down, new requests fail and open ones (the stream) are cut. */
function switchableFetch() {
  let up = true;
  const open = new Set<AbortController>();
  const wrapped: typeof fetch = (input, init) => {
    if (!up) return Promise.reject(new TypeError('fetch failed (simulated offline)'));
    const c = new AbortController();
    init?.signal?.addEventListener('abort', () => c.abort());
    open.add(c);
    return fetch(input, { ...init, signal: c.signal }).finally(() => {
      // keep tracking streaming responses until they end or are cut
    });
  };
  return {
    fetch: wrapped,
    set(value: boolean) {
      up = value;
      if (!value) for (const c of open) c.abort();
      if (!value) open.clear();
    },
  };
}

interface Device {
  connection: Connection;
  secure: ReturnType<typeof createMemorySecureStorage>;
  /** Survives a simulated app restart (like IndexedDB), with OS-protected secure storage: "stay signed in" works. */
  keys: DeviceKeyStore;
  store: MemoryKeyValueStore;
  net: ReturnType<typeof switchableFetch>;
}

function device(t: TestServer, reuse?: { secure: Device['secure']; store: MemoryKeyValueStore; keys: DeviceKeyStore }): Device {
  const secure = reuse?.secure ?? createMemorySecureStorage({ protection: 'os' });
  const keys = reuse?.keys ?? createMemoryDeviceKeyStore({ persistent: true });
  const store = reuse?.store ?? createMemoryKeyValueStore();
  const net = switchableFetch();
  const connection = createRemoteConnection({
    baseUrl: t.url,
    secureStorage: secure,
    deviceKeys: keys,
    fetch: net.fetch,
    store,
    now: () => new Date(t.clock.now()),
    syncIntervalMs: 0,
    streamRetryMs: { min: 30, max: 200 },
    probeMs: { min: 30, max: 200 },
  });
  return { connection, secure, keys, store, net };
}

function familyDraft(calendarId: string, title: string): EventDraft {
  return { id: uuid(), calendarId, title, kind: 'social', timing: 'timed', start: '2026-12-12T18:00:00Z', end: '2026-12-12T20:00:00Z', zone: 'Europe/London' } as EventDraft;
}

async function events(d: Device): Promise<Map<string, CalendarEvent>> {
  const r = await d.connection.repository.listEvents({ window: WINDOW, includeDeleted: true });
  if (!r.ok) assert.fail(`listEvents: ${JSON.stringify(r.error)}`);
  return new Map(r.value.map((e) => [e.id, e]));
}

describe('createRemoteConnection against the real server', () => {
  let t: TestServer;
  let jamie: Device;
  let sam: Device;
  let familyId = '';
  const devices: Device[] = [];

  before(async () => {
    t = await startTestServer({ seed: false });
  });
  after(async () => {
    for (const d of devices) d.connection.close();
    await t.stop();
  });

  test('sign-up and pairing through the adapters; the first member hears when the partner joins (SSE)', async () => {
    jamie = device(t);
    sam = device(t);
    devices.push(jamie, sam);
    const short = await jamie.connection.auth.signUp({ email: 'jamie@example.test', password: 'too short', displayName: 'Jamie' });
    assert.ok(!short.ok && short.error.code === 'invalid');
    const js = await jamie.connection.auth.signUp({ email: 'jamie@example.test', password: PASSWORD, displayName: 'Jamie', persist: true });
    assert.ok(js.ok);
    const account = await jamie.connection.auth.currentAccount();
    assert.ok(account.ok && account.value && account.value.householdId === null);
    const hh = await jamie.connection.pairing.createHousehold({ name: 'Jamie & Sam', workCalendar: { name: 'Jamie Work', color: '#4389EE' } });
    assert.ok(hh.ok && hh.value.householdId);
    const invite = await jamie.connection.pairing.createInvite({ ttlMinutes: 60 });
    assert.ok(invite.ok);

    assert.ok((await sam.connection.auth.signUp({ email: 'sam@example.test', password: PASSWORD, displayName: 'Sam', persist: true })).ok);
    const joined = await sam.connection.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'Sam Work', color: '#A16CE5' } });
    assert.ok(joined.ok, JSON.stringify(!joined.ok && joined.error));

    await waitFor(async () => {
      const cals = await jamie.connection.repository.listCalendars();
      return cals.ok && cals.value.length === 3;
    }, 'Jamie sees three calendars without asking');
    const cals = await sam.connection.repository.listCalendars();
    assert.ok(cals.ok);
    familyId = cals.value.find((c) => c.kind === 'family')!.id;
    const partner = await jamie.connection.auth.currentAccount();
    assert.ok(partner.ok && partner.value?.partnerName === 'Sam');

    // The token is only in secure storage: never in the cache store.
    assert.ok(parseToken(jamie)?.startsWith('slt_'));
    assert.ok(!JSON.stringify(jamie.store.snapshot()).includes('slt_'));
  });

  test('a partner’s change arrives through the realtime stream (no manual sync)', async () => {
    const seen: ChangeSet[] = [];
    const unsubscribe = jamie.connection.repository.subscribe((c) => seen.push(c));
    const created = await sam.connection.repository.createEvent(familyDraft(familyId, 'Dinner'), { operationId: uuid() });
    assert.ok(created.ok);
    await waitFor(() => seen.some((c) => c.events.some((e) => e.id === created.value.id)), 'Jamie receives Sam’s event');
    unsubscribe();
    assert.equal((await events(jamie)).get(created.value.id)?.title, 'Dinner');
  });

  test('offline create, edit and delete queue durably and replay in order against the server; conflicts surface', async () => {
    const shared = await sam.connection.repository.createEvent(familyDraft(familyId, 'Shared plan'), { operationId: uuid() });
    assert.ok(shared.ok);
    await waitFor(async () => (await events(jamie)).has(shared.value.id), 'Jamie has the shared plan');
    const doomed = await jamie.connection.repository.createEvent(familyDraft(familyId, 'Doomed'), { operationId: uuid() });
    assert.ok(doomed.ok);

    jamie.net.set(false);
    const offlineCreate = await jamie.connection.repository.createEvent(familyDraft(familyId, 'Made offline'), { operationId: uuid() });
    assert.ok(offlineCreate.ok, 'optimistic result while offline');
    await waitFor(() => jamie.connection.repository.getSyncState().status === 'offline', 'status offline');
    const edit = await jamie.connection.repository.updateEvent(offlineCreate.value.id, { notes: 'edited offline' }, { operationId: uuid(), expectedRevision: 1 });
    assert.ok(edit.ok);
    assert.ok((await jamie.connection.repository.deleteEvent(doomed.value.id, { operationId: uuid(), expectedRevision: 1 })).ok);
    assert.ok((await jamie.connection.repository.updateEvent(shared.value.id, { title: 'Jamie’s version' }, { operationId: uuid(), expectedRevision: 1 })).ok);
    const offlineBatch = await jamie.connection.repository.applyBatch({ batchId: uuid(), operations: [{ op: 'create', draft: familyDraft(familyId, 'x') }] }, { operationId: uuid() });
    assert.ok(!offlineBatch.ok && offlineBatch.error.code === 'offline');
    assert.equal(jamie.connection.repository.getSyncState().pendingOperations, 4);
    // Meanwhile Sam edits the shared event online.
    assert.ok((await sam.connection.repository.updateEvent(shared.value.id, { title: 'Sam’s version' }, { operationId: uuid(), expectedRevision: 1 })).ok);

    jamie.net.set(true);
    await waitFor(() => jamie.connection.repository.getSyncState().pendingOperations === 0 && jamie.connection.repository.getSyncState().status === 'online', 'queue drained');
    const state = jamie.connection.repository.getSyncState();
    assert.equal(state.conflicts.length, 1, 'the competing edit is surfaced, not overwritten');
    assert.equal(state.conflicts[0]!.remote.title, 'Sam’s version');
    await waitFor(async () => {
      const s = await events(sam);
      return s.get(offlineCreate.value.id)?.notes === 'edited offline' && !!s.get(doomed.value.id)?.deletedAt;
    }, 'Sam receives the replayed create, edit and delete');
    const resolved = await jamie.connection.repository.resolveConflict(state.conflicts[0]!.operationId, { choose: 'local' });
    assert.ok(resolved.ok && resolved.value.title === 'Jamie’s version' && resolved.value.revision === 3);
  });

  test('restore and calendar rename go through the server; export/restore round trip through the adapter', async () => {
    const e = await jamie.connection.repository.createEvent(familyDraft(familyId, 'Bring back'), { operationId: uuid() });
    assert.ok(e.ok);
    const tomb = await jamie.connection.repository.deleteEvent(e.value.id, { operationId: uuid(), expectedRevision: 1 });
    assert.ok(tomb.ok);
    const back = await jamie.connection.repository.restoreEvent(e.value.id, { operationId: uuid(), expectedRevision: 2 });
    assert.ok(back.ok && back.value.id === e.value.id && back.value.revision === 3);
    const renamed = await sam.connection.repository.updateCalendar(familyId, { name: 'Home' }, { operationId: uuid(), expectedRevision: 1 });
    assert.ok(renamed.ok);
    await waitFor(async () => {
      const c = await jamie.connection.repository.listCalendars();
      return c.ok && c.value.some((x) => x.id === familyId && x.name === 'Home');
    }, 'rename reaches Jamie');

    const backup = await jamie.connection.backup.exportHousehold();
    assert.ok(backup.ok);
    assert.ok((await jamie.connection.repository.deleteEvent(e.value.id, { operationId: uuid(), expectedRevision: 3 })).ok);
    const summary = await jamie.connection.backup.restoreHousehold(backup.value);
    assert.ok(summary.ok && summary.value.restoredEvents === 1);
    await waitFor(async () => (await events(jamie)).get(e.value.id)?.deletedAt === undefined, 'restored event visible again');
  });

  test('a restart resumes from SecureStorage and the cache; reads work offline', async () => {
    jamie.connection.close();
    const again = device(t, { secure: jamie.secure, store: jamie.store, keys: jamie.keys });
    devices.push(again);
    again.net.set(false);
    const offline = await again.connection.repository.listEvents({ window: WINDOW });
    assert.ok(offline.ok && offline.value.length > 0, 'cache serves reads offline');
    again.net.set(true);
    // The transport noticed it was offline; its probe brings it back on its own.
    await waitFor(() => again.connection.repository.getSyncState().status === 'online', 'back online after the probe');
    const acct = await again.connection.auth.currentAccount();
    assert.ok(acct.ok && acct.value?.displayName === 'Jamie');
    jamie = again;
  });

  test('removing the partner: their stream ends, their cache is wiped and authProblem says why', async () => {
    const r = await jamie.connection.pairing.removePartner();
    assert.ok(r.ok);
    await waitFor(() => sam.connection.repository.getSyncState().authProblem === 'membership_revoked', 'Sam learns about the removal');
    assert.equal(Object.keys(sam.store.snapshot()).filter((k) => k.startsWith('synclife.sync.v1:event:')).length, 0, 'Sam’s cache is wiped');
  });

  test('sign-out revokes the token on the server and wipes token, cache and queue', async () => {
    const token = parseToken(jamie)!;
    const r = await jamie.connection.auth.signOut();
    assert.ok(r.ok);
    assert.equal(await jamie.secure.get(sessionKey()), null);
    assert.equal(await jamie.secure.get(`${PERSIST_PREFIX}${sessionKey()}`), null);
    assert.equal(Object.keys(jamie.store.snapshot()).filter((k) => k.startsWith('synclife.sync.v1:')).length, 0);
    errOf(await api(t.url, 'GET', '/v1/account', { token }), 401);
    const acct = await jamie.connection.auth.currentAccount();
    assert.ok(acct.ok && acct.value === null);
  });

  test('sign-in errors come back as contract errors with reasons (wrong password, rate limit)', async () => {
    const bad = await jamie.connection.auth.signIn({ email: 'jamie@example.test', password: 'not the password' });
    assert.ok(!bad.ok && bad.error.code === 'unauthorized' && bad.error.reason === 'invalid_credentials');
    for (let i = 0; i < 4; i++) await jamie.connection.auth.signIn({ email: 'jamie@example.test', password: 'not the password' });
    const limited = await jamie.connection.auth.signIn({ email: 'jamie@example.test', password: PASSWORD });
    assert.ok(!limited.ok && limited.error.reason === 'rate_limited');
    t.clock.advance(16 * MINUTE);
    const good = await jamie.connection.auth.signIn({ email: 'jamie@example.test', password: PASSWORD });
    assert.ok(good.ok);
  });

  /** ui-008: the session lives under this server's namespace. */
  function sessionKey(): string {
    return namespacedKey(SESSION_KEY, serverNamespace(t.url));
  }

  function parseToken(d: Device): string | null {
    const raw = d.secure.snapshot()[`${PERSIST_PREFIX}${sessionKey()}`] ?? d.secure.snapshot()[sessionKey()];
    return raw ? (JSON.parse(raw) as { token: string }).token : null;
  }
});
