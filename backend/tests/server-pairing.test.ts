// Pairing over real HTTP: create household, single-use expiring invites, accept,
// expired / used / revoked / self / third-member cases, invite rate limits,
// removing a partner and leaving.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Calendar, Session } from '@synclife/contracts';
import { DAY, MINUTE, api, errOf, okValue, op, signUp, startTestServer } from './server-helpers';
import type { TestServer } from './server-helpers';

const work = (name: string, color = '#4389EE') => ({ name, color });

describe('pairing over HTTP', () => {
  let t: TestServer;
  before(async () => {
    t = await startTestServer({ seed: false });
  });
  after(async () => {
    await t.stop();
  });

  test('create household, invite, accept: two members, two owner work calendars and one family calendar', async () => {
    const ava = await signUp(t.url, 'ava@example.test', 'Ava');
    const ben = await signUp(t.url, 'ben@example.test', 'Ben');
    const account = okValue<{ householdId: string; partnerName: string | null; household: { status: string } }>(
      await api(t.url, 'POST', '/v1/household', { token: ava.token, body: { name: 'Ava & Ben', workCalendar: work('Ava Work') } }),
    );
    assert.equal(account.household.status, 'pending');
    assert.equal(errOf(await api(t.url, 'GET', '/v1/session', { token: ava.token }), 403).reason, 'household_not_paired');
    errOf(await api(t.url, 'POST', '/v1/invites', { token: ava.token, body: { ttlMinutes: 1 } }), 400);
    errOf(await api(t.url, 'POST', '/v1/invites', { token: ava.token, body: { ttlMinutes: 60, role: 'owner' } }), 400);
    const ticket = okValue<{ code: string; expiresAt: string }>(await api(t.url, 'POST', '/v1/invites', { token: ava.token, body: {} }));
    assert.match(ticket.code, /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    assert.equal(Date.parse(ticket.expiresAt) - Date.parse(t.clock.now()), DAY);
    assert.equal(errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: ava.token, body: { code: ticket.code, workCalendar: work('x') } }), 403).reason, 'self_invite');
    errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: ben.token, body: { code: ticket.code, workCalendar: work('Ben Work'), householdId: account.householdId } }), 400);
    // Typed loosely (lower case, spaces): still the same code.
    const typed = ticket.code.toLowerCase().replace(/-/g, ' ');
    const session = okValue<Session>(await api(t.url, 'POST', '/v1/invites/accept', { token: ben.token, body: { code: typed, workCalendar: work('Ben Work', '#A16CE5') } }));
    assert.equal(session.userId, ben.userId);
    assert.deepEqual(session.members.map((m) => m.userId).sort(), [ava.userId, ben.userId].sort());
    const calendars = okValue<Calendar[]>(await api(t.url, 'GET', '/v1/calendars', { token: ava.token }));
    assert.deepEqual(calendars.filter((c) => c.kind === 'work').map((c) => c.ownerId).sort(), [ava.userId, ben.userId].sort());
    assert.equal(calendars.filter((c) => c.kind === 'family').length, 1);
    assert.equal(calendars.find((c) => c.kind === 'family')!.name, 'Family');
    const avaAccount = okValue<{ partnerName: string }>(await api(t.url, 'GET', '/v1/account', { token: ava.token }));
    assert.equal(avaAccount.partnerName, 'Ben');

    // Used: nobody can reuse it, and the paired household issues no more invites.
    const cleo = await signUp(t.url, 'cleo@example.test', 'Cleo');
    assert.equal(errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: cleo.token, body: { code: ticket.code, workCalendar: work('Cleo') } }), 403).reason, 'invite_used');
    assert.equal(errOf(await api(t.url, 'POST', '/v1/invites', { token: ava.token, body: {} }), 403).reason, 'household_not_pending');
    assert.equal(errOf(await api(t.url, 'POST', '/v1/household', { token: ava.token, body: { name: 'Second', workCalendar: work('W') } }), 400).reason, 'already_member');

    // The new household follows AUTHZ_MATRIX.
    const avaWork = calendars.find((c) => c.kind === 'work' && c.ownerId === ava.userId)!;
    const draft = { id: crypto.randomUUID(), calendarId: avaWork.id, title: 'Shift', kind: 'shift', timing: 'timed', start: '2026-12-10T08:00:00Z', end: '2026-12-10T16:00:00Z', zone: 'Europe/London' };
    errOf(await api(t.url, 'POST', '/v1/events', { token: ben.token, body: { draft, meta: op() } }), 403);
    okValue(await api(t.url, 'POST', '/v1/events', { token: ava.token, body: { draft, meta: op() } }));
  });

  test('expired, revoked, superseded and unknown invites are refused; the household stays unpaired', async () => {
    const dee = await signUp(t.url, 'dee@example.test', 'Dee');
    const eli = await signUp(t.url, 'eli@example.test', 'Eli');
    okValue(await api(t.url, 'POST', '/v1/household', { token: dee.token, body: { name: 'Dee', workCalendar: work('Dee Work') } }));
    const short = okValue<{ code: string }>(await api(t.url, 'POST', '/v1/invites', { token: dee.token, body: { ttlMinutes: 5 } }));
    t.clock.advance(5 * MINUTE);
    assert.equal(errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: eli.token, body: { code: short.code, workCalendar: work('Eli') } }), 403).reason, 'invite_expired');
    const first = okValue<{ code: string }>(await api(t.url, 'POST', '/v1/invites', { token: dee.token, body: {} }));
    const second = okValue<{ code: string }>(await api(t.url, 'POST', '/v1/invites', { token: dee.token, body: {} }));
    assert.equal(errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: eli.token, body: { code: first.code, workCalendar: work('Eli') } }), 403).reason, 'invite_revoked', 'a new invite supersedes the old');
    okValue(await api(t.url, 'POST', '/v1/invites/revoke', { token: dee.token, body: { code: second.code } }));
    assert.equal(errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: eli.token, body: { code: second.code, workCalendar: work('Eli') } }), 403).reason, 'invite_revoked');
    assert.equal(errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: eli.token, body: { code: 'AAAAA-BBBBB-CCCCC-DDDDD', workCalendar: work('Eli') } }), 403).reason, 'invite_not_found');
    assert.equal(errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: eli.token, body: { code: "' OR 1=1 --", workCalendar: work('Eli') } }), 403).reason, 'invite_not_found');
    assert.equal(errOf(await api(t.url, 'GET', '/v1/session', { token: dee.token }), 403).reason, 'household_not_paired');
  });

  test('remove partner and leave stop access at the next request', async () => {
    const fay = await signUp(t.url, 'fay@example.test', 'Fay');
    const gus = await signUp(t.url, 'gus@example.test', 'Gus');
    okValue(await api(t.url, 'POST', '/v1/household', { token: fay.token, body: { name: 'Fay & Gus', workCalendar: work('Fay Work') } }));
    const code = okValue<{ code: string }>(await api(t.url, 'POST', '/v1/invites', { token: fay.token, body: {} })).code;
    okValue(await api(t.url, 'POST', '/v1/invites/accept', { token: gus.token, body: { code, workCalendar: work('Gus Work') } }));
    okValue(await api(t.url, 'POST', '/v1/household/remove-partner', { token: fay.token, body: {} }));
    assert.equal(errOf(await api(t.url, 'GET', '/v1/calendars', { token: gus.token }), 403).reason, 'membership_revoked');
    assert.equal(errOf(await api(t.url, 'GET', '/v1/changes', { token: gus.token }), 403).reason, 'membership_revoked');
    okValue(await api(t.url, 'GET', '/v1/calendars', { token: fay.token }));
    okValue(await api(t.url, 'POST', '/v1/household/leave', { token: fay.token, body: {} }));
    assert.equal(errOf(await api(t.url, 'GET', '/v1/calendars', { token: fay.token }), 403).reason, 'membership_revoked');
  });
});

describe('invite rate limits', () => {
  let t: TestServer;
  before(async () => {
    t = await startTestServer({ seed: false, trustedProxies: ['127.0.0.1'], sessionTtlMinutes: 24 * 60, rateLimits: { invitePerIp: { max: 4, windowMs: 15 * MINUTE }, invitePerAccount: { max: 3, windowMs: 15 * MINUTE } } });
  });
  after(async () => {
    await t.stop();
  });

  test('guessing invite codes is limited per account and per IP', async () => {
    const hal = await signUp(t.url, 'hal@example.test', 'Hal');
    const guess = (ip: string, token = hal.token) =>
      api(t.url, 'POST', '/v1/invites/accept', { token, body: { code: 'AAAAA-BBBBB-CCCCC-DDDDD', workCalendar: work('Hal') }, headers: { 'x-forwarded-for': ip } });
    for (let i = 0; i < 3; i++) errOf(await guess(`198.51.100.${i + 1}`), 403);
    assert.equal(errOf(await guess('198.51.100.9'), 429).reason, 'rate_limited', 'per account');
    const ivy = await signUp(t.url, 'ivy@example.test', 'Ivy');
    const jon = await signUp(t.url, 'jon@example.test', 'Jon');
    const kai = await signUp(t.url, 'kai@example.test', 'Kai');
    for (const who of [ivy, ivy, jon, jon]) errOf(await guess('192.0.2.200', who.token), 403);
    assert.equal(errOf(await guess('192.0.2.200', kai.token), 429).reason, 'rate_limited', 'per IP, for an account with no attempts yet');
    errOf(await guess('192.0.2.201', kai.token), 403, undefined, 'another address is unaffected');
    t.clock.advance(16 * MINUTE);
    errOf(await guess('192.0.2.200', ivy.token), 403);
  });
});
