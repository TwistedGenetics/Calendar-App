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
import { createMemorySecureStorage } from '@synclife/sync';
import { sequentialUuids } from '../../src/domain/ids';
import type { EditorValues } from '../../src/model/mapping';
import { accountFromSession, offersPersistentSignIn, type AppConnection, type ConnectionConfig } from '../../src/services/connection';
import { createDemoConnection, DEMO_EMAILS, DEMO_PASSWORD, type DemoConnection } from '../../src/services/demoConnection';
import { createServerConnection, setRemoteConnectionFactory } from '../../src/services/remoteConnection';
import { createHarness } from './harness';

const uuid = sequentialUuids('6100');
const SERVER: ConnectionConfig = { mode: 'server', serverUrl: 'https://calendar.example.org' };
const platformWith = (protection: SecureStorage['protection']) =>
  ({ secureStorage: { ...createMemorySecureStorage(), ...(protection ? { protection } : {}) } }) as unknown as PlatformServices;

/** A demo household presented as a household server, with hooks a test can change. */
function server(options: { resume?: boolean } = {}) {
  const inner = createDemoConnection({ now: () => NOW, newId: sequentialUuids('6200') });
  const calls: { signIn: unknown[]; resume: number } = { signIn: [], resume: 0 };
  const control = { unreachable: false };
  const unreachable = () => err('offline', 'Cannot reach the sync server', { reason: 'network' });
  const conn: AppConnection = {
    mode: 'server',
    label: 'calendar.example.org',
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
