// sync-004 over real HTTP (createRemoteConnection + the node:sqlite server): an
// offline restore is queued with every field, survives a restart of the app, and
// replays exactly; a restore that meets the partner's newer revision is a recorded
// conflict (local { kind: 'restore' }) and never overwrites. Synthetic data only.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, EventDraft } from '@synclife/contracts';
import { createMemoryDeviceKeyStore, createMemoryKeyValueStore, createMemorySecureStorage, createRemoteConnection } from '@synclife/sync';
import type { Connection, DeviceKeyStore, MemoryKeyValueStore } from '@synclife/sync';
import { startTestServer, uuid, waitFor } from './server-helpers';
import type { TestServer } from './server-helpers';

const PASSWORD = 'correct horse battery staple';
const WINDOW = { start: '2026-01-01T00:00:00Z', end: '2027-12-31T00:00:00Z' };

interface Device {
  connection: Connection;
  secure: ReturnType<typeof createMemorySecureStorage>;
  keys: DeviceKeyStore;
  store: MemoryKeyValueStore;
  setNetwork(up: boolean): void;
}

function device(t: TestServer, reuse?: { secure: Device['secure']; store: MemoryKeyValueStore; keys: DeviceKeyStore }): Device {
  const secure = reuse?.secure ?? createMemorySecureStorage({ protection: 'os' });
  const keys = reuse?.keys ?? createMemoryDeviceKeyStore({ persistent: true });
  const store = reuse?.store ?? createMemoryKeyValueStore();
  let up = true;
  const open = new Set<AbortController>();
  const net: typeof fetch = (input, init) => {
    if (!up) return Promise.reject(new TypeError('fetch failed (simulated offline)'));
    const c = new AbortController();
    init?.signal?.addEventListener('abort', () => c.abort());
    open.add(c);
    return fetch(input, { ...init, signal: c.signal });
  };
  const connection = createRemoteConnection({ baseUrl: t.url, secureStorage: secure, deviceKeys: keys, fetch: net, store, syncIntervalMs: 0, streamRetryMs: { min: 30, max: 200 }, probeMs: { min: 30, max: 200 } });
  return {
    connection,
    secure,
    keys,
    store,
    setNetwork(value) {
      up = value;
      if (!value) for (const c of open) c.abort();
    },
  };
}

const content = (e: CalendarEvent | undefined) => {
  assert.ok(e);
  const { revision: _r, updatedAt: _u, updatedBy: _b, deletedAt: _d, ...rest } = e as CalendarEvent & Record<string, unknown>;
  return rest;
};

async function listed(d: Device): Promise<Map<string, CalendarEvent>> {
  const r = await d.connection.repository.listEvents({ window: WINDOW, includeDeleted: true });
  if (!r.ok) assert.fail(JSON.stringify(r.error));
  return new Map(r.value.map((e) => [e.id, e]));
}

const rev = (expectedRevision: number) => ({ operationId: uuid(), expectedRevision });

describe('offline restore over HTTP (sync-004)', () => {
  let t: TestServer;
  let jamie: Device;
  let sam: Device;
  let familyId = '';
  const devices: Device[] = [];
  const draft = (): EventDraft =>
    ({ id: uuid(), calendarId: familyId, title: 'Dentist (synthetic)', kind: 'appointment', timing: 'timed', start: '2027-02-03T09:00:00Z', end: '2027-02-03T09:30:00Z', zone: 'Europe/London', location: 'Surgery (synthetic)', notes: 'Letter (synthetic)', breakMinutes: 5 }) as EventDraft;

  before(async () => {
    t = await startTestServer({ seed: false });
    jamie = device(t);
    sam = device(t);
    devices.push(jamie, sam);
    assert.ok((await jamie.connection.auth.signUp({ email: 'jamie@example.test', password: PASSWORD, displayName: 'Jamie', persist: true })).ok);
    assert.ok((await jamie.connection.pairing.createHousehold({ name: 'Home', workCalendar: { name: 'Jamie Work', color: '#4389EE' } })).ok);
    const invite = await jamie.connection.pairing.createInvite({ ttlMinutes: 60 });
    assert.ok(invite.ok);
    assert.ok((await sam.connection.auth.signUp({ email: 'sam@example.test', password: PASSWORD, displayName: 'Sam' })).ok);
    assert.ok((await sam.connection.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'Sam Work', color: '#A16CE5' } })).ok);
    await waitFor(async () => {
      const c = await jamie.connection.repository.listCalendars();
      return c.ok && c.value.length === 3;
    }, 'paired');
    const cals = await jamie.connection.repository.listCalendars();
    familyId = cals.ok ? cals.value.find((c) => c.kind === 'family')!.id : '';
  });
  after(async () => {
    for (const d of devices) d.connection.close();
    await t.stop();
  });

  test('queued while offline with every field, kept across an app restart, replayed exactly', async () => {
    const created = await jamie.connection.repository.createEvent(draft(), { operationId: uuid() });
    assert.ok(created.ok);
    assert.ok((await jamie.connection.repository.deleteEvent(created.value.id, rev(1))).ok);
    jamie.setNetwork(false);
    const restored = await jamie.connection.repository.restoreEvent(created.value.id, rev(2));
    assert.ok(restored.ok, JSON.stringify(!restored.ok && restored.error));
    assert.deepEqual(content(restored.value), content(created.value));
    assert.equal(jamie.connection.repository.getSyncState().pendingOperations, 1);
    assert.ok(t.server.core.inspect.event(created.value.id)?.deletedAt, 'not sent yet');

    // The app is closed and opened again (same secure storage and cache), with the network back.
    jamie.connection.close();
    jamie = device(t, { secure: jamie.secure, store: jamie.store, keys: jamie.keys });
    devices.push(jamie);
    await waitFor(() => t.server.core.inspect.event(created.value.id)?.deletedAt === undefined, 'replayed after the restart');
    const server = t.server.core.inspect.event(created.value.id)!;
    assert.equal(server.revision, 3);
    assert.deepEqual(content(server), content(created.value));
    await waitFor(() => jamie.connection.repository.getSyncState().pendingOperations === 0, 'queue empty');
    assert.deepEqual(content((await listed(jamie)).get(created.value.id)), content(created.value));
  });

  test('the partner restored and edited it meanwhile: recorded restore conflict, nothing overwritten', async () => {
    const created = await jamie.connection.repository.createEvent(draft(), { operationId: uuid() });
    assert.ok(created.ok);
    assert.ok((await jamie.connection.repository.deleteEvent(created.value.id, rev(1))).ok);
    await waitFor(async () => (await listed(sam)).get(created.value.id)?.deletedAt !== undefined, 'Sam sees the delete');
    jamie.setNetwork(false);
    const meta = rev(2);
    assert.ok((await jamie.connection.repository.restoreEvent(created.value.id, meta)).ok);
    assert.ok((await sam.connection.repository.restoreEvent(created.value.id, rev(2))).ok);
    const theirs = await sam.connection.repository.updateEvent(created.value.id, { notes: 'Sam rebooked (synthetic)' }, rev(3));
    assert.ok(theirs.ok);
    jamie.setNetwork(true);
    await waitFor(() => jamie.connection.repository.getSyncState().conflicts.length === 1, 'conflict recorded after replay');
    const [record] = jamie.connection.repository.getSyncState().conflicts;
    assert.deepEqual([record!.operationId, record!.local, record!.remote.revision], [meta.operationId, { kind: 'restore' }, 4]);
    assert.deepEqual(t.server.core.inspect.event(created.value.id), theirs.value, 'the partner’s edit is untouched');
    const kept = await jamie.connection.repository.resolveConflict(meta.operationId, { choose: 'local' });
    assert.ok(kept.ok);
    assert.deepEqual(kept.value, theirs.value, '"local": already back, nothing to write');
    assert.equal(t.server.core.inspect.event(created.value.id)?.revision, 4);
  });
});
