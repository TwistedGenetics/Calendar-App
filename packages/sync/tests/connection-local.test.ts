// createLocalConnection: the same Auth/Pairing/Repository connection as the
// remote one, over the in-process backend (demo mode). Token only in SecureStorage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SESSION_KEY, createLocalConnection, createMemoryBackend, createMemoryKeyValueStore, createMemorySecureStorage, createPbkdf2Hasher } from '@synclife/sync';
import { ManualClock, uuid } from './helpers';

const PASSWORD = 'correct horse battery staple';

test('demo mode: sign up, pair, share an event, sign out; the token never leaves SecureStorage', async () => {
  const clock = new ManualClock();
  const backend = createMemoryBackend({ clock: clock.now, passwordHasher: createPbkdf2Hasher({ iterations: 1000 }) });
  const jamieSecure = createMemorySecureStorage();
  const jamieStore = createMemoryKeyValueStore();
  const jamie = createLocalConnection(backend, { secureStorage: jamieSecure, store: jamieStore });
  const sam = createLocalConnection(backend, { secureStorage: createMemorySecureStorage() });
  try {
    assert.ok((await jamie.auth.currentAccount()).ok);
    const signedUp = await jamie.auth.signUp({ email: 'jamie@example.test', password: PASSWORD, displayName: 'Jamie' });
    assert.ok(signedUp.ok);
    assert.ok(!JSON.stringify(signedUp.value).includes('slt_'), 'the AuthAdapter never returns the token');
    assert.ok((await jamie.pairing.createHousehold({ name: 'Jamie & Sam', workCalendar: { name: 'Jamie Work', color: '#4389EE' } })).ok);
    const invite = await jamie.pairing.createInvite();
    assert.ok(invite.ok);
    assert.ok((await sam.auth.signUp({ email: 'sam@example.test', password: PASSWORD, displayName: 'Sam' })).ok);
    const joined = await sam.pairing.acceptInvite({ code: invite.value.code, workCalendar: { name: 'Sam Work', color: '#A16CE5' } });
    assert.ok(joined.ok);
    const cals = await sam.repository.listCalendars();
    assert.ok(cals.ok && cals.value.length === 3);
    const family = cals.value.find((c) => c.kind === 'family')!;
    const created = await sam.repository.createEvent(
      { id: uuid(), calendarId: family.id, title: 'Picnic', kind: 'social', timing: 'all-day', startDate: '2026-12-19', endDate: '2026-12-20', zone: 'Europe/London' },
      { operationId: uuid() },
    );
    assert.ok(created.ok);
    const sync = await jamie.repository.sync();
    assert.ok(sync.ok);
    const list = await jamie.repository.listEvents({ window: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' } });
    assert.ok(list.ok && list.value.some((e) => e.title === 'Picnic'));
    assert.ok(!JSON.stringify(jamieStore.snapshot()).includes('slt_'), 'no token in the cache store');
    assert.ok(jamieSecure.snapshot()[SESSION_KEY]?.includes('slt_'));

    const wrong = await jamie.auth.signIn({ email: 'jamie@example.test', password: 'not the password' });
    assert.ok(!wrong.ok && wrong.error.reason === 'invalid_credentials');
    assert.ok((await jamie.auth.signOut()).ok);
    assert.equal(await jamieSecure.get(SESSION_KEY), null);
    assert.equal(Object.keys(jamieStore.snapshot()).length, 0, 'cache and queue wiped');
    const after = await jamie.auth.currentAccount();
    assert.ok(after.ok && after.value === null);
    assert.ok((await jamie.auth.signIn({ email: 'JAMIE@example.test', password: PASSWORD })).ok);
  } finally {
    jamie.close();
    sam.close();
  }
});
