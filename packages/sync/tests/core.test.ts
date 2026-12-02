// Shared-core building blocks: browser-safe crypto helpers (checked against
// node:crypto) and the memory store's transactional rollback.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { IDS } from '@synclife/contracts/fixtures';
import { constantTimeEqual, createMemoryStore, createPbkdf2Hasher, newInviteCode, newSessionToken, normalizeInviteCode, sha256Hex } from '@synclife/sync';
import { draft, expectErr, expectOk, op, setup } from './helpers';

describe('crypto helpers', () => {
  test('sha256Hex matches node:crypto (empty, ASCII, multi-block, Unicode)', () => {
    const inputs = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'x'.repeat(1000), 'Zoë 🗓️ — calendar', newSessionToken()];
    for (const s of inputs) assert.equal(sha256Hex(s), createHash('sha256').update(s, 'utf8').digest('hex'), JSON.stringify(s.slice(0, 20)));
    assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  test('constant-time comparison, token and invite code formats', () => {
    assert.ok(constantTimeEqual('abc', 'abc'));
    assert.ok(!constantTimeEqual('abc', 'abd'));
    assert.ok(!constantTimeEqual('abc', 'abcd'));
    assert.ok(!constantTimeEqual('', 'a'));
    const t = newSessionToken();
    assert.match(t, /^slt_[A-Za-z0-9_-]{43}$/, '256-bit base64url token');
    assert.notEqual(t, newSessionToken());
    const code = newInviteCode();
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    assert.equal(normalizeInviteCode(code.toLowerCase().replace(/-/g, ' ')), code.replace(/-/g, ''));
    assert.equal(normalizeInviteCode('ABCDE-FGHJK-MNPQR-STVWO'), 'ABCDEFGHJKMNPQRSTVW0', 'O reads as zero');
    assert.equal(normalizeInviteCode("x' OR 1=1 --"), null);
    assert.equal(normalizeInviteCode('ABCDE'), null);
  });

  test('PBKDF2 hasher (in-process backend): verify, reject, rehash when weaker', async () => {
    const weak = createPbkdf2Hasher({ iterations: 1000 });
    const strong = createPbkdf2Hasher({ iterations: 2000 });
    const h = await weak.hash('correct horse battery');
    assert.match(h, /^pbkdf2-sha256\$1000\$/);
    assert.ok(await weak.verify('correct horse battery', h));
    assert.ok(!(await weak.verify('correct horse batterY', h)));
    assert.ok(!(await weak.verify('x', 'garbage')));
    assert.ok(strong.needsRehash!(h));
    assert.ok(!weak.needsRehash!(h));
  });
});

describe('memory store transactions', () => {
  test('a throwing transaction leaves no trace; nested calls join the outer one', () => {
    const store = createMemoryStore();
    const row = { id: IDS.jamie, email: 'a@example.test', displayName: 'A', initials: 'A', passwordHash: null, createdAt: '2026-12-01T00:00:00Z' };
    assert.throws(() =>
      store.transaction(() => {
        store.insertUser(row);
        store.transaction(() => store.insertHousehold({ id: IDS.household, name: 'H', createdAt: row.createdAt, status: 'pending', seq: 0 }));
        throw new Error('boom');
      }),
    );
    assert.equal(store.getUser(IDS.jamie), undefined);
    assert.equal(store.getUserByEmail('a@example.test'), undefined);
    assert.equal(store.getHousehold(IDS.household), undefined);
    store.transaction(() => store.insertUser(row));
    assert.throws(() => store.insertUser({ ...row, id: IDS.sam }), /UNIQUE/);
    const copy = store.getUser(IDS.jamie)!;
    copy.displayName = 'mutated';
    assert.equal(store.getUser(IDS.jamie)!.displayName, 'A', 'rows are copies');
  });

  test('a failed operation in the core rolls back its feed position and log entry', () => {
    const { backend, tokens } = setup();
    const pos = backend.inspect.feedPosition(IDS.household);
    const logs = backend.inspect.operationLogSize();
    expectErr(backend.createEvent(tokens.jamie, draft(IDS.samWork), op()), 'unauthorized');
    expectErr(
      backend.applyBatch(tokens.jamie, { batchId: crypto.randomUUID(), operations: [{ op: 'create', draft: draft(IDS.family) }, { op: 'create', draft: draft(IDS.samWork) }] }, op()),
      'unauthorized',
    );
    assert.equal(backend.inspect.feedPosition(IDS.household), pos);
    assert.equal(backend.inspect.operationLogSize(), logs);
    expectOk(backend.createEvent(tokens.jamie, draft(IDS.family), op()));
    assert.equal(backend.inspect.feedPosition(IDS.household), pos + 1);
  });
});
