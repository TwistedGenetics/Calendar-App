import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DST_POLICY, type DstPolicy } from '@synclife/contracts';
import { DST_CASES } from '@synclife/contracts/fixtures';
import { resolveLocalDateTime } from '@synclife/calendar-engine';

const REJECT: DstPolicy = DEFAULT_DST_POLICY;
const EARLIER: DstPolicy = { ambiguous: 'earlier', nonexistent: 'shift-forward' };
const LATER: DstPolicy = { ambiguous: 'later', nonexistent: 'shift-forward' };

test('DST_CASES (Europe/London) under the default reject policy', () => {
  for (const c of DST_CASES) {
    const r = resolveLocalDateTime(c.date, c.time, 'Europe/London', REJECT);
    const label = `${c.date} ${c.time}`;
    if (c.expect.kind === 'ok') assert.deepEqual(r, { ok: true, instant: c.expect.instant, adjusted: false }, label);
    else if (c.expect.kind === 'nonexistent') assert.deepEqual(r, { ok: false, reason: 'nonexistent' }, label);
    else assert.deepEqual(r, { ok: false, reason: 'ambiguous', candidates: [c.expect.earlier, c.expect.later] }, label);
  }
});

test('DST_CASES with earlier/later and shift-forward policies', () => {
  for (const c of DST_CASES) {
    const e = resolveLocalDateTime(c.date, c.time, 'Europe/London', EARLIER);
    const l = resolveLocalDateTime(c.date, c.time, 'Europe/London', LATER);
    if (c.expect.kind === 'ok') {
      assert.deepEqual(e, { ok: true, instant: c.expect.instant, adjusted: false });
      assert.deepEqual(l, e);
    } else if (c.expect.kind === 'ambiguous') {
      assert.deepEqual(e, { ok: true, instant: c.expect.earlier, adjusted: false });
      assert.deepEqual(l, { ok: true, instant: c.expect.later, adjusted: false });
    } else {
      // 01:30 does not exist on 29 Mar 2026; shifted forward by the 1-hour gap it is 02:30 BST.
      assert.deepEqual(e, { ok: true, instant: '2026-03-29T01:30:00Z', adjusted: true });
      assert.deepEqual(l, e);
    }
  }
});

test('gap edges in Europe/London: 01:00 is non-existent, 00:59 and 02:00 exist', () => {
  assert.deepEqual(resolveLocalDateTime('2026-03-29', '00:59', 'Europe/London', REJECT), { ok: true, instant: '2026-03-29T00:59:00Z', adjusted: false });
  assert.deepEqual(resolveLocalDateTime('2026-03-29', '01:00', 'Europe/London', REJECT), { ok: false, reason: 'nonexistent' });
  assert.deepEqual(resolveLocalDateTime('2026-03-29', '01:59', 'Europe/London', REJECT), { ok: false, reason: 'nonexistent' });
  assert.deepEqual(resolveLocalDateTime('2026-03-29', '02:00', 'Europe/London', REJECT), { ok: true, instant: '2026-03-29T01:00:00Z', adjusted: false });
  // Overlap edges: 01:00 is ambiguous, 00:59 and 02:00 are not.
  assert.equal(resolveLocalDateTime('2026-10-25', '00:59', 'Europe/London', REJECT).ok, true);
  assert.deepEqual(resolveLocalDateTime('2026-10-25', '01:00', 'Europe/London', REJECT), {
    ok: false,
    reason: 'ambiguous',
    candidates: ['2026-10-25T00:00:00Z', '2026-10-25T01:00:00Z'],
  });
  assert.deepEqual(resolveLocalDateTime('2026-10-25', '02:00', 'Europe/London', REJECT), { ok: true, instant: '2026-10-25T02:00:00Z', adjusted: false });
});

const OTHER_ZONES: { zone: string; date: string; time: string; reject: unknown; shift?: string; earlier?: string; later?: string }[] = [
  // America/New_York 2026: EST->EDT Sun 8 Mar 02:00 -> 03:00; EDT->EST Sun 1 Nov 02:00 -> 01:00.
  { zone: 'America/New_York', date: '2026-03-08', time: '02:30', reject: { ok: false, reason: 'nonexistent' }, shift: '2026-03-08T07:30:00Z' },
  { zone: 'America/New_York', date: '2026-11-01', time: '01:30', reject: { ok: false, reason: 'ambiguous', candidates: ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z'] }, earlier: '2026-11-01T05:30:00Z', later: '2026-11-01T06:30:00Z' },
  { zone: 'America/New_York', date: '2026-07-04', time: '12:00', reject: { ok: true, instant: '2026-07-04T16:00:00Z', adjusted: false } },
  // Australia/Sydney (southern hemisphere): AEDT->AEST Sun 5 Apr 03:00 -> 02:00; AEST->AEDT Sun 4 Oct 02:00 -> 03:00.
  { zone: 'Australia/Sydney', date: '2026-04-05', time: '02:30', reject: { ok: false, reason: 'ambiguous', candidates: ['2026-04-04T15:30:00Z', '2026-04-04T16:30:00Z'] }, earlier: '2026-04-04T15:30:00Z', later: '2026-04-04T16:30:00Z' },
  { zone: 'Australia/Sydney', date: '2026-10-04', time: '02:30', reject: { ok: false, reason: 'nonexistent' }, shift: '2026-10-03T16:30:00Z' },
  { zone: 'Australia/Sydney', date: '2026-01-15', time: '09:00', reject: { ok: true, instant: '2026-01-14T22:00:00Z', adjusted: false } },
  // Asia/Kolkata: +05:30 all year, no DST.
  { zone: 'Asia/Kolkata', date: '2026-07-01', time: '09:00', reject: { ok: true, instant: '2026-07-01T03:30:00Z', adjusted: false } },
  { zone: 'Asia/Kolkata', date: '2026-03-29', time: '01:30', reject: { ok: true, instant: '2026-03-28T20:00:00Z', adjusted: false } },
  // Australia/Lord_Howe: 30-minute DST (+11:00 -> +10:30 at 02:00 on Sun 5 Apr 2026).
  { zone: 'Australia/Lord_Howe', date: '2026-04-05', time: '01:45', reject: { ok: false, reason: 'ambiguous', candidates: ['2026-04-04T14:45:00Z', '2026-04-04T15:15:00Z'] }, earlier: '2026-04-04T14:45:00Z', later: '2026-04-04T15:15:00Z' },
  // Pacific/Apia skipped the whole of Fri 30 Dec 2011 (UTC-10 -> UTC+14).
  { zone: 'Pacific/Apia', date: '2011-12-30', time: '12:00', reject: { ok: false, reason: 'nonexistent' }, shift: '2011-12-30T22:00:00Z' },
  { zone: 'UTC', date: '2026-03-29', time: '01:30', reject: { ok: true, instant: '2026-03-29T01:30:00Z', adjusted: false } },
];

test('other IANA zones: northern/southern DST, half-hour offsets and a skipped day', () => {
  for (const c of OTHER_ZONES) {
    const label = `${c.zone} ${c.date} ${c.time}`;
    assert.deepEqual(resolveLocalDateTime(c.date, c.time, c.zone, REJECT), c.reject, label);
    if (c.shift) assert.deepEqual(resolveLocalDateTime(c.date, c.time, c.zone, EARLIER), { ok: true, instant: c.shift, adjusted: true }, label);
    if (c.earlier) assert.deepEqual(resolveLocalDateTime(c.date, c.time, c.zone, EARLIER), { ok: true, instant: c.earlier, adjusted: false }, label);
    if (c.later) assert.deepEqual(resolveLocalDateTime(c.date, c.time, c.zone, LATER), { ok: true, instant: c.later, adjusted: false }, label);
  }
});

test('malformed input is invalid, never guessed', () => {
  const bad: [string, string, string][] = [
    ['2026-02-29', '09:00', 'Europe/London'],
    ['2026-13-01', '09:00', 'Europe/London'],
    ['26-12-01', '09:00', 'Europe/London'],
    ['2026-12-01', '24:00', 'Europe/London'],
    ['2026-12-01', '9:00', 'Europe/London'],
    ['2026-12-01', '09:60', 'Europe/London'],
    ['2026-12-01', '09:00', 'Europe/Atlantis'],
    ['2026-12-01', '09:00', ''],
  ];
  for (const [d, t, z] of bad) assert.deepEqual(resolveLocalDateTime(d, t, z, REJECT), { ok: false, reason: 'invalid' }, `${d} ${t} ${z}`);
  assert.deepEqual(resolveLocalDateTime('2026-12-01', '09:00', 'Europe/London', { ambiguous: 'first' } as unknown as DstPolicy), { ok: false, reason: 'invalid' });
  assert.deepEqual(resolveLocalDateTime('2028-02-29', '09:00', 'Europe/London', REJECT), { ok: true, instant: '2028-02-29T09:00:00Z', adjusted: false });
});
