// ADR-020 persistent sign-in, server side over real HTTP + node:sqlite: short access
// tokens; single-use refresh tokens bound to a device key (signed proof per refresh);
// replay, stolen-token, rotation-race, clock-skew, expiry and revocation behaviour.
// Keys are generated per test with WebCrypto (non-extractable private keys).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SESSION_POLICY, REFRESH_PATH, createRefreshProof, parsePublicJwk } from '@synclife/sync';
import type { PublicJwk } from '@synclife/sync';
import { DAY, MINUTE, api, errOf, okValue, signUp, startTestServer, uuid } from './server-helpers';
import type { TestServer } from './server-helpers';

const PASSWORD = 'correct horse battery staple';
const HOUR = 60 * MINUTE;

interface Device {
  keys: CryptoKeyPair;
  jwk: PublicJwk;
}
interface Grant {
  token: string;
  session: { userId: string; expiresAt: string; persistent?: boolean; renewableUntil?: string };
  refresh?: { token: string; renewableUntil: string; persistent: boolean };
  serverTime?: string;
}

async function newDevice(): Promise<Device> {
  const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  return { keys, jwk: parsePublicJwk(await crypto.subtle.exportKey('jwk', keys.publicKey))! };
}

async function rth(token: string): Promise<string> {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('base64url');
}

describe('persistent sign-in (ADR-020) over HTTP', () => {
  let t: TestServer;
  before(async () => {
    t = await startTestServer({ seed: false });
  });
  after(async () => {
    await t.stop();
  });

  const nowSeconds = () => Math.floor(Date.parse(t.clock.now()) / 1000);
  const proof = async (d: Device, refreshToken: string, over: Partial<{ iat: number; htu: string; htm: string; rth: string; jti: string }> = {}) =>
    createRefreshProof(d.keys.privateKey, d.jwk, {
      jti: over.jti ?? uuid().replace(/-/g, '') + uuid().replace(/-/g, ''),
      iat: over.iat ?? nowSeconds(),
      htm: (over.htm ?? 'POST') as 'POST',
      htu: over.htu ?? `${t.url}${REFRESH_PATH}`,
      rth: over.rth ?? (await rth(refreshToken)),
    });
  const refresh = async (refreshToken: string, p: string) => api(t.url, 'POST', REFRESH_PATH, { body: { refreshToken, proof: p } });
  let n = 0;
  async function signedIn(persist = true, device?: Device): Promise<{ d: Device; grant: Grant; email: string }> {
    const d = device ?? (await newDevice());
    const email = `sessions${++n}@example.test`;
    const g = okValue<Grant>(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email, password: PASSWORD, displayName: `S${n}`, persist, deviceKey: d.jwk } }));
    return { d, grant: g, email };
  }

  test('sign-in with a device key: short access token, single-use refresh token, conservative lifetimes', async () => {
    const { grant } = await signedIn(true);
    const now = Date.parse(t.clock.now());
    assert.equal(Date.parse(grant.session.expiresAt) - now, DEFAULT_SESSION_POLICY.accessTtlMinutes * MINUTE);
    assert.equal(grant.session.persistent, true);
    assert.equal(Date.parse(grant.session.renewableUntil!) - now, DEFAULT_SESSION_POLICY.persistentIdleDays * DAY);
    assert.match(grant.refresh!.token, /^slr_[A-Za-z0-9_-]{43}$/);
    assert.equal(grant.serverTime, t.clock.now());
    const brief = await signedIn(false);
    assert.equal(brief.grant.session.persistent, false);
    assert.equal(Date.parse(brief.grant.session.renewableUntil!) - now, DEFAULT_SESSION_POLICY.sessionIdleHours * HOUR);
    // Without a device key: an access token only (nothing to renew, never persistent).
    const bare = okValue<Grant>(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'bare@example.test', password: PASSWORD, displayName: 'Bare', persist: true } }));
    assert.deepEqual([bare.refresh, bare.session.persistent], [undefined, false]);
    // Strict input: a private key or a malformed key is refused.
    const d = await newDevice();
    errOf(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'bare@example.test', password: PASSWORD, deviceKey: { ...d.jwk, d: 'x'.repeat(43) } } }), 400, 'invalid');
    errOf(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'bare@example.test', password: PASSWORD, deviceKey: { kty: 'RSA', n: 'x', e: 'AQAB' } } }), 400, 'invalid');
    errOf(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'bare@example.test', password: PASSWORD, persist: 'yes' } }), 400, 'invalid');
  });

  test('refresh rotates: new access and refresh tokens; the old refresh token is spent', async () => {
    const { d, grant } = await signedIn();
    const r1 = okValue<Grant>(await refresh(grant.refresh!.token, await proof(d, grant.refresh!.token)));
    assert.notEqual(r1.refresh!.token, grant.refresh!.token);
    assert.notEqual(r1.token, grant.token);
    okValue(await api(t.url, 'GET', '/v1/account', { token: r1.token }));
    const r2 = okValue<Grant>(await refresh(r1.refresh!.token, await proof(d, r1.refresh!.token)));
    okValue(await api(t.url, 'GET', '/v1/account', { token: r2.token }));
    // Stored as hashes only.
    t.server.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const file = readFileSync(t.dbPath).toString('latin1');
    for (const secret of [grant.refresh!.token, r1.refresh!.token, r2.refresh!.token, r2.token]) assert.ok(!file.includes(secret), 'no token in the database file');
  });

  test('replay: the same signed request twice is refused (proof IDs are single-use)', async () => {
    const { d, grant } = await signedIn();
    const p = await proof(d, grant.refresh!.token);
    okValue(await refresh(grant.refresh!.token, p));
    assert.equal(errOf(await refresh(grant.refresh!.token, p), 401, 'unauthorized').reason, 'proof_replayed');
  });

  test('reuse of a spent refresh token (outside the race window) ends the whole family', async () => {
    const { d, grant } = await signedIn();
    const next = okValue<Grant>(await refresh(grant.refresh!.token, await proof(d, grant.refresh!.token)));
    t.clock.advance((DEFAULT_SESSION_POLICY.refreshGraceSeconds + 1) * 1000);
    assert.equal(errOf(await refresh(grant.refresh!.token, await proof(d, grant.refresh!.token)), 401).reason, 'session_expired');
    assert.equal(errOf(await refresh(next.refresh!.token, await proof(d, next.refresh!.token)), 401).reason, 'session_expired', 'the newest token died with it');
    assert.equal(errOf(await api(t.url, 'GET', '/v1/account', { token: next.token }), 401).reason, 'invalid_token', 'and the access tokens');
  });

  test('a stolen refresh token is useless without the device key, and presenting it ends the family', async () => {
    const { d, grant } = await signedIn();
    const thief = await newDevice();
    assert.equal(errOf(await refresh(grant.refresh!.token, await proof(thief, grant.refresh!.token)), 401).reason, 'device_key_mismatch');
    assert.equal(errOf(await refresh(grant.refresh!.token, await proof(d, grant.refresh!.token)), 401).reason, 'session_expired', 'the owner must sign in again');
    errOf(await api(t.url, 'GET', '/v1/account', { token: grant.token }), 401);
    // No proof, a garbage proof, or a proof made for another token or endpoint: the same.
    for (const bad of [
      async (g: Grant) => refresh(g.refresh!.token, ''),
      async (g: Grant, dev: Device) => refresh(g.refresh!.token, (await proof(dev, g.refresh!.token)).replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))),
      async (g: Grant, dev: Device) => refresh(g.refresh!.token, await proof(dev, g.refresh!.token, { rth: await rth('slr_another_token') })),
      async (g: Grant, dev: Device) => refresh(g.refresh!.token, await proof(dev, g.refresh!.token, { htu: `${t.url}/v1/auth/sign-in` })),
      async (g: Grant, dev: Device) => refresh(g.refresh!.token, await proof(dev, g.refresh!.token, { htm: 'GET' })),
    ]) {
      const fresh = await signedIn();
      assert.equal(errOf(await bad(fresh.grant, fresh.d), 401).reason, 'device_key_mismatch');
      assert.equal(errOf(await refresh(fresh.grant.refresh!.token, await proof(fresh.d, fresh.grant.refresh!.token)), 401).reason, 'session_expired');
    }
  });

  test('rotation race (two tabs with the same token and key): one renews, the other is told to re-read; the family lives', async () => {
    const { d, grant } = await signedIn();
    const [a, b] = await Promise.all([refresh(grant.refresh!.token, await proof(d, grant.refresh!.token)), refresh(grant.refresh!.token, await proof(d, grant.refresh!.token))]);
    const winner = [a, b].find((r) => r.status === 200)!;
    const loser = [a, b].find((r) => r.status !== 200)!;
    assert.ok(winner && loser, `one wins: ${a.status} ${b.status}`);
    assert.equal(errOf(loser, 409, 'conflict').reason, 'refresh_rotated');
    const won = okValue<Grant>(winner);
    okValue(await refresh(won.refresh!.token, await proof(d, won.refresh!.token)), 'the family is still alive');
  });

  test('clock skew: a proof outside the window is refused with the server time, without ending the family', async () => {
    const { d, grant } = await signedIn();
    const early = errOf(await refresh(grant.refresh!.token, await proof(d, grant.refresh!.token, { iat: nowSeconds() - 2 * 3600 })), 401);
    assert.equal(early.reason, 'proof_stale');
    assert.deepEqual(early.current, { serverTime: t.clock.now() });
    assert.equal(errOf(await refresh(grant.refresh!.token, await proof(d, grant.refresh!.token, { iat: nowSeconds() + 3600 })), 401).reason, 'proof_stale');
    okValue(await refresh(grant.refresh!.token, await proof(d, grant.refresh!.token, { iat: nowSeconds() - 60 })), 'within the window it works');
  });

  test('expiry: idle and absolute limits for persistent and short sessions; access tokens expire on their own', async () => {
    const { d, grant } = await signedIn(true);
    t.clock.advance(DEFAULT_SESSION_POLICY.accessTtlMinutes * MINUTE + 1000);
    assert.equal(errOf(await api(t.url, 'GET', '/v1/account', { token: grant.token }), 401).reason, 'invalid_token');
    // Used every 10 days, it is renewable until the absolute limit (30 days), never beyond.
    let g = grant;
    for (let day = 10; day < DEFAULT_SESSION_POLICY.persistentAbsoluteDays; day += 10) {
      t.clock.advance(10 * DAY);
      g = okValue<Grant>(await refresh(g.refresh!.token, await proof(d, g.refresh!.token)), `renewed on day ${day}`);
      assert.ok(Date.parse(g.session.renewableUntil!) <= Date.parse(grant.session.expiresAt) - DEFAULT_SESSION_POLICY.accessTtlMinutes * MINUTE + DEFAULT_SESSION_POLICY.persistentAbsoluteDays * DAY + 1);
    }
    t.clock.advance(10 * DAY);
    assert.equal(errOf(await refresh(g.refresh!.token, await proof(d, g.refresh!.token)), 401).reason, 'session_expired', 'past the absolute limit');
    // Unused for longer than the idle limit.
    const idle = await signedIn(true);
    t.clock.advance(DEFAULT_SESSION_POLICY.persistentIdleDays * DAY + 1000);
    assert.equal(errOf(await refresh(idle.grant.refresh!.token, await proof(idle.d, idle.grant.refresh!.token)), 401).reason, 'session_expired');
    // A short (not persistent) session.
    const brief = await signedIn(false);
    t.clock.advance(DEFAULT_SESSION_POLICY.sessionIdleHours * HOUR + 1000);
    assert.equal(errOf(await refresh(brief.grant.refresh!.token, await proof(brief.d, brief.grant.refresh!.token)), 401).reason, 'session_expired');
  });

  test('sign-out ends the family, also when only the refresh token is left', async () => {
    const a = await signedIn();
    okValue(await api(t.url, 'POST', '/v1/auth/sign-out', { token: a.grant.token, body: {} }));
    assert.equal(errOf(await refresh(a.grant.refresh!.token, await proof(a.d, a.grant.refresh!.token)), 401).reason, 'session_expired');
    const b = await signedIn();
    t.clock.advance(DEFAULT_SESSION_POLICY.accessTtlMinutes * MINUTE + 1000);
    okValue(await api(t.url, 'POST', '/v1/auth/sign-out', { token: b.grant.token, body: { refreshToken: b.grant.refresh!.token } }), 'expired access token, refresh token identifies the family');
    assert.equal(errOf(await refresh(b.grant.refresh!.token, await proof(b.d, b.grant.refresh!.token)), 401).reason, 'session_expired');
    // The other device's family is untouched.
    const other = await signedIn(true);
    const second = await newDevice();
    const g2 = okValue<Grant>(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: other.email, password: PASSWORD, persist: true, deviceKey: second.jwk } }));
    okValue(await api(t.url, 'POST', '/v1/auth/sign-out', { token: other.grant.token, body: {} }));
    okValue(await refresh(g2.refresh!.token, await proof(second, g2.refresh!.token)), 'another device stays signed in');
  });

  test('leaving and removing a partner end the families with membership_revoked', async () => {
    const jamie = await signedIn();
    const sam = await signedIn();
    okValue(await api(t.url, 'POST', '/v1/household', { token: jamie.grant.token, body: { name: 'Home', workCalendar: { name: 'J', color: '#4389EE' } } }));
    const invite = okValue<{ code: string }>(await api(t.url, 'POST', '/v1/invites', { token: jamie.grant.token, body: {} }));
    okValue(await api(t.url, 'POST', '/v1/invites/accept', { token: sam.grant.token, body: { code: invite.code, workCalendar: { name: 'S', color: '#A16CE5' } } }));
    okValue(await api(t.url, 'POST', '/v1/household/remove-partner', { token: jamie.grant.token, body: {} }));
    assert.equal(errOf(await api(t.url, 'GET', '/v1/calendars', { token: sam.grant.token }), 403).reason, 'membership_revoked', 'the access token reports it');
    assert.equal(errOf(await refresh(sam.grant.refresh!.token, await proof(sam.d, sam.grant.refresh!.token)), 403).reason, 'membership_revoked', 'and so does a refresh');
    okValue(await refresh(jamie.grant.refresh!.token, await proof(jamie.d, jamie.grant.refresh!.token)), 'the remaining partner is unaffected');
    const leaver = await signedIn();
    okValue(await api(t.url, 'POST', '/v1/household', { token: leaver.grant.token, body: { name: 'Solo', workCalendar: { name: 'L', color: '#4389EE' } } }));
    okValue(await api(t.url, 'POST', '/v1/household/leave', { token: leaver.grant.token, body: {} }));
    assert.equal(errOf(await refresh(leaver.grant.refresh!.token, await proof(leaver.d, leaver.grant.refresh!.token)), 403).reason, 'membership_revoked');
  });

  test('refresh is rate limited per client address and the old sign-up helper still works', async () => {
    const limited = await startTestServer({ seed: false, rateLimits: { refreshPerIp: { max: 2, windowMs: 15 * MINUTE } } });
    try {
      const body = { refreshToken: `slr_${'a'.repeat(43)}`, proof: 'x.y.z' };
      errOf(await api(limited.url, 'POST', REFRESH_PATH, { body }), 401);
      errOf(await api(limited.url, 'POST', REFRESH_PATH, { body }), 401);
      assert.equal(errOf(await api(limited.url, 'POST', REFRESH_PATH, { body }), 429).reason, 'rate_limited');
      await signUp(limited.url, 'helper@example.test', 'Helper');
    } finally {
      await limited.stop();
    }
  });

  test('the session policy is server-configurable and refused when out of bounds', async () => {
    await assert.rejects(startTestServer({ seed: false, sessions: { persistentAbsoluteDays: 400 } }), /Session policy/);
    await assert.rejects(startTestServer({ seed: false, sessions: { persistentIdleDays: 40, persistentAbsoluteDays: 30 } }), /may not exceed/);
    const custom = await startTestServer({ seed: false, sessions: { accessTtlMinutes: 5, persistentIdleDays: 7, persistentAbsoluteDays: 90 } });
    try {
      const d = await newDevice();
      const g = okValue<Grant>(await api(custom.url, 'POST', '/v1/auth/sign-up', { body: { email: 'custom@example.test', password: PASSWORD, displayName: 'C', persist: true, deviceKey: d.jwk } }));
      const now = Date.parse(custom.clock.now());
      assert.deepEqual([Date.parse(g.session.expiresAt) - now, Date.parse(g.session.renewableUntil!) - now], [5 * MINUTE, 7 * DAY]);
    } finally {
      await custom.stop();
    }
  });
});
