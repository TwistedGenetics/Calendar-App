// ui-008 / ISS-052: createRemoteConnection keeps each household server's session
// and cache in its own namespace. Two real servers share one device's secure
// storage: a connection never reads or sends another server's token. Data stored
// by the sprint 3 UI wrapper (same derivation) is found unchanged. Synthetic data.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PERSIST_PREFIX, SESSION_KEY, createMemoryDeviceKeyStore, createMemoryKeyValueStore, createMemorySecureStorage, createRemoteConnection, namespacedKey, serverNamespace } from '@synclife/sync';
import type { Connection, DeviceKeyStore } from '@synclife/sync';
import { startTestServer, waitFor } from './server-helpers';
import type { TestServer } from './server-helpers';

const PASSWORD = 'correct horse battery staple';
/** The sprint 3 UI's derivation, written out independently (apps/ui/src/services/remoteConnection.ts). */
const uiNamespace = (baseUrl: string) => createHash('sha256').update(`synclife-server:${baseUrl}`).digest('hex').slice(0, 32);

describe('one namespace per household server', () => {
  let a: TestServer;
  let b: TestServer;
  const open: Connection[] = [];
  before(async () => {
    a = await startTestServer({ seed: false });
    b = await startTestServer({ seed: false });
  });
  after(async () => {
    for (const c of open) c.close();
    await a.stop();
    await b.stop();
  });

  /** One device: OS-protected secure storage and a durable key store, so "stay signed in" survives a restart. */
  const keysOf = new WeakMap<object, DeviceKeyStore>();
  const deviceStorage = () => {
    const secure = createMemorySecureStorage({ protection: 'os' });
    keysOf.set(secure, createMemoryDeviceKeyStore({ persistent: true }));
    return secure;
  };

  function connect(url: string, secure: ReturnType<typeof createMemorySecureStorage>, seen?: { url: string; auth: string | null }[]) {
    const c = createRemoteConnection({
      baseUrl: url,
      secureStorage: secure,
      deviceKeys: keysOf.get(secure)!,
      store: createMemoryKeyValueStore(),
      syncIntervalMs: 0,
      fetch: (input, init) => {
        seen?.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
        return fetch(input, init);
      },
    });
    open.push(c);
    return c;
  }

  test('the derivation is the sprint 3 UI’s, so its stored session is found without its wrapper', async () => {
    assert.equal(serverNamespace(a.url), uiNamespace(a.url));
    const secure = deviceStorage();
    const first = connect(a.url, secure);
    assert.ok((await first.auth.signUp({ email: 'ns-a@example.test', password: PASSWORD, displayName: 'A', persist: true })).ok);
    // The UI wrapper's namespace; a persistent session carries the platform's persist: prefix (Stream E's PWA rule).
    const key = `${PERSIST_PREFIX}synclife.session.v1:${uiNamespace(a.url)}`;
    assert.deepEqual(Object.keys(secure.snapshot()).filter((k) => k.includes('synclife.session')), [key], 'stored exactly where the UI wrapper put it');
    first.close();
    // A later app start (no wrapper) finds it.
    const again = connect(a.url, secure);
    const account = await again.auth.currentAccount();
    assert.ok(account.ok && account.value?.displayName === 'A');
  });

  test('a second server never reads, sends or replaces the first server’s token', async () => {
    const secure = deviceStorage();
    const toA = connect(a.url, secure);
    assert.ok((await toA.auth.signUp({ email: 'two-a@example.test', password: PASSWORD, displayName: 'Two' })).ok);
    const tokenA = JSON.parse(secure.snapshot()[namespacedKey(SESSION_KEY, serverNamespace(a.url))]!).token as string;
    const seen: { url: string; auth: string | null }[] = [];
    const toB = connect(b.url, secure, seen);
    const none = await toB.auth.currentAccount();
    assert.ok(none.ok && none.value === null, 'B has no session of its own');
    const wrong = await toB.auth.signIn({ email: 'two-a@example.test', password: PASSWORD });
    assert.ok(!wrong.ok, 'the account exists only on A');
    assert.ok((await toB.auth.signUp({ email: 'two-b@example.test', password: PASSWORD, displayName: 'Bee' })).ok);
    await waitFor(() => seen.some((s) => s.auth !== null), 'B used its own token');
    assert.ok(seen.every((s) => s.url.startsWith(b.url) && s.auth !== `Bearer ${tokenA}`), 'A’s token never went to B');
    const keys = Object.keys(secure.snapshot()).filter((k) => k.startsWith('synclife.session'));
    assert.deepEqual(keys.sort(), [namespacedKey(SESSION_KEY, serverNamespace(a.url)), namespacedKey(SESSION_KEY, serverNamespace(b.url))].sort());
    assert.equal(JSON.parse(secure.snapshot()[namespacedKey(SESSION_KEY, serverNamespace(a.url))]!).token, tokenA, 'A’s session is untouched');
    assert.equal(secure.snapshot()[SESSION_KEY], undefined, 'nothing un-namespaced');
  });

  test('a session the sprint 3 UI stored under its normalisation of an address ending in "//" is moved', async () => {
    const secure = deviceStorage();
    const seed = connect(a.url, secure);
    assert.ok((await seed.auth.signUp({ email: 'slash@example.test', password: PASSWORD, displayName: 'Slash', persist: true })).ok);
    seed.close();
    const value = secure.snapshot()[`${PERSIST_PREFIX}${namespacedKey(SESSION_KEY, serverNamespace(a.url))}`]!;
    assert.ok(value, 'the persistent session is stored');
    const legacyKey = `synclife.session.v1:${uiNamespace(`${a.url}/`)}`; // the UI kept one of the two slashes
    await secure.clear();
    await secure.set(legacyKey, value);
    const moved = connect(`${a.url}//`, secure);
    const account = await moved.auth.currentAccount();
    assert.ok(account.ok && account.value?.displayName === 'Slash');
    assert.equal(secure.snapshot()[legacyKey], undefined);
    assert.equal(secure.snapshot()[namespacedKey(SESSION_KEY, serverNamespace(a.url))], value);
  });

  test('the default cache database is the server’s own (synclife-sync-<namespace>)', async () => {
    const names: string[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: {
        open(name: string) {
          names.push(name);
          const req: { onerror?: () => void; error: Error } = { error: new Error('synthetic: no IndexedDB in this test') };
          setTimeout(() => req.onerror?.(), 0);
          return req;
        },
      },
    });
    try {
      const c = createRemoteConnection({ baseUrl: a.url, secureStorage: createMemorySecureStorage(), syncIntervalMs: 0 });
      open.push(c);
      await c.repository.listCalendars().catch(() => undefined);
      assert.deepEqual([...new Set(names)], [`synclife-sync-${uiNamespace(a.url)}`]);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
      else delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
  });
});
