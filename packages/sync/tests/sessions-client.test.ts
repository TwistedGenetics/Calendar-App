// ADR-020 persistent sign-in, client side (createLocalConnection over the in-process
// backend, which runs the same core as the server): resumeSession, automatic renewal,
// where credentials live, the non-extractable device key, two tabs racing, clock
// skew, offline start-up, expiry, sign-out and removal. Synthetic data only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SESSION_POLICY, DEVICE_KEY_ID, PERSIST_PREFIX, SESSION_KEY, createLocalConnection, createMemoryBackend, createMemoryDeviceKeyStore, createMemoryKeyValueStore, createMemorySecureStorage, createPbkdf2Hasher, parseStoredSession } from '@synclife/sync';
import type { DeviceKeyStore, MemoryBackend } from '@synclife/sync';
import { DAY, MINUTE, ManualClock } from './helpers';

const PASSWORD = 'correct horse battery staple';
const ACCESS = DEFAULT_SESSION_POLICY.accessTtlMinutes * MINUTE;

function world() {
  const clock = new ManualClock();
  const backend = createMemoryBackend({ clock: clock.now, passwordHasher: createPbkdf2Hasher({ iterations: 1000 }) });
  return { clock, backend };
}

interface DeviceStorage {
  secure: ReturnType<typeof createMemorySecureStorage>;
  keys: DeviceKeyStore;
}

/** A phone: OS-protected secure storage and a durable key store (both survive "restarts" when reused). */
const phone = (): DeviceStorage => ({ secure: createMemorySecureStorage({ protection: 'os' }), keys: createMemoryDeviceKeyStore({ persistent: true }) });

function open(backend: MemoryBackend, d: DeviceStorage, now: () => Date) {
  return createLocalConnection(backend, { secureStorage: d.secure, deviceKeys: d.keys, store: createMemoryKeyValueStore(), now });
}

/** A persistent session lives under the platform's persist: key (Stream E's PWA rule); one of this app run under the plain key. */
const PERSIST_KEY = `${PERSIST_PREFIX}${SESSION_KEY}`;
const stored = (d: DeviceStorage) => parseStoredSession(d.secure.snapshot()[PERSIST_KEY] ?? d.secure.snapshot()[SESSION_KEY] ?? null);

describe('persistent sign-in: client', () => {
  test('"stay signed in" survives a restart; resumeSession renews an expired access token silently', async () => {
    const { clock, backend } = world();
    const device = phone();
    const now = () => new Date(clock.now());
    const first = open(backend, device, now);
    const up = await first.auth.signUp({ email: 'stay@example.test', password: PASSWORD, displayName: 'Stay', persist: true });
    assert.ok(up.ok);
    assert.equal(up.value.persistent, true);
    assert.equal(Date.parse(up.value.renewableUntil!) - Date.parse(clock.now()), DEFAULT_SESSION_POLICY.persistentIdleDays * DAY);
    assert.ok(!JSON.stringify(up.value).includes('slr_') && !JSON.stringify(up.value).includes('slt_'), 'no token crosses the AuthAdapter');
    const s1 = stored(device)!;
    assert.match(s1.refreshToken ?? '', /^slr_/, 'persistent: the refresh token is in secure storage');
    assert.ok(await device.keys.load(DEVICE_KEY_ID), 'and the device key in the key store');
    first.close();

    // Restart within the access lifetime: resumed without a request.
    const second = open(backend, device, now);
    const resumed = await second.auth.resumeSession!();
    assert.ok(resumed.ok && resumed.value?.persistent === true);
    second.close();

    // Restart after the access token expired: renewed (rotated) on resume.
    clock.advance(ACCESS + MINUTE);
    const third = open(backend, device, now);
    const renewed = await third.auth.resumeSession!();
    assert.ok(renewed.ok && renewed.value);
    const s2 = stored(device)!;
    assert.notEqual(s2.token, s1.token);
    assert.notEqual(s2.refreshToken, s1.refreshToken, 'rotated');
    const account = await third.auth.currentAccount();
    assert.ok(account.ok && account.value?.displayName === 'Stay');
    third.close();
  });

  test('without durable storage, or without "stay signed in", a restart needs a new sign-in', async () => {
    const { clock, backend } = world();
    const now = () => new Date(clock.now());
    const browser: DeviceStorage = { secure: createMemorySecureStorage(), keys: createMemoryDeviceKeyStore({ persistent: true }) }; // protection absent = memory
    const a = open(backend, browser, now);
    const up = await a.auth.signUp({ email: 'memory@example.test', password: PASSWORD, displayName: 'M', persist: true });
    assert.ok(up.ok && up.value.persistent === false, 'persist is not honoured on memory-only storage');
    assert.equal(stored(browser)!.refreshToken, undefined, 'the refresh token stays in memory');
    assert.equal(await browser.keys.load(DEVICE_KEY_ID), null, 'and the key too');
    // Renewal works within this app run.
    clock.advance(ACCESS + MINUTE);
    assert.ok((await a.auth.currentAccount()).ok);
    a.close();
    const restarted = open(backend, browser, now);
    const r = await restarted.auth.resumeSession!();
    assert.ok(r.ok && r.value === null);
    assert.equal(browser.secure.snapshot()[SESSION_KEY], undefined, 'the earlier run’s session was discarded');

    const device = phone();
    const b = open(backend, device, now);
    assert.ok((await b.auth.signIn({ email: 'memory@example.test', password: PASSWORD })).ok);
    b.close();
    const again = open(backend, device, now);
    const none = await again.auth.resumeSession!();
    assert.ok(none.ok && none.value === null, 'not persistent: nothing to resume');
    again.close();
  });

  test('the device key is generated per sign-in and its private half cannot be exported', async () => {
    const { clock, backend } = world();
    const device = phone();
    const c = open(backend, device, () => new Date(clock.now()));
    assert.ok((await c.auth.signUp({ email: 'key@example.test', password: PASSWORD, displayName: 'K', persist: true })).ok);
    const keys = (await device.keys.load(DEVICE_KEY_ID))!;
    assert.equal(keys.privateKey.extractable, false);
    await assert.rejects(crypto.subtle.exportKey('jwk', keys.privateKey));
    assert.ok((await c.auth.signIn({ email: 'key@example.test', password: PASSWORD, persist: true })).ok);
    const replaced = (await device.keys.load(DEVICE_KEY_ID))!;
    assert.notEqual(replaced, keys, 'a new sign-in gets a new key');
    c.close();
  });

  test('automatic renewal while signed in; the cache store never holds a token', async () => {
    const { clock, backend } = world();
    const device = phone();
    const store = createMemoryKeyValueStore();
    const c = createLocalConnection(backend, { secureStorage: device.secure, deviceKeys: device.keys, store, now: () => new Date(clock.now()) });
    assert.ok((await c.auth.signUp({ email: 'auto@example.test', password: PASSWORD, displayName: 'A', persist: true })).ok);
    assert.ok((await c.pairing.createHousehold({ name: 'Home', workCalendar: { name: 'A', color: '#4389EE' } })).ok);
    let last = stored(device)!.token;
    for (let i = 0; i < 4; i++) {
      clock.advance(ACCESS + MINUTE);
      const account = await c.auth.currentAccount();
      assert.ok(account.ok && account.value?.householdId, `request ${i} after expiry`);
      const now = stored(device)!.token;
      assert.notEqual(now, last, 'a new access token');
      last = now;
    }
    assert.ok(!JSON.stringify(store.snapshot()).includes('slt_') && !JSON.stringify(store.snapshot()).includes('slr_'));
    c.close();
  });

  test('two tabs renewing at once: both end up signed in, the family survives', async () => {
    const { clock, backend } = world();
    const device = phone();
    const now = () => new Date(clock.now());
    const tab1 = open(backend, device, now);
    assert.ok((await tab1.auth.signUp({ email: 'tabs@example.test', password: PASSWORD, displayName: 'T', persist: true })).ok);
    const tab2 = open(backend, device, now);
    clock.advance(ACCESS + MINUTE);
    const [a, b] = await Promise.all([tab1.auth.currentAccount(), tab2.auth.currentAccount()]);
    assert.ok(a.ok && a.value && b.ok && b.value, `${JSON.stringify(a)} ${JSON.stringify(b)}`);
    clock.advance(ACCESS + MINUTE);
    const later = await tab2.auth.currentAccount();
    assert.ok(later.ok && later.value, 'the family was not revoked by the race');
    tab1.close();
    tab2.close();
  });

  test('clock skew: a device clock hours off still renews (offset from the grant, corrected once if stale)', async () => {
    const { clock, backend } = world();
    const device = phone();
    const skewed = () => new Date(Date.parse(clock.now()) + 3 * 60 * MINUTE);
    const c = open(backend, device, skewed);
    assert.ok((await c.auth.signUp({ email: 'skew@example.test', password: PASSWORD, displayName: 'S', persist: true })).ok);
    assert.equal(stored(device)!.clockOffsetMs, -3 * 60 * MINUTE);
    clock.advance(ACCESS + MINUTE);
    assert.ok((await c.auth.currentAccount()).ok, 'renewed with the offset');
    // Forget the offset: the first proof is stale, the server's time corrects it.
    const s = stored(device)!;
    await device.secure.set(PERSIST_KEY, JSON.stringify({ ...s, clockOffsetMs: 0 }));
    clock.advance(ACCESS + MINUTE);
    const r = await c.auth.currentAccount();
    assert.ok(r.ok && r.value, JSON.stringify(r));
    c.close();
  });

  test('offline at start-up: resumeSession reports offline and keeps the saved sign-in', async () => {
    const { clock, backend } = world();
    const device = phone();
    const now = () => new Date(clock.now());
    const c = open(backend, device, now);
    assert.ok((await c.auth.signUp({ email: 'offline@example.test', password: PASSWORD, displayName: 'O', persist: true })).ok);
    c.close();
    clock.advance(ACCESS + MINUTE);
    const again = open(backend, device, now);
    again.transport.setOnline(false);
    const r = await again.auth.resumeSession!();
    assert.ok(!r.ok && r.error.code === 'offline');
    assert.ok(stored(device)?.refreshToken, 'kept');
    again.transport.setOnline(true);
    const back = await again.auth.resumeSession!();
    assert.ok(back.ok && back.value);
    again.close();
  });

  test('past the idle limit: resumeSession is null and the credentials are gone', async () => {
    const { clock, backend } = world();
    const device = phone();
    const now = () => new Date(clock.now());
    const c = open(backend, device, now);
    assert.ok((await c.auth.signUp({ email: 'idle@example.test', password: PASSWORD, displayName: 'I', persist: true })).ok);
    c.close();
    clock.advance(DEFAULT_SESSION_POLICY.persistentIdleDays * DAY + MINUTE);
    const again = open(backend, device, now);
    const r = await again.auth.resumeSession!();
    assert.ok(r.ok && r.value === null);
    assert.deepEqual([device.secure.snapshot()[SESSION_KEY], device.secure.snapshot()[PERSIST_KEY]], [undefined, undefined]);
    assert.equal(await device.keys.load(DEVICE_KEY_ID), null);
    again.close();
  });

  test('sign-out ends the family on the server and wipes token, refresh token and key', async () => {
    const { clock, backend } = world();
    const device = phone();
    const c = open(backend, device, () => new Date(clock.now()));
    assert.ok((await c.auth.signUp({ email: 'out@example.test', password: PASSWORD, displayName: 'O', persist: true })).ok);
    const refreshToken = stored(device)!.refreshToken!;
    assert.ok((await c.auth.signOut()).ok);
    assert.deepEqual(device.secure.snapshot(), {});
    assert.equal(await device.keys.load(DEVICE_KEY_ID), null);
    const r = await backend.refreshSession({ refreshToken, proof: 'x.y.z' });
    assert.ok(!r.ok && r.error.reason === 'session_expired', 'the family is ended');
    c.close();
  });

  test('removed from the household while the access token had expired: the renewal reports membership_revoked and the cache is wiped', async () => {
    const { clock, backend } = world();
    const now = () => new Date(clock.now());
    const jd = phone();
    const sd = phone();
    const jamie = open(backend, jd, now);
    const samStore = createMemoryKeyValueStore();
    const sam = createLocalConnection(backend, { secureStorage: sd.secure, deviceKeys: sd.keys, store: samStore, now });
    assert.ok((await jamie.auth.signUp({ email: 'j@example.test', password: PASSWORD, displayName: 'J', persist: true })).ok);
    assert.ok((await jamie.pairing.createHousehold({ name: 'Home', workCalendar: { name: 'J', color: '#4389EE' } })).ok);
    const invite = await jamie.pairing.createInvite();
    assert.ok(invite.ok);
    assert.ok((await sam.auth.signUp({ email: 's@example.test', password: PASSWORD, displayName: 'S', persist: true })).ok);
    assert.ok((await sam.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'S', color: '#A16CE5' } })).ok);
    assert.ok((await sam.repository.sync()).ok);
    assert.ok(Object.keys(samStore.snapshot()).some((k) => k.includes('calendars')));
    clock.advance(ACCESS + MINUTE);
    assert.ok((await jamie.pairing.removePartner()).ok);
    await sam.repository.sync();
    assert.equal(sam.repository.getSyncState().authProblem, 'membership_revoked');
    assert.equal(Object.keys(samStore.snapshot()).filter((k) => k.startsWith('synclife.sync.v1:')).length, 0, 'cache wiped');
    jamie.close();
    sam.close();
  });
});
