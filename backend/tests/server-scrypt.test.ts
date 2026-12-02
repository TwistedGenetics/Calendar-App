// SL-SEC-003 (ISS-040): password hashing is bounded. Concurrent scrypt work and its
// queue are capped (overflow is a typed 503 server_busy, never unbounded memory);
// over-long passwords are never hashed; stored records are validated, and a corrupt
// or out-of-range one fails sign-in safely (401, no crash, nothing secret logged).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PASSWORD_MIN_LENGTH } from '@synclife/contracts';
import { createMemoryStore, createSyncCore } from '@synclife/sync';
import type { PasswordHasher } from '@synclife/sync';
import { MAX_PASSWORD_BYTES, checkScryptParams, createScryptHasher, parseScryptRecord } from '../server/scrypt';
import { ServerBusyError, createWorkLimiter, isServerBusy } from '../server/work-limiter';
import { TEST_SCRYPT, api, errOf, okValue, signUp, startTestServer } from './server-helpers';

const PASSWORD = 'correct horse battery staple';
const SALT = Buffer.alloc(16, 7).toString('base64url');
const KEY = Buffer.alloc(32, 9).toString('base64url');

describe('stored scrypt records are validated', () => {
  test('parameters: N a power of two within bounds; r, p, memory and work bounded', () => {
    assert.equal(checkScryptParams({ N: 2 ** 17, r: 8, p: 1 }), null, 'the default');
    assert.equal(checkScryptParams({ N: 2 ** 10, r: 8, p: 1 }), null);
    for (const bad of [
      { N: 1000, r: 8, p: 1 },
      { N: 2 ** 9, r: 8, p: 1 },
      { N: 2 ** 21, r: 1, p: 1 },
      { N: 2 ** 20, r: 8, p: 1 }, // 1 GiB
      { N: 2 ** 14, r: 0, p: 1 },
      { N: 2 ** 14, r: 33, p: 1 },
      { N: 2 ** 14, r: 8, p: 17 },
      { N: 2 ** 17, r: 8, p: 8 }, // too much work
      { N: 2 ** 14, r: 8.5, p: 1 },
      { N: Number.NaN, r: 8, p: 1 },
    ]) {
      assert.notEqual(checkScryptParams(bad), null, JSON.stringify(bad));
    }
    assert.throws(() => createScryptHasher({ N: 1000, r: 8, p: 1 }), /power of two/);
  });

  test('records: strict shape, canonical base64url, exact key length, sane salt; never throws', () => {
    assert.equal(parseScryptRecord(`scrypt$1024$8$1$${SALT}$${KEY}`).ok, true);
    const reasons: [unknown, string][] = [
      [null, 'malformed'],
      [42, 'malformed'],
      ['', 'malformed'],
      ['x'.repeat(10_000), 'malformed'],
      [`pbkdf2$1024$8$1$${SALT}$${KEY}`, 'malformed'],
      [`scrypt$1024$8$1$${SALT}`, 'malformed'],
      [`scrypt$01024$8$1$${SALT}$${KEY}`, 'malformed'],
      [`scrypt$-1024$8$1$${SALT}$${KEY}`, 'malformed'],
      [`scrypt$1e3$8$1$${SALT}$${KEY}`, 'malformed'],
      [`scrypt$1000$8$1$${SALT}$${KEY}`, 'unsupported_parameters'],
      [`scrypt$1073741824$8$1$${SALT}$${KEY}`, 'unsupported_parameters'],
      [`scrypt$1048576$32$1$${SALT}$${KEY}`, 'unsupported_parameters'],
      [`scrypt$1024$8$1$${Buffer.alloc(4).toString('base64url')}$${KEY}`, 'bad_salt'],
      [`scrypt$1024$8$1$not+base64/$${KEY}`, 'bad_salt'],
      [`scrypt$1024$8$1$${SALT}$${Buffer.alloc(31).toString('base64url')}`, 'bad_key'],
      [`scrypt$1024$8$1$${SALT}$${KEY.slice(0, -1)}B`, 'bad_key'], // non-canonical trailing bits
    ];
    for (const [record, reason] of reasons) {
      const r = parseScryptRecord(record);
      assert.equal(r.ok, false, String(record).slice(0, 60));
      assert.equal(!r.ok && r.reason, reason, String(record).slice(0, 60));
    }
  });

  test('verify(): a corrupt record is false without hashing and reports a reason code only', async () => {
    const seen: string[] = [];
    const hasher = createScryptHasher(TEST_SCRYPT, { onInvalidRecord: (r) => seen.push(r) });
    const stored = await hasher.hash(PASSWORD);
    assert.equal(await hasher.verify(PASSWORD, stored), true);
    assert.equal(await hasher.verify('wrong password!!', stored), false);
    const before = hasher.stats().derivations;
    for (const bad of [`scrypt$1000$8$1$${SALT}$${KEY}`, `scrypt$1048576$32$16$${SALT}$${KEY}`, 'garbage', stored.slice(0, -2)]) assert.equal(await hasher.verify(PASSWORD, bad), false);
    assert.equal(hasher.stats().derivations, before, 'no scrypt work for unusable records');
    assert.deepEqual(seen, ['unsupported_parameters', 'unsupported_parameters', 'malformed', 'bad_key']);
    assert.equal(hasher.needsRehash!('garbage'), true);
  });

  test('over-long passwords are never hashed', async () => {
    const hasher = createScryptHasher(TEST_SCRYPT);
    const stored = await hasher.hash(PASSWORD);
    const n = hasher.stats().derivations;
    assert.equal(await hasher.verify('x'.repeat(MAX_PASSWORD_BYTES + 1), stored), false);
    assert.equal(await hasher.verify('😀'.repeat(257), stored), false, '1028 UTF-8 bytes');
    await assert.rejects(hasher.hash('x'.repeat(MAX_PASSWORD_BYTES + 1)), /too long/);
    assert.equal(hasher.stats().derivations, n);
    assert.equal(await hasher.verify('😀'.repeat(256), stored), false, 'exactly 1024 bytes is hashed (and wrong)');
    assert.equal(hasher.stats().derivations, n + 1);
  });
});

describe('bounded concurrency', () => {
  test('work limiter: at most N run, at most Q wait, the rest are refused at once', async () => {
    const limiter = createWorkLimiter({ maxConcurrent: 2, maxQueue: 3 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const jobs = Array.from({ length: 20 }, () => limiter.run(() => gate));
    const settled = Promise.allSettled(jobs);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([limiter.stats().active, limiter.stats().queued, limiter.stats().rejected], [2, 3, 15]);
    release();
    const results = await settled;
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5);
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => isServerBusy((r as PromiseRejectedResult).reason)));
    const s = limiter.stats();
    assert.deepEqual([s.active, s.queued, s.peakActive, s.peakQueued, s.completed], [0, 0, 2, 3, 5]);
  });

  test('scrypt hasher: simultaneous verifications never exceed the limits', async () => {
    const hasher = createScryptHasher({ N: 2 ** 12, r: 8, p: 1 }, { maxConcurrent: 2, maxQueue: 4 });
    const stored = await hasher.hash(PASSWORD);
    const results = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => hasher.verify(i % 2 ? PASSWORD : 'wrong password!!', stored)));
    const busy = results.filter((r) => r.status === 'rejected');
    assert.ok(busy.every((r) => (r as PromiseRejectedResult).reason instanceof ServerBusyError));
    assert.equal(results.length - busy.length, 6, '2 running + 4 queued; 34 refused at once');
    const s = hasher.stats();
    assert.ok(s.peakActive <= 2 && s.peakQueued <= 4, JSON.stringify(s));
    assert.equal(s.active + s.queued, 0);
  });

  test('core: a busy hasher is not cached as the unknown-account dummy hash, and a busy rehash does not fail a good sign-in', async () => {
    let failNextHash = true;
    const inner = createScryptHasher(TEST_SCRYPT);
    const flaky: PasswordHasher = {
      hash: (p) => {
        if (failNextHash) {
          failNextHash = false;
          return Promise.reject(new ServerBusyError());
        }
        return inner.hash(p);
      },
      verify: (p, s) => inner.verify(p, s),
      needsRehash: () => true,
    };
    const core = createSyncCore({ store: createMemoryStore(), passwordHasher: flaky });
    await assert.rejects(core.signIn({ email: 'nobody@example.test', password: PASSWORD }), ServerBusyError);
    assert.equal((await core.signIn({ email: 'nobody@example.test', password: PASSWORD })).ok, false, 'second attempt works (401), not a cached rejection');
    const up = await core.signUp({ email: 'sam@example.test', password: PASSWORD, displayName: 'Sam' });
    assert.ok(up.ok);
    failNextHash = true; // the rehash after a successful verify is busy
    assert.ok((await core.signIn({ email: 'sam@example.test', password: PASSWORD })).ok);
  });
});

describe('over HTTP', () => {
  test('many simultaneous sign-ins: bounded work, typed 503 server_busy with Retry-After, no 500, server healthy', async () => {
    const t = await startTestServer({ seed: false, scrypt: { N: 2 ** 13, r: 8, p: 1 }, passwordHashing: { maxConcurrent: 1, maxQueue: 2 }, rateLimits: { signInPerIp: { max: 1000, windowMs: 60_000 } } });
    try {
      await signUp(t.url, 'many@example.test', 'Many');
      const responses = await Promise.all(
        Array.from({ length: 30 }, (_, i) => api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: i % 3 ? `nobody${i}@example.test` : 'many@example.test', password: i % 2 ? PASSWORD : 'wrong password!!' } })),
      );
      const statuses = responses.map((r) => r.status);
      assert.ok(!statuses.includes(500), statuses.join(','));
      const busy = responses.filter((r) => r.status === 503);
      assert.ok(busy.length > 0, `some were refused: ${statuses.join(',')}`);
      for (const b of busy) {
        assert.equal(errOf(b, 503, 'unknown').reason, 'server_busy');
        assert.ok(Number(b.headers.get('retry-after')) > 0);
      }
      assert.ok(responses.every((r) => [200, 401, 503].includes(r.status)));
      const s = t.server.passwordHasher.stats();
      assert.ok(s.peakActive <= 1 && s.peakQueued <= 2, JSON.stringify(s));
      assert.equal(s.active + s.queued, 0);
      okValue(await api(t.url, 'GET', '/v1/health'));
      okValue(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'many@example.test', password: PASSWORD } }), 'sign-in works afterwards');
      assert.ok(t.logs.some((l) => l.event === 'server_busy' && l.bucket === 'password-hashing'));
    } finally {
      await t.stop();
    }
  });

  test('huge and malformed inputs are refused before any hashing; the minimum length is kept', async () => {
    const t = await startTestServer({ seed: false });
    try {
      await signUp(t.url, 'input@example.test', 'Input');
      const n = t.server.passwordHasher.stats().derivations;
      const signIn = (body: unknown, raw?: string | Uint8Array) =>
        api(t.url, 'POST', '/v1/auth/sign-in', raw !== undefined ? { rawBody: raw, headers: { 'content-type': 'application/json' } } : { body });
      assert.equal(errOf(await signIn({ email: 'input@example.test', password: 'p'.repeat(5000) }), 413).reason, 'body_too_large');
      assert.equal(errOf(await signIn({ email: 'input@example.test', password: 'p'.repeat(2000) }), 401).reason, 'invalid_credentials', 'within the body limit, over the password cap');
      assert.equal(errOf(await signIn({ email: 'input@example.test', password: '😀'.repeat(300) }), 401).reason, 'invalid_credentials');
      errOf(await signIn({ email: 'input@example.test', password: 12345678901234 }), 400, 'invalid');
      errOf(await signIn({ email: ['input@example.test'], password: PASSWORD }), 400, 'invalid');
      errOf(await signIn(undefined, new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d])), 400, 'invalid');
      errOf(await signIn(undefined, '{"email": "input@example.test", "password": '), 400, 'invalid');
      errOf(await signIn({ email: 'e'.repeat(3000) + '@example.test', password: PASSWORD }), 401);
      const long = errOf(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'long@example.test', password: 'p'.repeat(1100), displayName: 'Long' } }), 400, 'invalid');
      assert.match(long.issues?.[0]?.message ?? '', /at most 256/);
      const short = errOf(await api(t.url, 'POST', '/v1/auth/sign-up', { body: { email: 'short@example.test', password: 'p'.repeat(PASSWORD_MIN_LENGTH - 1), displayName: 'Short' } }), 400, 'invalid');
      assert.match(short.issues?.[0]?.message ?? '', new RegExp(`at least ${PASSWORD_MIN_LENGTH}`));
      assert.equal(t.server.passwordHasher.stats().derivations, n, 'none of these reached scrypt');
    } finally {
      await t.stop();
    }
  });

  test('a corrupt stored record fails sign-in with 401 (no crash) and logs a reason code only', async () => {
    const t = await startTestServer({ seed: false });
    try {
      await signUp(t.url, 'corrupt@example.test', 'Corrupt');
      const corruptions = [`scrypt$1000$8$1$${SALT}$${KEY}`, `scrypt$1048576$32$16$${SALT}$${KEY}`, `scrypt$1024$8$1$${SALT}$${KEY.slice(0, 20)}`, 'scrypt$$$$$', 'totally not a hash'];
      for (const bad of corruptions) {
        t.server.store.db.prepare('UPDATE users SET password_hash = ? WHERE email = ?').run(bad, 'corrupt@example.test');
        assert.equal(errOf(await api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: 'corrupt@example.test', password: PASSWORD } }), 401).reason, 'invalid_credentials', bad);
      }
      okValue(await api(t.url, 'GET', '/v1/health'));
      const records = t.logs.filter((l) => l.event === 'invalid_password_record');
      assert.deepEqual(records.map((l) => l.reason), ['unsupported_parameters', 'unsupported_parameters', 'bad_key', 'malformed', 'malformed']);
      const text = JSON.stringify(t.logs);
      for (const secret of [SALT, KEY.slice(0, 20), 'corrupt@example.test', PASSWORD, 'totally not a hash']) assert.ok(!text.includes(secret), `log leaks ${secret}`);
    } finally {
      await t.stop();
    }
  });
});
