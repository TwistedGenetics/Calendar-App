// Accounts and sessions over real HTTP: sign-up, sign-in, sign-out, wrong
// passwords, rate limiting, token expiry and revocation, what is stored.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { PASSWORD_MIN_LENGTH } from '@synclife/contracts';
import { DAY, MINUTE, api, errOf, okValue, signUp, startTestServer } from './server-helpers';
import type { TestServer } from './server-helpers';

const PASSWORD = 'correct horse battery staple';

describe('accounts and sessions over HTTP', () => {
  let t: TestServer;
  before(async () => {
    t = await startTestServer({ seed: false, sessionTtlMinutes: 7 * 24 * 60 });
  });
  after(async () => {
    await t.stop();
  });

  test('sign-up issues a working opaque token; input is validated strictly', async () => {
    const { token, userId } = await signUp(t.url, 'Jamie@Example.TEST ', 'Jamie Lee');
    assert.match(token, /^slt_[A-Za-z0-9_-]{43}$/);
    const account = okValue<{ userId: string; displayName: string; initials: string; householdId: null; partnerName: null }>(await api(t.url, 'GET', '/v1/account', { token }));
    assert.deepEqual([account.userId, account.displayName, account.initials, account.householdId, account.partnerName], [userId, 'Jamie Lee', 'JL', null, null]);

    const short = errOf(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'a@example.test', password: 'x'.repeat(PASSWORD_MIN_LENGTH - 1), displayName: 'A' } }), 400, 'invalid');
    assert.ok(short.issues?.some((i) => i.path === 'password'));
    errOf(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'not-an-email', password: PASSWORD, displayName: 'A' } }), 400, 'invalid');
    errOf(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'b@example.test', password: PASSWORD, displayName: 'B', role: 'admin' } }), 400, 'invalid');
    errOf(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'b@example.test', password: 'p'.repeat(300), displayName: 'B' } }), 400, 'invalid');
    // Same address in another case: refused with a generic message.
    const dup = errOf(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'jamie@example.test', password: PASSWORD, displayName: 'Other' } }), 400, 'invalid');
    assert.equal(dup.reason, 'signup_refused');
    assert.ok(!/exist|taken|registered/i.test(dup.message), 'message does not confirm the address exists');
  });

  test('sign-in: wrong password and unknown e-mail get the same generic 401; e-mail is case-insensitive', async () => {
    await signUp(t.url, 'sam@example.test', 'Sam');
    const wrong = await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'sam@example.test', password: 'wrong password!!' } });
    const unknown = await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'nobody@example.test', password: PASSWORD } });
    const e1 = errOf(wrong, 401, 'unauthorized');
    const e2 = errOf(unknown, 401, 'unauthorized');
    assert.deepEqual(e1, e2, 'indistinguishable responses');
    assert.equal(e1.reason, 'invalid_credentials');
    const ok = okValue<{ token: string }>(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'SAM@example.test', password: PASSWORD } }));
    okValue(await api(t.url, 'GET', '/v1/account', { token: ok.token }));
    errOf(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'sam@example.test', password: PASSWORD, userId: 'x' } }), 400, 'invalid');
  });

  test('sign-out revokes only that session; malformed and missing tokens are 401', async () => {
    const a = okValue<{ token: string }>(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'sam@example.test', password: PASSWORD } }));
    const b = okValue<{ token: string }>(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'sam@example.test', password: PASSWORD } }));
    okValue(await api(t.url, 'POST', '/v1/auth/sign-out', { token: a.token, body: {} }));
    assert.equal(errOf(await api(t.url, 'GET', '/v1/account', { token: a.token }), 401).reason, 'invalid_token');
    errOf(await api(t.url, 'POST', '/v1/auth/sign-out', { token: a.token, body: {} }), 401);
    okValue(await api(t.url, 'GET', '/v1/account', { token: b.token }));
    errOf(await api(t.url, 'GET', '/v1/account'), 401);
    errOf(await api(t.url, 'GET', '/v1/account', { headers: { authorization: 'Basic c2FtOnBhc3M=' } }), 401);
    errOf(await api(t.url, 'GET', '/v1/account', { headers: { authorization: `Bearer ${b.token}x'--` } }), 401);
    errOf(await api(t.url, 'GET', '/v1/account', { token: 'slt_forged_token_of_the_right_shape_aaaaaaaaaaaaaa' }), 401);
  });

  test('tokens expire after the session lifetime', async () => {
    const { token } = await signUp(t.url, 'expiry@example.test', 'Expiry');
    t.clock.advance(7 * DAY - MINUTE);
    okValue(await api(t.url, 'GET', '/v1/account', { token }));
    t.clock.advance(2 * MINUTE);
    assert.equal(errOf(await api(t.url, 'GET', '/v1/account', { token }), 401).reason, 'invalid_token');
    const again = okValue<{ token: string; session: { expiresAt: string } }>(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'expiry@example.test', password: PASSWORD } }));
    assert.equal(Date.parse(again.session.expiresAt) - Date.parse(t.clock.now()), 7 * DAY);
  });

  test('only hashes are stored: scrypt password hashes with per-user salt, SHA-256 token hashes', async () => {
    const { token } = await signUp(t.url, 'stored@example.test', 'Stored', 'another long passphrase');
    const db = new DatabaseSync(t.dbPath, { readOnly: true });
    try {
      const users = db.prepare("SELECT password_hash FROM users WHERE email IN ('stored@example.test', 'sam@example.test')").all() as { password_hash: string }[];
      assert.equal(users.length, 2);
      for (const u of users) assert.match(u.password_hash, /^scrypt\$1024\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
      assert.notEqual(users[0]!.password_hash.split('$')[4], users[1]!.password_hash.split('$')[4], 'different salts');
      const sessions = db.prepare('SELECT token_hash FROM sessions').all() as { token_hash: string }[];
      assert.ok(sessions.length > 0 && sessions.every((s) => /^[0-9a-f]{64}$/.test(s.token_hash)));
    } finally {
      db.close();
    }
    t.server.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const file = readFileSync(t.dbPath).toString('latin1');
    assert.ok(!file.includes(token), 'the token never reaches the database file');
    assert.ok(!file.includes('another long passphrase'), 'nor the password');
  });

  test('logs carry route templates and statuses only (no tokens, passwords, e-mails or bodies)', () => {
    const text = JSON.stringify(t.logs);
    assert.ok(t.logs.length > 10);
    for (const secret of ['slt_', PASSWORD, 'example.test', 'Jamie Lee', 'Bearer']) assert.ok(!text.includes(secret), `log leaks ${secret}`);
    assert.ok(t.logs.some((l) => l.route === '/v1/auth/sign-in' && l.status === 401));
  });
});

describe('rate limiting on sign-in and sign-up', () => {
  let t: TestServer;
  before(async () => {
    t = await startTestServer({
      seed: false,
      trustedProxies: ['127.0.0.1'], // the test client connects from loopback, acting as the proxy
      rateLimits: {
        signInPerIp: { max: 8, windowMs: 15 * MINUTE },
        signInFailuresPerAccount: { max: 3, windowMs: 15 * MINUTE },
        signUpPerIp: { max: 2, windowMs: 60 * MINUTE },
      },
    });
  });
  after(async () => {
    await t.stop();
  });

  const signIn = (email: string, password: string, ip: string) => api(t.url, 'POST', '/v1/auth/sign-in', { body: { email, password }, headers: { 'x-forwarded-for': ip } });

  test('per-account failures lock that account (even with the right password) until the window passes', async () => {
    await signUp(t.url, 'locked@example.test', 'Locked', PASSWORD, '198.51.100.1');
    for (let i = 0; i < 3; i++) errOf(await signIn('locked@example.test', 'wrong password ' + i, `203.0.113.${i + 1}`), 401);
    const blocked = await signIn('locked@example.test', PASSWORD, '203.0.113.50');
    const e = errOf(blocked, 429);
    assert.equal(e.reason, 'rate_limited');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    t.clock.advance(15 * MINUTE + 1000);
    okValue(await signIn('locked@example.test', PASSWORD, '203.0.113.50'));
  });

  test('per-IP sign-in ceiling applies across accounts; other addresses are unaffected', async () => {
    for (let i = 0; i < 8; i++) errOf(await signIn(`user${i}@example.test`, 'wrong password', '192.0.2.77'), 401);
    errOf(await signIn('user9@example.test', 'wrong password', '192.0.2.77'), 429);
    errOf(await signIn('user9@example.test', 'wrong password', '192.0.2.78'), 401);
  });

  test('per-IP sign-up limit', async () => {
    await signUp(t.url, 'one@example.test', 'One', PASSWORD, '192.0.2.10');
    await signUp(t.url, 'two@example.test', 'Two', PASSWORD, '192.0.2.10');
    const r = await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'three@example.test', password: PASSWORD, displayName: 'Three' }, headers: { 'x-forwarded-for': '192.0.2.10' } });
    assert.equal(errOf(r, 429).reason, 'rate_limited');
    await signUp(t.url, 'four@example.test', 'Four', PASSWORD, '192.0.2.11');
  });
});
