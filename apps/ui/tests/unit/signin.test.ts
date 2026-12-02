// Persistent sign-in (ISS-058, ADR-020), start-up without the server (ISS-055) and a session
// that ends while in use. Household servers are second in-process demos presented as servers
// (real auth, pairing and repository), wrapped where a test needs a server that is unreachable
// or that can resume a session.
import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { err, ok } from '@synclife/contracts';
import type { AuthSession, PlatformServices, Result, SecureStorage } from '@synclife/contracts';
import { IDS } from '@synclife/contracts/fixtures';
import { createLocalConnection, createMemoryBackend, createMemoryDeviceKeyStore, createMemoryKeyValueStore, createMemorySecureStorage, createPbkdf2Hasher, parseStoredSession, SESSION_KEY, DEVICE_KEY_ID } from '@synclife/sync';
import { sequentialUuids } from '../../src/domain/ids';
import type { EditorValues } from '../../src/model/mapping';
import { accountFromSession, offersPersistentSignIn, type AppConnection, type ConnectionConfig } from '../../src/services/connection';
import { createDemoConnection, DEMO_EMAILS, DEMO_PASSWORD, type DemoConnection } from '../../src/services/demoConnection';
import { createServerConnection, keepsSignIn, setDeviceKeyStoreFactory, setRemoteConnectionFactory } from '../../src/services/remoteConnection';
import { createHarness } from './harness';

const uuid = sequentialUuids('6100');
const SERVER: ConnectionConfig = { mode: 'server', serverUrl: 'https://calendar.example.org' };
const platformWith = (protection: SecureStorage['protection']) =>
  ({ secureStorage: { ...createMemorySecureStorage(), ...(protection ? { protection } : {}) } }) as unknown as PlatformServices;

/** A demo household presented as a household server, with hooks a test can change. */
function server(options: { resume?: boolean; keeps?: boolean } = {}) {
  const inner = createDemoConnection({ now: () => NOW, newId: sequentialUuids('6200') });
  const calls: { signIn: unknown[]; resume: number } = { signIn: [], resume: 0 };
  const control = { unreachable: false };
  const unreachable = () => err('offline', 'Cannot reach the sync server', { reason: 'network' });
  const conn: AppConnection = {
    mode: 'server',
    label: 'calendar.example.org',
    // The client says whether it can keep a sign-in (durable device-key store); a resuming one can here.
    ...((options.keeps ?? options.resume) ? { keepsSignIn: true } : {}),
    auth: {
      ...inner.auth,
      signIn: (input) => {
        calls.signIn.push(input);
        return control.unreachable ? Promise.resolve(unreachable()) : inner.auth.signIn(input);
      },
      currentAccount: () => (control.unreachable ? Promise.resolve(unreachable()) : inner.auth.currentAccount()),
      ...(options.resume
        ? {
            resumeSession: async (): Promise<Result<AuthSession | null>> => {
              calls.resume++;
              return control.unreachable ? unreachable() : ok(null);
            },
          }
        : {}),
    },
    pairing: inner.pairing,
    openRepository: () => inner.openRepository(),
    diagnose: (e) => (e.reason === 'network' ? 'unreachable' : null),
    close: () => inner.close(),
  };
  return { conn, inner, calls, control };
}

test('ADR-020: "Stay signed in" is offered only for a household server, with protected storage, that can resume sessions', () => {
  const withResume = server({ resume: true }).conn;
  const without = server().conn;
  const demo = createDemoConnection({ now: () => NOW });
  for (const p of ['hardware', 'os', 'non-extractable-key'] as const) assert.equal(offersPersistentSignIn(p, withResume), true, p);
  assert.equal(offersPersistentSignIn('memory', withResume), false);
  assert.equal(offersPersistentSignIn(undefined, withResume), false, 'absent protection means memory');
  assert.equal(offersPersistentSignIn('os', without), false, 'the adapter cannot resume');
  assert.equal(offersPersistentSignIn('os', server({ resume: true, keeps: false }).conn), false, 'the client cannot keep the device key across a restart');
  assert.equal(offersPersistentSignIn('os', demo), false, 'the demo resets when the app closes');
  // The platform's storage reaches @synclife/sync as it is (it namespaces per server itself), protection included.
  const storage = { ...createMemorySecureStorage(), protection: 'os' } as SecureStorage;
  let seen: SecureStorage | null = null;
  setRemoteConnectionFactory((o) => {
    seen = o.secureStorage;
    return { auth: withResume.auth, pairing: withResume.pairing, repository: null as never, close() {} };
  });
  try {
    assert.ok(createServerConnection('https://calendar.example.org', storage).ok);
    assert.equal(seen, storage);
  } finally {
    setRemoteConnectionFactory(null);
  }
});

test('ADR-020: sign-in sends persist only when the user asks and the platform can keep it', async () => {
  for (const [protection, asked, sent] of [
    ['os', true, true],
    ['os', false, false],
    ['memory', true, false],
    [undefined, true, false],
  ] as const) {
    const s = server({ resume: true });
    const h = await createHarness({ server: () => ok(s.conn), platform: platformWith(protection) });
    await h.commands.useConnection(SERVER);
    assert.ok((await h.commands.signIn(DEMO_EMAILS[IDS.sam]!, DEMO_PASSWORD, asked)).ok);
    assert.equal((s.calls.signIn[0] as { persist?: boolean }).persist === true, sent, `${protection} asked=${asked}`);
  }
});

test('ADR-020: start-up resumes a kept session first', async () => {
  const s = server({ resume: true });
  await s.inner.auth.signIn({ email: DEMO_EMAILS[IDS.sam]!, password: DEMO_PASSWORD });
  const h = await createHarness({ server: () => ok(s.conn), platform: platformWith('os'), startWith: SERVER });
  assert.equal(s.calls.resume, 1);
  assert.deepEqual([h.state.connection.mode, h.state.account.status, h.state.household.actingUserId], ['server', 'ready', IDS.sam]);
});

test('ISS-055: with the server unreachable at start-up, the cached household opens instead of sign-in', async () => {
  const s = server({ resume: true });
  await s.inner.auth.signIn({ email: DEMO_EMAILS[IDS.sam]!, password: DEMO_PASSWORD });
  assert.ok((await s.inner.openRepository()).ok, 'this device has the household cached');
  s.control.unreachable = true;
  const h = await createHarness({ server: () => ok(s.conn), platform: platformWith('os'), startWith: SERVER });
  assert.equal(s.calls.resume, 1, 'resume was tried; the unreachable server left the session in place');
  assert.deepEqual([h.state.account.status, h.state.account.info?.displayName, h.state.account.info?.partnerName], ['ready', 'Sam', 'Jamie']);
  assert.equal(h.state.authScreen, null, 'no sign-in screen');
  assert.equal(h.state.events.length, 82, 'the cached calendar is shown');
  assert.equal(h.state.toast, null, 'no error toast: the offline status says it');
  assert.deepEqual(accountFromSession({ userId: IDS.sam, householdId: IDS.household, members: [{ userId: IDS.jamie, householdId: IDS.household, displayName: 'Jamie', initials: 'J' }, { userId: IDS.sam, householdId: IDS.household, displayName: 'Sam', initials: 'S' }] }), {
    userId: IDS.sam,
    displayName: 'Sam',
    initials: 'S',
    householdId: IDS.household,
    partnerName: 'Jamie',
  });
});

test('ISS-055: unreachable at start-up with nothing cached still asks to sign in, and says the server can’t be reached', async () => {
  const s = server({ resume: true });
  s.control.unreachable = true;
  const h = await createHarness({ server: () => ok(s.conn), startWith: SERVER });
  assert.equal(h.state.account.status, 'signed-out');
  assert.deepEqual([h.state.toast?.tone, h.state.toast?.message], ['error', 'Couldn’t check your account. Can’t reach calendar.example.org. Check the address or try again later.']);
});

const values = (v: Partial<EditorValues> = {}): EditorValues => ({ calendarId: 'family', title: 'Queued before the session ended', allDay: false, date: '2026-12-05', start: '19:00', end: '21:00', location: '', notes: '', ...v });

test('ISS-058: a session that ends in use says so on sign-in; signing in again as the same person keeps and syncs waiting changes', async () => {
  const storage = createMemorySecureStorage();
  let demo: DemoConnection | null = null;
  const h = await createHarness({
    createConnection: () => {
      demo = createDemoConnection({ now: () => NOW, newId: sequentialUuids('6300'), secureStorage: storage });
      return ok(demo);
    },
  });
  await h.commands.setOnline(false);
  const id = uuid();
  assert.deepEqual(await h.commands.saveEvent(values(), id), { ok: true });
  assert.equal(h.state.sync.pendingOperations, 1);
  // The server revokes this device's session (expiry or revocation elsewhere).
  const token = storage.snapshot()['synclife.demo.session']!;
  demo!.backend.signOut(token as never);
  await h.commands.refreshAccount();
  assert.deepEqual(h.state.sessionEnded, { name: 'Jamie', pending: 1 });
  assert.deepEqual([h.state.account.status, h.state.authScreen], ['signed-out', 'sign-in']);
  assert.ok((await h.commands.signIn(DEMO_EMAILS[IDS.jamie]!, DEMO_PASSWORD)).ok);
  assert.equal(h.state.sessionEnded, null);
  await h.commands.setOnline(true);
  assert.equal(h.state.sync.pendingOperations, 0);
  assert.ok(demo!.backend.inspect.event(id), 'the change made before the session ended reached the server');
});

test('ISS-058: signing out on purpose is not reported as an ended session', async () => {
  const h = await createHarness();
  await h.commands.signOut();
  assert.equal(h.state.sessionEnded, null);
  await h.commands.refreshAccount();
  assert.equal(h.state.sessionEnded, null);
});

// ---------------------------------------------------------------- ADR-020 with @synclife/sync's real client

test('ADR-020: "Stay signed in" needs protected storage AND a device-key store that survives a restart (docs/sync/SESSIONS.md §6)', () => {
  const durable = createMemoryDeviceKeyStore({ persistent: true });
  const lost = createMemoryDeviceKeyStore();
  assert.equal(keepsSignIn(createMemorySecureStorage({ protection: 'os' }), durable), true);
  assert.equal(keepsSignIn(createMemorySecureStorage({ protection: 'os' }), lost), false, 'keys in memory only');
  assert.equal(keepsSignIn(createMemorySecureStorage({ protection: 'memory' }), durable), false);
  assert.equal(keepsSignIn(createMemorySecureStorage(), durable), false, 'absent protection means memory');
  // The connection reports it from the store it passed: in Node there is no IndexedDB, so keys stay in memory.
  let given: unknown = null;
  setRemoteConnectionFactory((o) => {
    given = o.deviceKeys;
    return { auth: { ...server().conn.auth, resumeSession: async () => ok(null) }, pairing: server().conn.pairing, repository: null as never, close() {} };
  });
  try {
    const c = createServerConnection('https://calendar.example.org', createMemorySecureStorage({ protection: 'os' }));
    assert.ok(c.ok && c.value.keepsSignIn === false && (given as { persistent: boolean }).persistent === false);
    assert.equal(offersPersistentSignIn('os', c.ok ? c.value : (null as never)), false, 'not offered where the key would be lost');
    setDeviceKeyStoreFactory(() => durable);
    const d = createServerConnection('https://calendar.example.org', createMemorySecureStorage({ protection: 'os' }));
    assert.ok(d.ok && d.value.keepsSignIn === true && given === durable);
  } finally {
    setRemoteConnectionFactory(null);
    setDeviceKeyStoreFactory(null);
  }
});

const PASSWORD = 'correct horse battery staple';

/**
 * A household on @synclife/sync's in-process server (the same core as the real server: password
 * sign-in, device-bound refresh, sign-out), and one phone: OS-protected secure storage, a durable
 * key store and a durable cache that all survive "restarts" of the app.
 */
async function realHousehold() {
  let t = NOW.getTime();
  const clock = { now: () => new Date(t), advance: (ms: number) => (t += ms) };
  const backend = createMemoryBackend({ clock: () => clock.now().toISOString(), passwordHasher: createPbkdf2Hasher({ iterations: 1000 }) });
  const setup = () => createLocalConnection(backend, { secureStorage: createMemorySecureStorage(), now: clock.now });
  const jamie = setup();
  assert.ok((await jamie.auth.signUp({ email: 'jamie@example.test', password: PASSWORD, displayName: 'Jamie' })).ok);
  assert.ok((await jamie.pairing.createHousehold({ name: 'Jamie & Sam', workCalendar: { name: 'Jamie Work', color: '#4389EE' } })).ok);
  const invite = await jamie.pairing.createInvite();
  assert.ok(invite.ok);
  const sam = setup();
  assert.ok((await sam.auth.signUp({ email: 'sam@example.test', password: PASSWORD, displayName: 'Sam' })).ok);
  assert.ok((await sam.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'Sam Work', color: '#A16CE5' } })).ok);
  sam.close();
  const phone = { secure: createMemorySecureStorage({ protection: 'os' }), keys: createMemoryDeviceKeyStore({ persistent: true }), cache: createMemoryKeyValueStore() };
  const device = { offline: false, starts: 0 };
  setDeviceKeyStoreFactory(() => phone.keys);
  setRemoteConnectionFactory((o) => {
    device.starts++;
    const c = createLocalConnection(backend, { secureStorage: o.secureStorage, deviceKeys: o.deviceKeys, store: phone.cache, now: o.now ?? clock.now });
    c.transport.setOnline(!device.offline);
    return c;
  });
  /** Starts the app (a new controller and connection) on this phone. */
  const launch = () =>
    createHarness({
      clock: clock.now,
      platform: { secureStorage: phone.secure } as unknown as PlatformServices,
      server: (config) => createServerConnection((config as { serverUrl: string }).serverUrl, phone.secure, clock.now),
      startWith: SERVER,
    });
  // A kept session is under persist:<session key> (so the PWA store keeps it; @synclife/sync 8c47e75), else the plain key.
  const stored = () => {
    const all = phone.secure.snapshot();
    return parseStoredSession(all[`persist:${SESSION_KEY}`] ?? all[SESSION_KEY] ?? null);
  };
  return { backend, clock, phone, device, launch, stored, jamie };
}

test('ADR-020 end to end: sign in with "Stay signed in", restart, and the session resumes (renewed after the access token expired)', async () => {
  const w = await realHousehold();
  try {
    const first = await w.launch();
    assert.equal(first.state.account.status, 'signed-out');
    assert.equal(offersPersistentSignIn('os', first.controller.connection()), true, 'offered: protected storage and a durable key store');
    assert.ok((await first.commands.signIn('sam@example.test', PASSWORD, true)).ok);
    assert.deepEqual([first.state.account.status, first.state.account.info?.displayName], ['ready', 'Sam']);
    const kept = w.stored();
    assert.ok(kept?.persistent === true && /^slr_/.test(kept.refreshToken ?? ''), 'the refresh token is kept in secure storage');
    assert.ok(await w.phone.keys.load(DEVICE_KEY_ID), 'and the device key in the durable key store');

    // Restart: no sign-in screen.
    const second = await w.launch();
    assert.deepEqual([second.state.account.status, second.state.account.info?.displayName, second.state.authScreen], ['ready', 'Sam', null]);
    assert.ok(second.state.events.length > 0 || second.state.calendars['sam-work'], 'the household opens');

    // Restart after the access token expired (15 minutes): renewed once, still signed in.
    w.clock.advance(20 * 60_000);
    const third = await w.launch();
    assert.deepEqual([third.state.account.status, third.state.account.info?.displayName], ['ready', 'Sam']);
    assert.notEqual(w.stored()!.refreshToken, kept!.refreshToken, 'the refresh token was rotated');
  } finally {
    setRemoteConnectionFactory(null);
    setDeviceKeyStoreFactory(null);
  }
});

test('ADR-020 end to end: a restart while offline keeps the saved sign-in and opens the cached household; signing out wipes secure storage', async () => {
  const w = await realHousehold();
  try {
    const first = await w.launch();
    assert.ok((await first.commands.signIn('sam@example.test', PASSWORD, true)).ok);
    const kept = w.stored()!;
    w.clock.advance(20 * 60_000);
    w.device.offline = true;
    const offline = await w.launch();
    assert.deepEqual([offline.state.account.status, offline.state.account.info?.displayName, offline.state.account.info?.partnerName], ['ready', 'Sam', 'Jamie'], 'the cached household');
    assert.equal(offline.state.authScreen, null, 'no sign-in screen');
    assert.equal(offline.state.toast, null, 'no error: the offline status says it');
    assert.equal(w.stored()?.refreshToken, kept.refreshToken, 'the saved sign-in is kept, not renewed or deleted');

    // Back online: signing out ends the session on the server and leaves nothing in secure storage.
    w.device.offline = false;
    const online = await w.launch();
    assert.equal(online.state.account.status, 'ready');
    // A sign-in saved earlier for another server, and the demo's, are on this phone too.
    await w.phone.secure.set('synclife.session.v1:0123456789abcdef0123456789abcdef', '{"token":"slt_other"}');
    await w.phone.secure.set('synclife.demo.session', 'demo-token');
    await online.commands.signOut();
    assert.equal(online.state.account.status, 'signed-out');
    assert.deepEqual(Object.keys(w.phone.secure.snapshot()), [], 'secure storage is empty after sign-out');
    assert.equal(await w.phone.keys.load(DEVICE_KEY_ID), null, 'the device key is deleted');
    const after = await w.launch();
    assert.equal(after.state.account.status, 'signed-out', 'the next start asks to sign in');
  } finally {
    setRemoteConnectionFactory(null);
    setDeviceKeyStoreFactory(null);
  }
});

/** Waits (bounded) for the UI to reach a state; the message says what it saw. */
async function until(what: string, ok: () => boolean, seen: () => unknown, ms = 3000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`${what}: still ${JSON.stringify(seen())}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('membership_revoked: removed from the household, this device goes to Sign in at once with the "removed" note, not an error or the old calendar', async () => {
  const w = await realHousehold();
  try {
    const sam = await w.launch();
    assert.ok((await sam.commands.signIn('sam@example.test', PASSWORD, true)).ok);
    assert.equal(sam.state.account.status, 'ready');
    // Jamie removes Sam on another device; Sam's device hears of the change and learns it from its next request.
    assert.ok((await w.jamie.pairing.removePartner()).ok);
    await until('the UI after removal', () => sam.state.account.status !== 'ready', () => [sam.state.account.status, sam.state.sync.authProblem]);
    if (w.stored() === null) {
      // @synclife/sync from 8c47e75 (feature/sync 313848c): a membership_revoked answer wipes this
      // device's credentials at once, so the UI is signed out and says why.
      assert.equal(sam.state.account.status, 'signed-out');
      assert.deepEqual(sam.state.sessionEnded, { name: 'Sam', pending: 0, removed: true });
      assert.equal(sam.state.authScreen, 'sign-in');
    } else {
      // Earlier clients keep the session: still signed in, without a household.
      assert.equal(sam.state.account.status, 'needs-household');
    }
    assert.notEqual(sam.state.toast?.tone, 'error', 'no error toast');
    assert.equal(sam.state.events.length, 0, 'the household’s calendar is no longer shown');
  } finally {
    setRemoteConnectionFactory(null);
    setDeviceKeyStoreFactory(null);
  }
});
