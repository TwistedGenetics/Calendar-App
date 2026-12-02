// The demo connection runs the real @synclife/sync stack; these tests cover what the
// UI relies on: authorisation from server identity, accounts and pairing through the
// contract adapters, and the RepositoryAdapterV2 presentation of today's sync client.
import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { err, ok, PASSWORD_MIN_LENGTH } from '@synclife/contracts';
import type { Calendar, RepositoryAdapter, SyncState } from '@synclife/contracts';
import { IDS } from '@synclife/contracts/fixtures';
import { sequentialUuids } from '../../src/domain/ids';
import { accountStatus, parseServerUrl } from '../../src/services/connection';
import { createDemoConnection, DEMO_EMAILS, DEMO_PASSWORD } from '../../src/services/demoConnection';
import { upgradeRepository, reasonOf } from '../../src/services/repositoryV2';
import { createServerConnection, remoteConnectionAvailable, setRemoteConnectionFactory } from '../../src/services/remoteConnection';
import { createRemoteConnection } from '@synclife/sync';
import { createHarness } from './harness';

const newDemo = () => createDemoConnection({ now: () => NOW, newId: sequentialUuids('a100') });
const uuid = sequentialUuids('a200');
const WIDE = { start: '2025-01-01T00:00:00Z', end: '2028-01-01T00:00:00Z' };

test('demo sign-in uses the seeded synthetic accounts; wrong passwords are refused without saying which part was wrong', async () => {
  const demo = newDemo();
  assert.deepEqual(await demo.auth.currentAccount(), ok(null));
  const bad = await demo.auth.signIn({ email: DEMO_EMAILS[IDS.jamie]!, password: 'not-the-password' });
  assert.ok(!bad.ok && bad.error.code === 'unauthorized' && bad.error.reason === 'invalid_credentials');
  const unknown = await demo.auth.signIn({ email: 'nobody@demo.synclife.invalid', password: DEMO_PASSWORD });
  assert.ok(!unknown.ok && unknown.error.message === bad.error.message, 'unknown email and wrong password look the same');
  const good = await demo.auth.signIn({ email: DEMO_EMAILS[IDS.jamie]!.toUpperCase(), password: DEMO_PASSWORD });
  assert.ok(good.ok && good.value.userId === IDS.jamie);
  const account = await demo.auth.currentAccount();
  assert.ok(account.ok && account.value);
  assert.deepEqual([account.value.displayName, account.value.partnerName, accountStatus(account.value)], ['Jamie', 'Sam', 'ready']);
});

test('authorisation comes from the server identity: Jamie cannot write Sam’s work calendar', async () => {
  const demo = newDemo();
  await demo.demo.signInAsMember(IDS.jamie);
  const opened = await demo.openRepository();
  assert.ok(opened.ok);
  if (!opened.ok) return;
  const repo = opened.value;
  const draft = { id: uuid(), calendarId: IDS.samWork, title: 'Not mine', kind: 'shift' as const, timing: 'timed' as const, start: '2026-12-20T08:00:00Z', end: '2026-12-20T16:00:00Z', zone: 'Europe/London' };
  const denied = await repo.createEvent(draft, { operationId: uuid() });
  assert.ok(!denied.ok && denied.error.code === 'unauthorized');
  const own = await repo.createEvent({ ...draft, id: uuid(), calendarId: IDS.jamieWork, title: 'Mine' }, { operationId: uuid() });
  assert.ok(own.ok, 'own work calendar is writable');
  const cals = await repo.listCalendars();
  assert.ok(cals.ok && cals.value.every((c: Calendar) => c.householdId === IDS.household), 'no other household is visible');
});

test('create account -> create household -> invite -> partner accepts -> both paired; codes are single use', async () => {
  const demo = newDemo();
  const short = await demo.auth.signUp({ displayName: 'Alex', email: 'alex@example.invalid', password: 'short' });
  assert.ok(!short.ok && short.error.issues?.some((i) => i.path === 'password' && i.message.includes(String(PASSWORD_MIN_LENGTH))));
  const alex = await demo.auth.signUp({ displayName: 'Alex Rivers', email: 'alex@example.invalid', password: 'correct horse battery' });
  assert.ok(alex.ok);
  const taken = await demo.auth.signUp({ displayName: 'Alex again', email: 'ALEX@example.invalid', password: 'correct horse battery' });
  assert.ok(!taken.ok && taken.error.reason === 'email_taken');
  let account = await demo.auth.currentAccount();
  assert.ok(account.ok && account.value && accountStatus(account.value) === 'needs-household');
  assert.equal(account.value?.initials, 'AR');
  const household = await demo.pairing.createHousehold({ name: 'Rivers home', workCalendar: { name: 'Alex Work', color: '#4389EE' } });
  assert.ok(household.ok && household.value.householdId && accountStatus(household.value) === 'waiting-for-partner');
  const notYet = await demo.openRepository();
  assert.ok(!notYet.ok && reasonOf(notYet.error) === 'household_not_paired', 'no calendar until the partner joins');
  const invite = await demo.pairing.createInvite({ ttlMinutes: 60 });
  assert.ok(invite.ok && invite.value.code.length >= 16);
  if (!invite.ok) return;
  const self = await demo.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'Mine', color: '#A16CE5' } });
  assert.ok(!self.ok && self.error.reason === 'self_invite');
  await demo.auth.signOut();
  assert.deepEqual(await demo.auth.currentAccount(), ok(null));

  assert.ok((await demo.auth.signUp({ displayName: 'Robin', email: 'robin@example.invalid', password: 'another long password' })).ok);
  const wrong = await demo.pairing.acceptInvite({ code: 'not-a-code', workCalendar: { name: 'Robin Work', color: '#A16CE5' } });
  assert.ok(!wrong.ok && wrong.error.reason === 'invite_not_found');
  const joined = await demo.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'Robin Work', color: '#A16CE5' } });
  assert.ok(joined.ok);
  if (!joined.ok) return;
  assert.deepEqual(joined.value.members.map((m) => m.displayName), ['Alex Rivers', 'Robin']);
  account = await demo.auth.currentAccount();
  assert.ok(account.ok && account.value?.partnerName === 'Alex Rivers');
  const repo = await demo.openRepository();
  assert.ok(repo.ok);
  if (!repo.ok) return;
  const cals = await repo.value.listCalendars();
  assert.ok(cals.ok);
  assert.deepEqual(cals.value.map((c) => c.name).sort(), ['Alex Work', 'Family', 'Robin Work']);
  await demo.auth.signOut();
  const again = await demo.auth.signIn({ email: 'robin@example.invalid', password: 'another long password' });
  assert.ok(again.ok);
  const reuse = await demo.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'x', color: '#A16CE5' } });
  assert.ok(!reuse.ok && ['invite_used', 'already_member'].includes(reuse.error.reason ?? ''));
});

test('sign-out revokes the session and wipes this device’s cache and queue', async () => {
  const demo = newDemo();
  await demo.demo.signInAsMember(IDS.jamie);
  const opened = await demo.openRepository();
  assert.ok(opened.ok);
  if (!opened.ok) return;
  await demo.demo.setOnline(false);
  const queued = await opened.value.createEvent(
    { id: uuid(), calendarId: IDS.family, title: 'Queued', kind: 'social', timing: 'timed', start: '2026-12-20T18:00:00Z', end: '2026-12-20T19:00:00Z', zone: 'Europe/London' },
    { operationId: uuid() },
  );
  assert.ok(queued.ok);
  assert.equal(opened.value.getSyncState().pendingOperations, 1);
  await demo.auth.signOut();
  assert.equal(opened.value.getSyncState().pendingOperations, 0, 'queue wiped');
  const listed = await opened.value.listEvents({ window: WIDE });
  assert.ok(!listed.ok || listed.value.length === 0, 'cache wiped');
  assert.ok(!(await demo.openRepository()).ok, 'signed out: no repository');
});

test('controller account flow: sign out, create account and household, then sign back in to the demo household', async () => {
  const h = await createHarness();
  assert.equal(h.state.account.status, 'ready');
  await h.commands.signOut();
  assert.equal(h.state.account.status, 'signed-out');
  assert.equal(h.state.events.length, 0, 'no data of the previous household is kept on screen');
  assert.match(h.state.toast!.message, /^Signed out/);
  const bad = await h.commands.signIn(DEMO_EMAILS[IDS.sam]!, 'wrong password!!');
  assert.deepEqual(bad.ok ? null : bad.message, 'The email or password isn’t right.');
  const created = await h.commands.signUp('Alex', 'alex@example.invalid', 'correct horse battery');
  assert.ok(created.ok);
  assert.equal(h.state.account.status, 'needs-household');
  const missing = await h.commands.createHousehold('', 'Alex Work');
  assert.ok(!missing.ok);
  assert.ok((await h.commands.createHousehold('Home', 'Alex Work')).ok);
  assert.equal(h.state.account.status, 'waiting-for-partner');
  assert.ok((await h.commands.createInvite()).ok);
  assert.ok(h.state.account.invite && h.state.account.invite.code.length >= 16, 'code shown on this device');
  await h.commands.signOut();
  assert.equal(h.state.account.invite, null, 'the code is not kept after sign-out');
  assert.ok((await h.commands.signIn(DEMO_EMAILS[IDS.sam]!, DEMO_PASSWORD)).ok);
  assert.equal(h.state.account.status, 'ready');
  assert.equal(h.state.household.actingUserId, IDS.sam);
  assert.equal(h.state.currentUser, 'sam');
  assert.equal(h.state.events.length, 82);
});

test('household server mode: server addresses are validated; @synclife/sync provides the connection', async () => {
  assert.equal(remoteConnectionAvailable(), true);
  assert.ok(!parseServerUrl('http://example.com').ok, 'https required');
  assert.ok(parseServerUrl('http://localhost:8787').ok, 'plain http only for this computer');
  assert.ok(!parseServerUrl('https://user:pw@example.com').ok);
  assert.deepEqual(parseServerUrl(' https://home.example.org/sync/?x=1#y '), ok('https://home.example.org/sync'));
  // The real factory builds an HTTP + SSE connection lazily: nothing is fetched until the repository opens.
  const fetched: string[] = [];
  const fakeFetch = (async (url: string | URL | Request) => {
    fetched.push(String(url));
    return new Response('{}', { status: 503 });
  }) as typeof fetch;
  setRemoteConnectionFactory((o) => createRemoteConnection({ ...o, fetch: fakeFetch, syncIntervalMs: 0 }));
  try {
    const r = createServerConnection('https://home.example.org', { get: async () => null, set: async () => {}, delete: async () => {}, clear: async () => {} });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual([r.value.mode, r.value.label], ['server', 'home.example.org']);
    assert.deepEqual(fetched, [], 'creating the connection does not contact the server');
    r.value.close();
  } finally {
    setRemoteConnectionFactory(null);
  }
});

test('household server mode with a factory: the UI uses the contract adapters it returns', async () => {
  const demo = newDemo();
  const seen: string[] = [];
  setRemoteConnectionFactory((o) => {
    seen.push(o.baseUrl);
    return { auth: demo.auth, pairing: demo.pairing, repository: (null as unknown as RepositoryAdapter), close() {} };
  });
  try {
    assert.equal(remoteConnectionAvailable(), true);
    const r = createServerConnection('https://home.example.org', { get: async () => null, set: async () => {}, delete: async () => {}, clear: async () => {} });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual([r.value.mode, r.value.label, seen[0]], ['server', 'home.example.org', 'https://home.example.org']);
    assert.ok((await r.value.auth.signIn({ email: DEMO_EMAILS[IDS.jamie]!, password: DEMO_PASSWORD })).ok);
  } finally {
    setRemoteConnectionFactory(null);
  }
});

function fakeInner(extra: Record<string, unknown> = {}, state: Partial<SyncState> = {}) {
  const calls: string[] = [];
  const s: SyncState = { status: 'online', pendingOperations: 0, conflicts: [], ...state };
  const inner = {
    getSession: async () => err('unknown', 'x'),
    listCalendars: async () => ok([]),
    listEvents: async () => ok([]),
    createEvent: async () => err('unknown', 'x'),
    updateEvent: async (_id: string, patch: unknown, meta: unknown) => {
      calls.push(`update ${JSON.stringify(patch)} ${JSON.stringify(meta)}`);
      return err('unknown', 'x');
    },
    deleteEvent: async () => err('unknown', 'x'),
    applyBatch: async () => {
      calls.push('batch');
      return err('unknown', 'x');
    },
    pullChanges: async () => err('unknown', 'x'),
    subscribe: () => () => {},
    getSyncState: () => s,
    onSyncState: () => () => {},
    resolveConflict: async () => err('unknown', 'x'),
    ...extra,
  };
  return { inner: inner as unknown as RepositoryAdapter, calls };
}

test('RepositoryAdapterV2 wrapper: native v0.2 methods are used when the client has them', async () => {
  const calls: string[] = [];
  const { inner } = fakeInner({
    restoreEvent: async (id: string) => {
      calls.push(`restore ${id}`);
      return err('unknown', 'x');
    },
    updateCalendar: async (id: string, patch: unknown) => {
      calls.push(`calendar ${id} ${JSON.stringify(patch)}`);
      return err('unknown', 'x');
    },
  });
  const repo = upgradeRepository(inner);
  assert.deepEqual(repo.supports, { restore: 'native', calendarUpdates: true });
  await repo.restoreEvent('e1', { operationId: uuid(), expectedRevision: 2 });
  await repo.updateCalendar('c1', { name: 'Home' }, { operationId: uuid(), expectedRevision: 1 });
  assert.deepEqual(calls, ['restore e1', 'calendar c1 {"name":"Home"}']);
});

test('RepositoryAdapterV2 wrapper: offline rule 2 refuses batches; rejected operations and auth problems are surfaced', async () => {
  const rejected = [{ operationId: uuid(), kind: 'update' as const, eventIds: ['e1'], error: { code: 'unauthorized' as const, message: 'Permission lost' }, rejectedAt: '2026-12-01T10:30:00Z' }];
  const { inner, calls } = fakeInner(
    { getRejectedOperations: () => rejected, getLastError: () => ({ code: 'unauthorized', message: 'Sign in again', issues: [{ path: 'auth', message: 'invalid_token' }] }) },
    { status: 'offline' },
  );
  const repo = upgradeRepository(inner);
  const batch = await repo.applyBatch({ batchId: uuid(), operations: [] }, { operationId: uuid() });
  assert.ok(!batch.ok && batch.error.code === 'offline');
  assert.deepEqual(calls, [], 'the client never saw the batch');
  const state = repo.getSyncState();
  assert.equal(state.rejected?.length, 1);
  assert.equal(state.authProblem, 'invalid_token');
  const cal = await repo.updateCalendar('c1', { name: 'x' }, { operationId: uuid(), expectedRevision: 1 });
  assert.ok(!cal.ok && cal.error.reason === 'unsupported');
});
