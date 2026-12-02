// Priority 5 (sprint 4): end-to-end verification of persistent sign-in (ADR-020) with the
// real client (createRemoteConnection) against the real HTTP server and SQLite. Each test
// is one requirement of docs/sync/SESSION-VERIFICATION.md:
//   (a) resume after a restart with "stay signed in", none without it (OS store and the PWA rule)
//   (b) per-server isolation of tokens and the device-key binding
//   (c) revocation by sign-out, leave, remove-partner and refresh reuse, each wiping the
//       client's stored credentials
//   (d) a refresh token stolen without the device key is useless
//   (e) idle and absolute expiry
//   (f) only hashes on the server, at rest (database files and logs)
// Synthetic data only.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import type { SecureStorage } from '@synclife/contracts';
import {
  DEFAULT_SESSION_POLICY,
  DEVICE_KEY_ID,
  PERSIST_PREFIX,
  REFRESH_PATH,
  SESSION_KEY,
  createMemoryDeviceKeyStore,
  createMemoryKeyValueStore,
  createMemorySecureStorage,
  createRefreshProof,
  createRemoteConnection,
  jwkThumbprint,
  namespacedKey,
  parsePublicJwk,
  parseStoredSession,
  serverNamespace,
} from '@synclife/sync';
import type { Connection, DeviceKeyStore, MemoryKeyValueStore, StoredSession } from '@synclife/sync';
import { webcrypto } from 'node:crypto';
import { createMemoryKv, createWebSecureStorage } from '@synclife/platform';
import { DAY, MINUTE, api, errOf, startTestServer, uuid, waitFor } from './server-helpers';
import type { TestServer } from './server-helpers';

const PASSWORD = 'correct horse battery staple';
const ACCESS = DEFAULT_SESSION_POLICY.accessTtlMinutes * MINUTE;
const GRACE = DEFAULT_SESSION_POLICY.refreshGraceSeconds * 1000;
const HOUR = 60 * MINUTE;

// ---- storage doubles -------------------------------------------------------------------

type Storage = SecureStorage & { snapshot(): Record<string, string> };

/** Native shell: Keychain/Keystore keep every key across a restart (reuse the object). */
const osStorage = (): Storage => createMemorySecureStorage({ protection: 'os' });

/**
 * Stream E's PWA store, by its documented rule (packages/platform README, "PWA rule"): only keys
 * starting with "persist:" survive a reload; every other key is memory only. `reload()` is a page
 * reload: a new instance over the same disk.
 */
function pwaStorage(disk = new Map<string, string>()): Storage & { reload(): ReturnType<typeof pwaStorage>; disk: Map<string, string> } {
  const memory = new Map<string, string>();
  const persisted = (k: string) => k.startsWith(PERSIST_PREFIX);
  return {
    protection: 'non-extractable-key',
    disk,
    get: async (k) => (persisted(k) ? disk.get(k) : memory.get(k)) ?? null,
    set: async (k, v) => {
      (persisted(k) ? disk : memory).set(k, v);
    },
    delete: async (k) => {
      disk.delete(k);
      memory.delete(k);
    },
    clear: async () => {
      disk.clear();
      memory.clear();
    },
    snapshot: () => Object.fromEntries([...disk, ...memory]),
    reload: () => pwaStorage(disk),
  };
}

/** Records every key a connection touches in a shared store (to prove what it never reads). */
function watched<T extends object>(inner: T, seen: string[]): T {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown;
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        if (typeof args[0] === 'string') seen.push(args[0]);
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

// ---- network recorder: every secret the server handed out or received ---------------------

interface Sent {
  host: string;
  path: string;
  auth: string | null;
  body: string;
}
const secrets = new Set<string>();
function remember(value: unknown): void {
  if (typeof value === 'string' && value.length >= 8) secrets.add(value);
}
function recordingFetch(sent: Sent[] = []): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const body = typeof init?.body === 'string' ? init.body : '';
    sent.push({ host: url.host, path: url.pathname, auth: new Headers(init?.headers).get('authorization'), body });
    if (body) {
      const b = JSON.parse(body) as Record<string, unknown>;
      remember(b.refreshToken);
      remember(b.proof);
      remember(b.password);
      remember(b.code);
    }
    const res = await fetch(input, init);
    if (url.pathname.startsWith('/v1/auth/') || url.pathname.startsWith('/v1/invites')) {
      const v = ((await res.clone().json().catch(() => null)) as { value?: { token?: string; code?: string; refresh?: { token?: string } } } | null)?.value;
      remember(v?.token);
      remember(v?.code);
      remember(v?.refresh?.token);
    }
    return res;
  };
}

// ---- devices ---------------------------------------------------------------------------

interface Device {
  c: Connection;
  secure: Storage;
  keys: DeviceKeyStore;
  store: MemoryKeyValueStore;
  sent: Sent[];
  t: TestServer;
}

const open: Connection[] = [];
function device(t: TestServer, reuse: Partial<Pick<Device, 'secure' | 'keys' | 'store'>> = {}, wrap?: { storageSeen?: string[]; keysSeen?: string[] }): Device {
  const secure = reuse.secure ?? osStorage();
  const keys = reuse.keys ?? createMemoryDeviceKeyStore({ persistent: true });
  const store = reuse.store ?? createMemoryKeyValueStore();
  const sent: Sent[] = [];
  const c = createRemoteConnection({
    baseUrl: t.url,
    secureStorage: wrap?.storageSeen ? watched(secure, wrap.storageSeen) : secure,
    deviceKeys: wrap?.keysSeen ? watched(keys, wrap.keysSeen) : keys,
    store,
    fetch: recordingFetch(sent),
    now: () => new Date(t.clock.now()),
    syncIntervalMs: 0,
    streamRetryMs: { min: 30, max: 200 },
    probeMs: { min: 30, max: 200 },
  });
  open.push(c);
  return { c, secure, keys, store, sent, t };
}
const restart = (d: Device, secure: Storage = d.secure): Device => {
  d.c.close();
  return device(d.t, { secure, keys: d.keys, store: d.store });
};

const sessionKeyOf = (t: TestServer) => namespacedKey(SESSION_KEY, serverNamespace(t.url));
const deviceKeyIdOf = (t: TestServer) => namespacedKey(DEVICE_KEY_ID, serverNamespace(t.url));
/** What this device has stored for the server: the persistent record or this run's. */
function storedOf(d: Device): StoredSession | null {
  const snap = d.secure.snapshot();
  return parseStoredSession(snap[`${PERSIST_PREFIX}${sessionKeyOf(d.t)}`] ?? snap[sessionKeyOf(d.t)] ?? null);
}
/** Nothing of the session is left: no token, no refresh token, no device key. */
async function assertWiped(d: Device, label: string): Promise<void> {
  const snap = d.secure.snapshot();
  assert.deepEqual(
    Object.keys(snap).filter((k) => k.includes(SESSION_KEY)),
    [],
    `${label}: no stored session`,
  );
  assert.ok(!JSON.stringify(snap).includes('slt_') && !JSON.stringify(snap).includes('slr_'), `${label}: no token left in secure storage`);
  assert.equal(await d.keys.load(deviceKeyIdOf(d.t)), null, `${label}: device key deleted`);
  assert.equal(Object.keys(d.store.snapshot()).filter((k) => k.startsWith('synclife.sync.v1:event:')).length, 0, `${label}: cache wiped`);
}

let n = 0;
async function signUp(d: Device, persist: boolean, name = `V${++n}`): Promise<{ email: string; userId: string }> {
  const email = `verify-${name.toLowerCase()}-${n}@example.test`;
  const r = await d.c.auth.signUp({ email, password: PASSWORD, displayName: name, persist });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  return { email, userId: r.value.userId };
}

async function pair(a: Device, b: Device): Promise<void> {
  assert.ok((await a.c.pairing.createHousehold({ name: 'Verify household', workCalendar: { name: 'A Work', color: '#4389EE' } })).ok);
  const invite = await a.c.pairing.createInvite({ ttlMinutes: 60 });
  assert.ok(invite.ok);
  assert.ok((await b.c.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'B Work', color: '#A16CE5' } })).ok);
  await waitFor(async () => {
    const cals = await a.c.repository.listCalendars();
    return cals.ok && cals.value.length === 3;
  }, 'pairing visible to the first member');
}

interface FamilyRow {
  id: string;
  user_id: string;
  device_key_thumbprint: string;
  revoked_reason: string | null;
  persistent: number;
}
const familiesOf = (t: TestServer, userId: string) =>
  t.server.store.db.prepare('SELECT id, user_id, device_key_thumbprint, revoked_reason, persistent FROM session_families WHERE user_id = ? ORDER BY created_at').all(userId) as unknown as FamilyRow[];

async function thumbprintOf(keys: CryptoKeyPair): Promise<string> {
  return jwkThumbprint(parsePublicJwk(await crypto.subtle.exportKey('jwk', keys.publicKey))!);
}

/** A raw refresh, as an attacker or a stale copy would send it. */
async function rawRefresh(t: TestServer, refreshToken: string, keys: CryptoKeyPair, claimed?: ReturnType<typeof parsePublicJwk>) {
  const jwk = claimed ?? parsePublicJwk(await crypto.subtle.exportKey('jwk', keys.publicKey))!;
  const proof = await createRefreshProof(keys.privateKey, jwk!, {
    jti: uuid().replace(/-/g, '') + uuid().replace(/-/g, ''),
    iat: Math.floor(Date.parse(t.clock.now()) / 1000),
    htm: 'POST',
    htu: `${t.url}${REFRESH_PATH}`,
    rth: Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(refreshToken))).toString('base64url'),
  });
  remember(proof);
  return api(t.url, 'POST', REFRESH_PATH, { body: { refreshToken, proof } });
}

describe('session verification: real client, real HTTP server, SQLite', () => {
  let t: TestServer;
  let other: TestServer;
  before(async () => {
    t = await startTestServer({ seed: false });
    other = await startTestServer({ seed: false });
  });
  after(async () => {
    for (const c of open) c.close();
    await t.stop();
    await other.stop();
  });

  // (a) ----------------------------------------------------------------------------------

  test('(a) "stay signed in" survives a restart (OS store): resume renews silently after the access token expired', async () => {
    const d = device(t);
    const { userId } = await signUp(d, true);
    const before = storedOf(d)!;
    assert.equal(before.persistent, true);
    const later = restart(d);
    t.clock.advance(ACCESS + MINUTE);
    const r = await later.c.auth.resumeSession!();
    assert.ok(r.ok && r.value, JSON.stringify(r));
    assert.equal(r.value.persistent, true);
    assert.ok(r.value.renewableUntil);
    assert.notEqual(storedOf(later)!.token, before.token, 'a new access token');
    assert.notEqual(storedOf(later)!.refreshToken, before.refreshToken, 'the refresh token rotated');
    const acct = await later.c.auth.currentAccount();
    assert.ok(acct.ok && acct.value?.userId === userId);
    assert.deepEqual(familiesOf(t, userId).map((f) => [f.persistent, f.revoked_reason]), [[1, null]], 'still the one family of that sign-in');
  });

  test('(a) PWA, by Stream E’s rule (only persist: keys survive a reload): "stay signed in" survives; nothing else reaches disk', async () => {
    const tab = pwaStorage();
    const d = device(t, { secure: tab });
    await signUp(d, true);
    assert.deepEqual([...tab.disk.keys()], [`${PERSIST_PREFIX}${sessionKeyOf(t)}`], 'exactly the persistent session is written to disk');
    const reloaded = restart(d, tab.reload());
    t.clock.advance(ACCESS + MINUTE);
    const r = await reloaded.c.auth.resumeSession!();
    assert.ok(r.ok && r.value?.persistent === true, JSON.stringify(r));
  });

  test('(a) over Stream E’s real web store (@synclife/platform): persists as ciphertext only, resumes after a reload, sign-out leaves nothing', async () => {
    // E's own store logic and Node's WebCrypto; the "disk" is E's memory SecureKv (IndexedDB in a browser).
    const kv = createMemoryKv();
    const page = () => {
      const inner = createWebSecureStorage({ kv, subtle: webcrypto.subtle as unknown as SubtleCrypto, randomBytes: (len) => webcrypto.getRandomValues(new Uint8Array(len)) });
      return Object.assign(inner, { snapshot: () => ({}) as Record<string, string> });
    };
    const first = page();
    assert.equal(first.protection, 'non-extractable-key');
    const d = device(t, { secure: first });
    const { userId } = await signUp(d, true);
    const record = `${PERSIST_PREFIX}${sessionKeyOf(t)}`;
    const names = await kv.keys();
    assert.ok(names.some((k) => k.endsWith(record)), `the persistent session is on disk (${names.join(', ')})`);
    assert.ok(names.every((k) => k.endsWith(record) || k.startsWith('key:')), 'nothing else but E’s keys');
    const onDisk = async () => {
      let bytes = '';
      for (const k of await kv.keys()) {
        const v = (await kv.get(k)) as { data?: ArrayBuffer } | undefined;
        if (v?.data) bytes += Buffer.from(v.data).toString('latin1');
      }
      return bytes;
    };
    assert.ok((await onDisk()).length > 0 && !(await onDisk()).includes('slt_') && !(await onDisk()).includes('slr_'), 'ciphertext only: no token readable on disk');
    assert.ok(parseStoredSession(await first.get(record))?.refreshToken?.startsWith('slr_'), 'the page itself can read it back');

    // Reload: a new store over the same disk, a new connection.
    d.c.close();
    t.clock.advance(ACCESS + MINUTE);
    const reloaded = device(t, { secure: page(), keys: d.keys, store: d.store });
    const r = await reloaded.c.auth.resumeSession!();
    assert.ok(r.ok && r.value?.persistent === true && r.value.userId === userId, JSON.stringify(r));
    assert.ok(!(await onDisk()).includes('slr_'), 'the rotated refresh token is ciphertext too');

    assert.ok((await reloaded.c.auth.signOut()).ok);
    assert.ok((await kv.keys()).every((k) => !k.endsWith(record)), 'sign-out removes the persisted session');
    assert.equal(await reloaded.keys.load(deviceKeyIdOf(t)), null);
    const again = device(t, { secure: page(), keys: d.keys, store: d.store });
    const none = await again.c.auth.resumeSession!();
    assert.ok(none.ok && none.value === null);
  });

  test('(a) without "stay signed in" a restart needs a new sign-in (OS store, PWA, memory-only store); no refresh token is stored', async () => {
    // OS store, not requested.
    const os = device(t);
    await signUp(os, false);
    assert.ok(!JSON.stringify(os.secure.snapshot()).includes('slr_'), 'refresh token in memory only');
    const osAgain = restart(os);
    const r1 = await osAgain.c.auth.resumeSession!();
    assert.ok(r1.ok && r1.value === null);
    assert.ok(Object.keys(osAgain.secure.snapshot()).every((k) => !k.includes(SESSION_KEY)), 'the earlier run’s session was discarded');
    const acct = await osAgain.c.auth.currentAccount();
    assert.ok(acct.ok && acct.value === null);

    // PWA, not requested: nothing reaches disk.
    const tab = pwaStorage();
    const pwa = device(t, { secure: tab });
    await signUp(pwa, false);
    assert.equal(tab.disk.size, 0);
    const pwaAgain = restart(pwa, tab.reload());
    const r2 = await pwaAgain.c.auth.resumeSession!();
    assert.ok(r2.ok && r2.value === null);

    // Requested, but the platform cannot keep it ('memory'): not honoured.
    const mem = device(t, { secure: createMemorySecureStorage({ protection: 'memory' }) });
    const s = await mem.c.auth.signUp({ email: `verify-mem-${++n}@example.test`, password: PASSWORD, displayName: 'Mem', persist: true });
    assert.ok(s.ok && s.value.persistent === false);
    const memAgain = restart(mem);
    const r3 = await memAgain.c.auth.resumeSession!();
    assert.ok(r3.ok && r3.value === null);
  });

  // (b) ----------------------------------------------------------------------------------

  test('(b) server B never reads, sends or replaces server A’s tokens or device-key binding', async () => {
    const secure = osStorage();
    const keys = createMemoryDeviceKeyStore({ persistent: true });
    const a = device(t, { secure, keys });
    const { userId: aUser } = await signUp(a, true);
    const aRecord = secure.snapshot()[`${PERSIST_PREFIX}${sessionKeyOf(t)}`]!;
    const aSession = parseStoredSession(aRecord)!;
    const aKeys = (await keys.load(deviceKeyIdOf(t)))!;
    const [aFamily] = familiesOf(t, aUser);
    assert.equal(aFamily!.device_key_thumbprint, await thumbprintOf(aKeys), 'A’s family is bound to A’s key');

    const storageSeen: string[] = [];
    const keysSeen: string[] = [];
    const b = device(other, { secure, keys, store: createMemoryKeyValueStore() }, { storageSeen, keysSeen });
    const none = await b.c.auth.currentAccount();
    assert.ok(none.ok && none.value === null, 'B finds no session of its own');
    const { userId: bUser } = await signUp(b, true);
    other.clock.advance(ACCESS + MINUTE);
    assert.ok((await b.c.auth.currentAccount()).ok, 'B renews with its own refresh token and key');
    const bKeys = (await keys.load(deviceKeyIdOf(other)))!;
    assert.notEqual(await thumbprintOf(bKeys), await thumbprintOf(aKeys), 'a separate key per server');
    assert.equal(familiesOf(other, bUser)[0]!.device_key_thumbprint, await thumbprintOf(bKeys));

    const aNs = serverNamespace(t.url);
    assert.ok(storageSeen.length > 0 && storageSeen.every((k) => !k.includes(aNs)), 'B never touched a key of A’s namespace');
    assert.ok(keysSeen.length > 0 && keysSeen.every((k) => !k.includes(aNs)), 'B never touched A’s device key');
    for (const s of b.sent) {
      assert.equal(s.host, new URL(other.url).host, 'B only talks to B');
      for (const secret of [aSession.token, aSession.refreshToken!]) {
        assert.ok(!(s.auth ?? '').includes(secret) && !s.body.includes(secret), `A’s credentials never sent to B (${s.path})`);
      }
    }

    assert.ok((await b.c.auth.signOut()).ok);
    assert.equal(secure.snapshot()[`${PERSIST_PREFIX}${sessionKeyOf(t)}`], aRecord, 'A’s session survives B’s sign-in, renewal and sign-out');
    assert.equal(await keys.load(deviceKeyIdOf(t)), aKeys, 'A’s device key is the same object');
    t.clock.advance(ACCESS + MINUTE);
    const acct = await a.c.auth.currentAccount();
    assert.ok(acct.ok && acct.value?.userId === aUser, 'A still renews with its binding');
    assert.deepEqual(familiesOf(t, aUser).map((f) => f.revoked_reason), [null]);
  });

  // (c) ----------------------------------------------------------------------------------

  test('(c) sign-out ends the family on the server and wipes token, refresh token, device key and cache', async () => {
    const d = device(t);
    const { userId } = await signUp(d, true);
    const s = storedOf(d)!;
    const keys = (await d.keys.load(deviceKeyIdOf(t)))!;
    assert.ok((await d.c.auth.signOut()).ok);
    await assertWiped(d, 'sign-out');
    assert.deepEqual(familiesOf(t, userId).map((f) => f.revoked_reason), ['signed_out']);
    errOf(await api(t.url, 'GET', '/v1/account', { token: s.token }), 401);
    assert.equal(errOf(await rawRefresh(t, s.refreshToken!, keys), 401).reason, 'session_expired', 'even with the right key');
  });

  test('(c) leaving the household ends the leaver’s families and wipes their stored credentials; the partner keeps theirs', async () => {
    const stay = device(t);
    const leaver = device(t);
    const { userId: stayUser } = await signUp(stay, true, 'Stay');
    const { userId: leaverUser } = await signUp(leaver, true, 'Leaver');
    await pair(stay, leaver);
    assert.ok((await leaver.c.pairing.leaveHousehold()).ok);
    await assertWiped(leaver, 'leave');
    const acct = await leaver.c.auth.currentAccount();
    assert.ok(acct.ok && acct.value === null, 'signed out on this device');
    assert.deepEqual(familiesOf(t, leaverUser).map((f) => f.revoked_reason), ['membership_revoked']);
    assert.deepEqual(familiesOf(t, stayUser).map((f) => f.revoked_reason), [null]);
    assert.ok(storedOf(stay), 'the partner stays signed in');
  });

  test('(c) a removed partner’s device learns it, keeps the reason, and wipes its stored credentials', async () => {
    const remover = device(t);
    const removed = device(t);
    const { userId: removerUser } = await signUp(remover, true, 'Remover');
    const { userId: removedUser } = await signUp(removed, true, 'Removed');
    await pair(remover, removed);
    assert.ok((await removed.c.repository.listCalendars()).ok);
    assert.ok((await remover.c.pairing.removePartner()).ok);
    await waitFor(() => removed.c.repository.getSyncState().authProblem === 'membership_revoked', 'the removed partner is told why');
    await waitFor(async () => storedOf(removed) === null && (await removed.keys.load(deviceKeyIdOf(t))) === null, 'credentials wiped');
    await assertWiped(removed, 'removed');
    await removed.c.repository.sync().catch(() => undefined);
    assert.equal(removed.c.repository.getSyncState().authProblem, 'membership_revoked', 'still says why after the wipe');
    assert.deepEqual(familiesOf(t, removedUser).map((f) => f.revoked_reason), ['membership_revoked']);
    assert.deepEqual(familiesOf(t, removerUser).map((f) => f.revoked_reason), [null]);
  });

  test('(c) refresh-token reuse (a cloned device presents a spent token) ends the family; both copies wipe their credentials', async () => {
    const original = device(t);
    const { userId } = await signUp(original, true);
    // A byte-for-byte copy of the device's storage (for example a restored backup), key included.
    const cloneSecure = osStorage();
    for (const [k, v] of Object.entries(original.secure.snapshot())) await cloneSecure.set(k, v);
    const cloneKeys = createMemoryDeviceKeyStore({ persistent: true });
    await cloneKeys.save(deviceKeyIdOf(t), (await original.keys.load(deviceKeyIdOf(t)))!);

    t.clock.advance(ACCESS + MINUTE);
    assert.ok((await original.c.auth.currentAccount()).ok, 'the original renews: its old refresh token is spent');
    t.clock.advance(GRACE + 1000);
    const clone = device(t, { secure: cloneSecure, keys: cloneKeys });
    const r = await clone.c.auth.resumeSession!();
    assert.ok(r.ok && r.value === null, 'the clone’s reuse is refused');
    await assertWiped(clone, 'clone');
    assert.deepEqual(familiesOf(t, userId).map((f) => f.revoked_reason), ['refresh_reuse']);
    const acct = await original.c.auth.currentAccount();
    assert.ok(acct.ok && acct.value === null, 'the original is signed out too');
    await assertWiped(original, 'original');
  });

  // (d) ----------------------------------------------------------------------------------

  test('(d) a refresh token stolen without the device key gets nothing, ends the family, and the device then signs out', async () => {
    const victim = device(t);
    const { userId } = await signUp(victim, true);
    const stolen = storedOf(victim)!.refreshToken!;
    const keys = (await victim.keys.load(deviceKeyIdOf(t)))!;
    assert.equal(keys.privateKey.extractable, false, 'the private key cannot be exported');
    await assert.rejects(crypto.subtle.exportKey('jwk', keys.privateKey));
    await assert.rejects(crypto.subtle.exportKey('pkcs8', keys.privateKey));

    // The thief signs with their own key, claiming the victim's public key.
    const thief = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
    const victimJwk = parsePublicJwk(await crypto.subtle.exportKey('jwk', keys.publicKey))!;
    const attempt = await rawRefresh(t, stolen, thief, victimJwk);
    assert.equal(errOf(attempt, 401).reason, 'device_key_mismatch');
    assert.ok(!JSON.stringify(attempt.body).includes('slt_') && !JSON.stringify(attempt.body).includes('slr_'), 'no token handed out');
    const again = await rawRefresh(t, stolen, thief);
    assert.equal(errOf(again, 401).reason, 'session_expired', 'and the family is over');
    assert.deepEqual(familiesOf(t, userId).map((f) => f.revoked_reason), ['device_key_mismatch']);

    const acct = await victim.c.auth.currentAccount();
    assert.ok(acct.ok && acct.value === null, 'the victim’s device is signed out and asks for the password');
    await assertWiped(victim, 'victim');
  });

  // (e) ----------------------------------------------------------------------------------

  test('(e) idle limit: unused for longer than 14 days, the server refuses even a valid proof and the client wipes everything', async () => {
    const d = device(t);
    await signUp(d, true);
    const s = storedOf(d)!;
    const keys = (await d.keys.load(deviceKeyIdOf(t)))!;
    d.c.close();
    t.clock.advance(DEFAULT_SESSION_POLICY.persistentIdleDays * DAY + MINUTE);
    assert.equal(errOf(await rawRefresh(t, s.refreshToken!, keys), 401).reason, 'session_expired', 'server: idle limit');
    const later = device(t, { secure: d.secure, keys: d.keys, store: d.store });
    const r = await later.c.auth.resumeSession!();
    assert.ok(r.ok && r.value === null);
    await assertWiped(later, 'idle');
  });

  test('(e) absolute limit: used every 10 days it renews, but never past 30 days from the password', async () => {
    const d = device(t);
    await signUp(d, true);
    const signedInAt = Date.parse(t.clock.now());
    const absolute = signedInAt + DEFAULT_SESSION_POLICY.persistentAbsoluteDays * DAY;
    for (let day = 10; day < DEFAULT_SESSION_POLICY.persistentAbsoluteDays; day += 10) {
      t.clock.advance(10 * DAY);
      const acct = await d.c.auth.currentAccount();
      assert.ok(acct.ok && acct.value, `day ${day}: renewed`);
      assert.ok(Date.parse(storedOf(d)!.renewableUntil!) <= absolute, `day ${day}: never renewable past the absolute limit`);
    }
    const s = storedOf(d)!;
    const keys = (await d.keys.load(deviceKeyIdOf(t)))!;
    t.clock.advance(absolute - Date.parse(t.clock.now()) + MINUTE);
    assert.equal(errOf(await rawRefresh(t, s.refreshToken!, keys), 401).reason, 'session_expired', 'server: absolute limit');
    const acct = await d.c.auth.currentAccount();
    assert.ok(acct.ok && acct.value === null);
    await assertWiped(d, 'absolute');
  });

  test('(e) without "stay signed in": renewable within the app run for at most 24 hours', async () => {
    const d = device(t);
    await signUp(d, false);
    const start = Date.parse(t.clock.now());
    for (const h of [11, 22]) {
      t.clock.advance(11 * HOUR);
      const acct = await d.c.auth.currentAccount();
      assert.ok(acct.ok && acct.value, `${h} h: renewed in this run`);
    }
    t.clock.advance(start + DEFAULT_SESSION_POLICY.sessionAbsoluteHours * HOUR - Date.parse(t.clock.now()) + MINUTE);
    const acct = await d.c.auth.currentAccount();
    assert.ok(acct.ok && acct.value === null, 'past 24 h: sign in again');
    assert.ok(Object.keys(d.secure.snapshot()).every((k) => !k.includes(SESSION_KEY)));
  });

  // (f) ----------------------------------------------------------------------------------

  test('(f) at rest the servers hold only hashes: no token, refresh token, proof, invite code or password in the database files or the logs', async () => {
    assert.ok(secrets.size > 40, `collected ${secrets.size} secrets from the flows above`);
    assert.ok(secrets.has(PASSWORD));
    for (const server of [t, other]) {
      const db = server.server.store.db;
      const hex64 = /^[0-9a-f]{64}$/;
      for (const [table, column] of [['sessions', 'token_hash'], ['refresh_tokens', 'token_hash'], ['invites', 'code_hash']] as const) {
        const values = (db.prepare(`SELECT ${column} AS v FROM ${table}`).all() as { v: string }[]).map((r) => r.v);
        assert.ok(values.every((v) => hex64.test(v)), `${table}.${column} holds SHA-256 hex only`);
      }
      assert.ok((db.prepare('SELECT device_key_thumbprint AS v FROM session_families').all() as { v: string }[]).every((r) => /^[A-Za-z0-9_-]{43}$/.test(r.v)), 'public-key thumbprints only');
      // The files themselves (main database, write-ahead log, shared memory), as a disk image would hold them.
      const files = [server.dbPath, `${server.dbPath}-wal`, `${server.dbPath}-shm`].filter((f) => existsSync(f));
      assert.ok(files.length >= 1);
      for (const file of files) {
        const bytes = readFileSync(file).toString('latin1');
        assert.ok(!bytes.includes('slt_') && !bytes.includes('slr_'), `${file}: no token prefix anywhere`);
        for (const secret of secrets) assert.ok(!bytes.includes(secret), `${file}: a secret was found at rest`);
      }
      const logs = JSON.stringify(server.logs);
      assert.ok(server.logs.length > 0);
      for (const secret of secrets) assert.ok(!logs.includes(secret), 'a secret was found in the logs');
      assert.ok(!logs.includes('@example.test'), 'no e-mail address in the logs');
    }
  });
});
