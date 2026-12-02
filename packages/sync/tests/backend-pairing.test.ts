// Pairing through single-use expiring invites, and revocation.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENTS, IDS, fixtureId } from '@synclife/contracts/fixtures';
import { createFixtureSeed, createMemoryBackend } from '@synclife/sync';
import type { MemoryBackend } from '@synclife/sync';
import { DAY, MINUTE, ManualClock, WINDOW, draft, expectErr, expectOk, op, reason, rev, setup } from './helpers';

// Synthetic users for pairing (fictional).
const AVA = fixtureId(0x301);
const BEN = fixtureId(0x302);
const CLEO = fixtureId(0x303);

const household = { name: 'Ava & Ben', workCalendar: { name: 'Ava Work', color: '#4389EE' }, familyCalendar: { name: 'Home', color: '#32B99B' } };
const benSetup = { workCalendar: { name: 'Ben Work', color: '#A16CE5' } };

function fresh(): { backend: MemoryBackend; clock: ManualClock; ava: string; ben: string; cleo: string } {
  const clock = new ManualClock();
  const backend = createMemoryBackend({ clock: clock.now });
  backend.auth.registerUser({ id: AVA, displayName: 'Ava', initials: 'A' });
  backend.auth.registerUser({ id: BEN, displayName: 'Ben', initials: 'B' });
  backend.auth.registerUser({ id: CLEO, displayName: 'Cleo', initials: 'C' });
  return { backend, clock, ava: backend.auth.issueToken(AVA), ben: backend.auth.issueToken(BEN), cleo: backend.auth.issueToken(CLEO) };
}

describe('pairing', () => {
  test('create household, invite, accept: exactly two members, two owner work calendars and one family calendar', () => {
    const { backend, clock, ava, ben } = fresh();
    const account = expectOk(backend.createHousehold(ava, household));
    assert.equal(account.household?.status, 'pending');
    // A household of one is not usable yet.
    assert.equal(reason(expectErr(backend.getSession(ava), 'unauthorized'), 'auth'), 'household_not_paired');
    assert.equal(reason(expectErr(backend.listEvents(ava, { window: WINDOW }), 'unauthorized'), 'auth'), 'household_not_paired');

    const ticket = expectOk(backend.createInvite(ava));
    assert.match(ticket.code, /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/, '100-bit random code, readable groups');
    assert.equal(Date.parse(ticket.expiresAt) - Date.parse(clock.now()), DAY, 'default 24 h expiry');

    const session = expectOk(backend.acceptInvite(ben, { code: ticket.code, ...benSetup }));
    assert.equal(session.userId, BEN);
    assert.deepEqual(session.members.map((m) => m.userId).sort(), [AVA, BEN].sort());
    const avaSession = expectOk(backend.getSession(ava));
    assert.equal(avaSession.householdId, session.householdId);

    const calendars = expectOk(backend.listCalendars(ava));
    const work = calendars.filter((c) => c.kind === 'work');
    assert.equal(work.length, 2);
    assert.deepEqual(work.map((c) => c.ownerId).sort(), [AVA, BEN].sort());
    assert.equal(calendars.filter((c) => c.kind === 'family').length, 1);

    // The new household follows the same matrix.
    const avaWork = work.find((c) => c.ownerId === AVA)!;
    const benWork = work.find((c) => c.ownerId === BEN)!;
    const family = calendars.find((c) => c.kind === 'family')!;
    expectOk(backend.createEvent(ava, draft(avaWork.id), op()));
    expectErr(backend.createEvent(ava, draft(benWork.id), op()), 'unauthorized');
    expectOk(backend.createEvent(ben, draft(family.id), op()));
    expectOk(backend.createEvent(ben, draft(benWork.id), op()));
    expectErr(backend.createEvent(ben, draft(avaWork.id), op()), 'unauthorized');
  });

  test('expired invite is rejected and the household stays unpaired', () => {
    const { backend, clock, ava, ben } = fresh();
    expectOk(backend.createHousehold(ava, household));
    const ticket = expectOk(backend.createInvite(ava, { ttlMinutes: 30 }));
    clock.advance(30 * MINUTE);
    assert.equal(reason(expectErr(backend.acceptInvite(ben, { code: ticket.code, ...benSetup }), 'unauthorized'), 'invite'), 'invite_expired');
    assert.equal(expectOk(backend.getAccount(ava)).household?.status, 'pending');
    assert.equal(expectOk(backend.getAccount(ben)).household, null);
  });

  test('used invite cannot be reused by anyone', () => {
    const { backend, ava, ben, cleo } = fresh();
    expectOk(backend.createHousehold(ava, household));
    const ticket = expectOk(backend.createInvite(ava));
    expectOk(backend.acceptInvite(ben, { code: ticket.code, ...benSetup }));
    assert.equal(reason(expectErr(backend.acceptInvite(cleo, { code: ticket.code, ...benSetup }), 'unauthorized'), 'invite'), 'invite_used');
    assert.equal(reason(expectErr(backend.acceptInvite(ben, { code: ticket.code, ...benSetup }), 'unauthorized'), 'invite'), 'invite_used');
  });

  test('self-invite is rejected', () => {
    const { backend, ava } = fresh();
    expectOk(backend.createHousehold(ava, household));
    const ticket = expectOk(backend.createInvite(ava));
    assert.equal(reason(expectErr(backend.acceptInvite(ava, { code: ticket.code, ...benSetup }), 'unauthorized'), 'invite'), 'self_invite');
  });

  test('third member is rejected, even with a still-valid invite', () => {
    const seed = createFixtureSeed();
    seed.users.push({ id: CLEO, displayName: 'Cleo', initials: 'C' });
    seed.invites = [{ code: 'TH1RD-MEMBR-C0DE5-00000', householdId: IDS.household, createdBy: IDS.jamie, expiresAt: '2027-01-01T00:00:00Z' }];
    const { backend, tokens } = setup({ seed });
    const cleo = backend.auth.issueToken(CLEO);
    const e = expectErr(backend.acceptInvite(cleo, { code: 'TH1RD-MEMBR-C0DE5-00000', ...benSetup }), 'unauthorized');
    assert.equal(reason(e, 'invite'), 'household_full');
    assert.equal(expectOk(backend.getSession(tokens.jamie)).members.length, 2);
    // A paired household cannot issue new invites.
    assert.equal(reason(expectErr(backend.createInvite(tokens.jamie), 'unauthorized'), 'invite'), 'household_not_pending');
    // Someone already in a household cannot join another.
    assert.equal(reason(expectErr(backend.acceptInvite(tokens.outsider, { code: 'TH1RD-MEMBR-C0DE5-00000', ...benSetup }), 'unauthorized'), 'invite'), 'already_member');
  });

  test('unknown, superseded and revoked invites are rejected', () => {
    const { backend, ava, ben } = fresh();
    expectOk(backend.createHousehold(ava, household));
    assert.equal(reason(expectErr(backend.acceptInvite(ben, { code: 'f'.repeat(32), ...benSetup }), 'unauthorized'), 'invite'), 'invite_not_found');
    const first = expectOk(backend.createInvite(ava));
    const second = expectOk(backend.createInvite(ava));
    assert.equal(reason(expectErr(backend.acceptInvite(ben, { code: first.code, ...benSetup }), 'unauthorized'), 'invite'), 'invite_revoked');
    expectOk(backend.revokeInvite(ava, { code: second.code }));
    assert.equal(reason(expectErr(backend.acceptInvite(ben, { code: second.code, ...benSetup }), 'unauthorized'), 'invite'), 'invite_revoked');
    // Ben cannot revoke an invite of a household he is not in.
    const third = expectOk(backend.createInvite(ava));
    assert.equal(reason(expectErr(backend.revokeInvite(ben, { code: third.code }), 'unauthorized'), 'invite'), 'invite_not_found');
  });

  test('invite input is strict and TTL bounded; a member cannot start a second household', () => {
    const { backend, ava, ben } = fresh();
    expectOk(backend.createHousehold(ava, household));
    expectErr(backend.createInvite(ava, { ttlMinutes: 1 }), 'invalid');
    expectErr(backend.createInvite(ava, { ttlMinutes: 8 * 24 * 60 }), 'invalid');
    expectErr(backend.createInvite(ava, { ttlMinutes: 60, role: 'owner' }), 'invalid');
    const ticket = expectOk(backend.createInvite(ava));
    expectErr(backend.acceptInvite(ben, { code: ticket.code, ...benSetup, householdId: IDS.household }), 'invalid');
    expectErr(backend.createHousehold(ava, household), 'invalid');
  });
});

describe('revocation stops future access', () => {
  test('removing a partner cuts their access immediately, including idempotent replays', () => {
    const { backend, tokens } = setup();
    const opId = crypto.randomUUID();
    const created = expectOk(backend.createEvent(tokens.sam, draft(IDS.family), { operationId: opId }));
    const samFeed = expectOk(backend.pullChanges(tokens.sam, null));

    expectOk(backend.removePartner(tokens.jamie));

    const denied = [
      backend.getSession(tokens.sam),
      backend.listCalendars(tokens.sam),
      backend.listEvents(tokens.sam, { window: WINDOW }),
      backend.pullChanges(tokens.sam, samFeed.cursor),
      backend.createEvent(tokens.sam, draft(IDS.samWork), op()),
      backend.updateEvent(tokens.sam, EVENTS.samEarly.id, { title: 'x' }, rev(1)),
      backend.deleteEvent(tokens.sam, created.id, rev(1)),
      // Replaying an operation that succeeded before revocation does not return the stored result.
      backend.createEvent(tokens.sam, draft(IDS.family, { id: created.id }), { operationId: opId }),
    ];
    for (const r of denied) assert.equal(reason(expectErr(r, 'unauthorized'), 'auth'), 'membership_revoked');
    // A new sign-in does not restore access.
    assert.equal(reason(expectErr(backend.getSession(backend.auth.issueToken(IDS.sam)), 'unauthorized'), 'auth'), 'membership_revoked');

    // Jamie keeps access, still sees Sam's (now read-only) history, and cannot write Sam's work calendar.
    expectOk(backend.getSession(tokens.jamie));
    assert.ok(expectOk(backend.listEvents(tokens.jamie, { window: WINDOW, calendarIds: [IDS.samWork] })).length > 0);
    expectErr(backend.createEvent(tokens.jamie, draft(IDS.samWork), op()), 'unauthorized');
    // The household never takes a third member.
    assert.equal(reason(expectErr(backend.createInvite(tokens.jamie), 'unauthorized'), 'invite'), 'household_not_pending');
  });

  test('leaving the household cuts the leaver’s access; the partner keeps theirs', () => {
    const { backend, tokens } = setup();
    expectOk(backend.leaveHousehold(tokens.jamie));
    assert.equal(reason(expectErr(backend.listEvents(tokens.jamie, { window: WINDOW }), 'unauthorized'), 'auth'), 'membership_revoked');
    expectOk(backend.listEvents(tokens.sam, { window: WINDOW }));
    expectErr(backend.createEvent(tokens.sam, draft(IDS.jamieWork), op()), 'unauthorized');
  });

  test('sign-out revokes only that token', () => {
    const { backend, tokens } = setup();
    const second = backend.auth.issueToken(IDS.jamie);
    expectOk(backend.signOut(tokens.jamie));
    assert.equal(reason(expectErr(backend.getSession(tokens.jamie), 'unauthorized'), 'auth'), 'invalid_token');
    expectErr(backend.signOut(tokens.jamie), 'unauthorized');
    expectOk(backend.getSession(second));
  });
});
