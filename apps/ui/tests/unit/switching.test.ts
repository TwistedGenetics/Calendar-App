// ISS-030: switching connections is transactional. ISS-032: a household server that
// can't be reached (or answers with an error) is never reported as "You're offline".
// The controller runs on the real demo sync stack; "servers" are either a second
// in-process demo presented as a household server, or the REAL @synclife/sync
// createRemoteConnection over a fake fetch (no network).
import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ok } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';
import { IDS } from '@synclife/contracts/fixtures';
import { createMemorySecureStorage, namespacedKey, serverNamespace, SESSION_KEY } from '@synclife/sync';
import { sequentialUuids } from '../../src/domain/ids';
import type { EditorValues } from '../../src/model/mapping';
import { describeError } from '../../src/model/errors';
import { connectionProblemText, type AppConnection, type ConnectionConfig } from '../../src/services/connection';
import { createDemoConnection, DEMO_EMAILS, DEMO_PASSWORD } from '../../src/services/demoConnection';
import { createServerConnection, diagnose, problemFromReason } from '../../src/services/remoteConnection';
import { createHarness } from './harness';

const uuid = sequentialUuids('5300');
const values = (v: Partial<EditorValues> = {}): EditorValues => ({
  calendarId: 'family',
  title: 'Queued before switching',
  allDay: false,
  date: '2026-12-05',
  start: '19:00',
  end: '21:00',
  location: '',
  notes: '',
  ...v,
});

/** A second in-process household presented as a household server (real auth, pairing and repository). */
function demoAsServer(config: ConnectionConfig, ids = sequentialUuids('5400')) {
  const inner = createDemoConnection({ now: () => NOW, newId: ids });
  const record = { closed: false, inner };
  const conn: AppConnection = {
    mode: 'server',
    label: new URL(config.serverUrl!).host,
    auth: inner.auth,
    pairing: inner.pairing,
    openRepository: () => inner.openRepository(),
    close() {
      record.closed = true;
      inner.close();
    },
  };
  return { conn, record };
}

function serverFactory() {
  const made: { config: ConnectionConfig; record: { closed: boolean; inner: ReturnType<typeof createDemoConnection> } }[] = [];
  const server = (config: ConnectionConfig): Result<AppConnection> => {
    const s = demoAsServer(config);
    made.push({ config, record: s.record });
    return ok(s.conn);
  };
  return { made, server };
}

const SERVER = { mode: 'server', serverUrl: 'https://calendar.example.org' } as const;

test('ISS-030: choosing a household server and failing or backing out of its sign-in leaves the household, session and offline queue as they were', async () => {
  const { made, server } = serverFactory();
  const h = await createHarness({ server });
  await h.commands.setOnline(false);
  const id = uuid();
  assert.deepEqual(await h.commands.saveEvent(values(), id), { ok: true });
  assert.equal(h.state.sync.pendingOperations, 1);
  const events = h.state.events.length;

  assert.deepEqual(await h.commands.useConnection(SERVER), { ok: true });
  assert.equal(made.length, 1);
  assert.deepEqual([h.state.connection.mode, h.state.pendingConnection?.mode, h.state.pendingConnection?.label], ['demo', 'server', 'calendar.example.org']);
  assert.deepEqual([h.controller.connection().mode, h.controller.authConnection().mode], ['demo', 'server'], 'sign-in now targets the server; the demo stays active');
  assert.equal(h.state.account.status, 'ready', 'still in the household');

  const failed = await h.commands.signIn(DEMO_EMAILS[IDS.jamie]!, 'not the password!');
  assert.deepEqual(failed.ok ? null : failed.message, 'The email or password isn’t right.');
  assert.deepEqual([h.state.connection.mode, h.state.account.status, h.state.household.actingUserId], ['demo', 'ready', IDS.jamie]);
  assert.equal(h.state.events.length, events, 'calendar data untouched');
  assert.equal(h.state.sync.pendingOperations, 1, 'offline queue untouched');
  assert.equal(made[0]!.record.closed, false, 'the pending server stays chosen until the user backs out');

  h.commands.cancelConnection();
  assert.equal(h.state.pendingConnection, null);
  assert.equal(made[0]!.record.closed, true, 'backing out closes only the pending connection');
  assert.equal(h.controller.authConnection(), h.controller.connection());

  await h.commands.setOnline(true);
  assert.deepEqual([h.state.sync.status, h.state.sync.pendingOperations], ['online', 0]);
  assert.ok(h.backend().inspect.event(id), 'the queued change replayed to the original household');
});

test('ISS-030: only a successful sign-in on the chosen server switches to it', async () => {
  const { made, server } = serverFactory();
  const h = await createHarness({ server });
  await h.commands.useConnection({ mode: 'server', serverUrl: ' https://calendar.example.org/ ' });
  assert.equal(made[0]!.config.serverUrl, 'https://calendar.example.org', 'address normalised before use');
  const r = await h.commands.signIn(DEMO_EMAILS[IDS.sam]!, DEMO_PASSWORD);
  assert.deepEqual(r, { ok: true });
  assert.deepEqual([h.state.connection.mode, h.state.connection.label, h.state.connection.serverUrl], ['server', 'calendar.example.org', 'https://calendar.example.org']);
  assert.equal(h.state.pendingConnection, null);
  assert.deepEqual([h.state.account.status, h.state.household.actingUserId, h.state.currentUser], ['ready', IDS.sam, 'sam']);
  assert.equal(h.state.events.length, 82, 'the server household loaded');
  assert.equal(h.controller.connection().mode, 'server');
  assert.equal(made[0]!.record.closed, false, 'the new connection is in use');
});

test('ISS-030: choosing the current connection again drops the pending one; an equal address reuses it; a new one replaces it', async () => {
  const { made, server } = serverFactory();
  const h = await createHarness({ server });
  await h.commands.useConnection(SERVER);
  await h.commands.useConnection({ mode: 'server', serverUrl: 'https://calendar.example.org/' });
  assert.equal(made.length, 1, 'same address: same pending connection');
  await h.commands.useConnection({ mode: 'server', serverUrl: 'https://other.example.org' });
  assert.deepEqual([made.length, made[0]!.record.closed, h.state.pendingConnection?.label], [2, true, 'other.example.org']);
  await h.commands.useConnection({ mode: 'demo' });
  assert.deepEqual([made[1]!.record.closed, h.state.pendingConnection, h.state.connection.mode], [true, null, 'demo']);
  const bad = await h.commands.useConnection({ mode: 'server', serverUrl: 'http://example.com' });
  assert.ok(!bad.ok && /https/.test(bad.message) && bad.fieldErrors.serverUrl, 'invalid address refused before anything is created');
  assert.equal(made.length, 2);
});

test('ISS-030: a server this device is still signed in to is switched to without a new sign-in', async () => {
  const signedIn = demoAsServer(SERVER);
  assert.ok((await signedIn.record.inner.auth.signIn({ email: DEMO_EMAILS[IDS.sam]!, password: DEMO_PASSWORD })).ok);
  const h = await createHarness({ server: () => ok(signedIn.conn) });
  const r = await h.commands.useConnection(SERVER);
  assert.deepEqual(r, { ok: true, switched: true });
  assert.deepEqual([h.state.connection.mode, h.state.account.status, h.state.household.actingUserId], ['server', 'ready', IDS.sam]);
});

// ---------------------------------------------------------------- the real @synclife/sync client, fake network

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;

/** Replaces globalThis.fetch for one test. Records which hosts were contacted and with which token. */
async function withFetch<T>(handler: Handler, fn: (log: { host: string; path: string; auth: string | null }[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const log: { host: string; path: string; auth: string | null }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = (init.headers ?? {}) as Record<string, string>;
    log.push({ host: url.host, path: url.pathname, auth: headers.authorization ?? null });
    return handler(url, init);
  }) as typeof fetch;
  try {
    return await fn(log);
  } finally {
    globalThis.fetch = original;
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const GRANT = (token: string) => json(200, { ok: true, value: { token, session: { userId: IDS.jamie, expiresAt: '2027-01-01T00:00:00Z' } } });
const DENIED = json(401, { ok: false, error: { code: 'unauthorized', message: 'The email or password isn’t right.', reason: 'invalid_credentials' } });

test('ISS-030: each household server keeps its own session token; trying another server never reads, sends or replaces it', async () => {
  const storage = createMemorySecureStorage();
  await withFetch(
    async (url, init) => {
      if (url.pathname === '/v1/auth/sign-in') {
        const body = JSON.parse(String(init.body)) as { email: string };
        return body.email === 'a@example.invalid' ? GRANT('token-for-server-a') : DENIED.clone();
      }
      return new Response('unavailable', { status: 503 });
    },
    async (log) => {
      const a = createServerConnection('https://a.example.org', storage, () => NOW);
      assert.ok(a.ok);
      if (!a.ok) return;
      assert.ok((await a.value.auth.signIn({ email: 'a@example.invalid', password: 'long enough password' })).ok);
      // @synclife/sync keeps the session under the server's namespace (ui-008); the UI passes the storage as it is.
      const keyA = namespacedKey(SESSION_KEY, serverNamespace('https://a.example.org'));
      assert.deepEqual(Object.keys(storage.snapshot()), [keyA], 'stored under server A’s namespace only, once');
      assert.match(keyA, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'a valid platform secure-storage key');
      const tokenA = storage.snapshot()[keyA];
      assert.match(tokenA!, /token-for-server-a/);

      const b = createServerConnection('https://b.example.org', storage, () => NOW);
      assert.ok(b.ok);
      if (!b.ok) return;
      assert.deepEqual(await b.value.auth.currentAccount(), ok(null), 'server B sees no session');
      const failed = await b.value.auth.signIn({ email: 'b@example.invalid', password: 'long enough password' });
      assert.ok(!failed.ok && failed.error.reason === 'invalid_credentials');
      assert.equal(storage.snapshot()[keyA], tokenA, 'server A’s session survives a failed sign-in elsewhere');
      assert.equal(log.filter((r) => r.host === 'b.example.org' && r.auth !== null).length, 0, 'server A’s token was never sent to server B');
      b.value.close();
      a.value.close();
    },
  );
});

// ---------------------------------------------------------------- ISS-032

function serverHarness(storage = createMemorySecureStorage()) {
  return createHarness({ server: (config) => createServerConnection(config.serverUrl!, storage, () => NOW) });
}

async function trySignIn(h: Awaited<ReturnType<typeof serverHarness>>, host: string) {
  assert.ok((await h.commands.useConnection({ mode: 'server', serverUrl: `https://${host}` })).ok);
  const r = await h.commands.signIn('someone@example.invalid', 'long enough password');
  return r.ok ? null : r.message;
}

test('ISS-032: unreachable, failing and non-SYNC LIFE servers are explained by name; the server’s own answers are not', async () => {
  await withFetch(
    (url) => {
      switch (url.host) {
        case 'unreachable.example.invalid':
          throw new TypeError('Failed to fetch'); // DNS, TLS, refused, or blocked by connect-src: the browser says the same
        case 'broken.example.invalid':
          return new Response('Internal error', { status: 500, headers: { 'content-type': 'text/plain' } });
        case 'webpage.example.invalid':
          return new Response('<!doctype html><title>Not found</title>', { status: 404, headers: { 'content-type': 'text/html' } });
        case 'jsonerror.example.invalid':
          return json(503, { ok: false, error: { code: 'unknown', message: 'Database unavailable' } });
        default:
          return DENIED.clone();
      }
    },
    async () => {
      const h = await serverHarness();
      assert.equal(await trySignIn(h, 'unreachable.example.invalid'), 'Can’t reach unreachable.example.invalid. Check the address or try again later.');
      assert.equal(await trySignIn(h, 'broken.example.invalid'), 'broken.example.invalid had a problem and couldn’t finish. Try again later.');
      assert.equal(await trySignIn(h, 'jsonerror.example.invalid'), 'jsonerror.example.invalid had a problem and couldn’t finish. Try again later.');
      assert.equal(await trySignIn(h, 'webpage.example.invalid'), 'webpage.example.invalid answered, but it doesn’t look like a SYNC LIFE server. Check the address.');
      assert.equal(await trySignIn(h, 'real.example.invalid'), 'The email or password isn’t right.', 'a wrong password is the server’s own answer');
      assert.deepEqual([h.state.connection.mode, h.state.account.status], ['demo', 'ready'], 'none of this touched the household');
      h.controller.dispose();
    },
  );
});

test('ISS-032: with the device offline the message says so, and nothing is sent', async () => {
  const nav = globalThis.navigator as unknown as Record<string, unknown>;
  const had = Object.getOwnPropertyDescriptor(nav, 'onLine');
  Object.defineProperty(nav, 'onLine', { value: false, configurable: true });
  try {
    await withFetch(
      () => DENIED.clone(),
      async (log) => {
        const h = await serverHarness();
        assert.equal(await trySignIn(h, 'calendar.example.org'), 'You’re offline. Connect and try again.');
        assert.equal(log.length, 0, 'no request while the device is offline');
        h.controller.dispose();
      },
    );
  } finally {
    if (had) Object.defineProperty(nav, 'onLine', had);
    else delete nav.onLine;
  }
});

test('ISS-032: errors in server mode use the connection wording, with what was (not) done', () => {
  const text = connectionProblemText('unreachable', 'calendar.example.org');
  assert.equal(describeError({ code: 'offline', message: 'x' }, 'import', undefined, text), 'Can’t reach calendar.example.org. Check the address or try again later. Nothing was imported.');
  assert.equal(describeError({ code: 'offline', message: 'x' }, 'import'), 'You’re offline. Rota imports need a connection. Nothing was imported.', 'demo wording unchanged');
  assert.equal(describeError({ code: 'conflict', message: 'x' }, 'save', undefined, text), 'Someone changed this since you opened it. Choose which version to keep.', 'server answers keep their own wording');
});

test('ui-008 (v0.3): failures are explained from the transport’s reasons only', () => {
  const e = (reason?: string, status?: number) => ({ ...(reason ? { reason } : {}), ...(status ? { status } : {}) });
  assert.equal(diagnose(e('device_offline'), false), 'device-offline');
  assert.equal(diagnose(e('network'), false), 'unreachable');
  assert.equal(diagnose(e('timeout'), false), 'unreachable');
  assert.equal(diagnose(e('network'), true), 'device-offline', 'navigator.onLine false: the device');
  assert.equal(diagnose(e('server_error', 502), false), 'server-error');
  assert.equal(diagnose(e('bad_response', 404), false), 'not-synclife');
  assert.equal(diagnose(e('rate_limited'), false), null, 'server answers keep their own wording');
  assert.equal(diagnose({ code: 'unknown', status: 503 }, false), 'server-error', 'the server’s own answer at 5xx without a reason');
  assert.equal(diagnose({ code: 'unknown', status: 400 }, false), null);
  assert.equal(diagnose(e(), false), null, 'no reason: no guess');
  assert.equal(problemFromReason({}), undefined);
});
