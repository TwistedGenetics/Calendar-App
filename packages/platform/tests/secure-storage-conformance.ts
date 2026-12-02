// Behaviour every SecureStorage implementation must share, so the sync client
// (Stream C, createRemoteConnection) can keep its session token in
// PlatformServices.secureStorage on any platform without special cases.
// Imported by the platform tests (web, Electron bridge, Capacitor) and by the
// desktop tests (real preload -> IPC -> encrypted store path). Synthetic data only.
import assert from 'node:assert/strict';
import type { SecureStorage } from '@synclife/contracts';
import { MAX_SECURE_VALUE_LENGTH } from '@synclife/platform';

/** Key shapes a sync client is expected to use (dotted, colon or hyphen namespaces). */
export const SYNC_SESSION_KEYS = ['sync.session', 'synclife.auth.refresh-token', 'auth:session:v1'] as const;

/** A serialised synthetic session the size of a real one (opaque tokens plus metadata). */
export function syntheticSession(tokenLength = 2048): string {
  const token = 'x'.repeat(tokenLength);
  return JSON.stringify({ v: 1, userId: '00000000-0000-4000-8000-000000000001', accessToken: token, refreshToken: token, expiresAt: '2026-12-01T11:30:00Z', note: 'synthetic – not real ✓' });
}

async function rejectsInvalid(promise: Promise<unknown>, what: string): Promise<void> {
  await assert.rejects(promise, (e: { code?: unknown }) => e.code === 'invalid_argument', what);
}

/**
 * Runs the conformance checks against a fresh, empty store. Every adapter must:
 * return null for a missing key; round-trip exact strings (JSON, Unicode, empty);
 * overwrite; delete idempotently; clear everything; reject malformed keys and
 * values over MAX_SECURE_VALUE_LENGTH with PlatformError code invalid_argument.
 */
export async function checkSecureStorageConformance(storage: SecureStorage, label: string): Promise<void> {
  for (const key of SYNC_SESSION_KEYS) assert.equal(await storage.get(key), null, `${label}: missing ${key} is null`);

  const session = syntheticSession();
  await storage.set('sync.session', session);
  assert.equal(await storage.get('sync.session'), session, `${label}: session round-trips exactly`);

  const large = syntheticSession(12_000);
  assert.ok(large.length > 24_000 && large.length <= MAX_SECURE_VALUE_LENGTH);
  await storage.set('synclife.auth.refresh-token', large);
  assert.equal(await storage.get('synclife.auth.refresh-token'), large, `${label}: large value round-trips`);

  await storage.set('auth:session:v1', '');
  assert.equal(await storage.get('auth:session:v1'), '', `${label}: empty string is a value, not a deletion`);

  await storage.set('sync.session', 'rotated');
  assert.equal(await storage.get('sync.session'), 'rotated', `${label}: set overwrites (token rotation)`);

  await storage.delete('sync.session');
  assert.equal(await storage.get('sync.session'), null, `${label}: delete removes`);
  await storage.delete('sync.session');
  assert.equal(await storage.get('synclife.auth.refresh-token'), large, `${label}: deleting one key keeps the others`);

  await storage.clear();
  for (const key of SYNC_SESSION_KEYS) assert.equal(await storage.get(key), null, `${label}: clear removes ${key} (sign-out wipe)`);

  for (const bad of ['', ' sync', 'sync session', '../sync', 'sync/session', 'a'.repeat(129), '.hidden']) {
    await rejectsInvalid(storage.get(bad), `${label}: get rejects key ${JSON.stringify(bad)}`);
    await rejectsInvalid(storage.set(bad, 'v'), `${label}: set rejects key ${JSON.stringify(bad)}`);
  }
  await rejectsInvalid(storage.set('sync.session', 'x'.repeat(MAX_SECURE_VALUE_LENGTH + 1)), `${label}: oversize value rejected`);
  await rejectsInvalid(storage.set('sync.session', 42 as unknown as string), `${label}: non-string value rejected`);
  assert.equal(await storage.get('sync.session'), null, `${label}: rejected writes leave nothing behind`);
}
