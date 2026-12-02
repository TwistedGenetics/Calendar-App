// SL-DATA-001 / ISS-031: undoing an import puts every event back exactly: notes,
// location, break, code, provenance, timing and every other client field, for events the
// import created, changed (fields added, changed or converted from a rest-day marker) or
// removed, also when the repository keeps tombstones without notes and location. Undo
// while offline changes nothing; revision conflicts are reported and change nothing.
// The fake repository mirrors the contract's observable rules (tests/helpers/fake-repo.ts);
// Stream C runs the same approve()/undo() against the real sync stack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, ImportReceipt } from '@synclife/contracts';
import { FIXTURE_NOW, fixtureId, IDS } from '@synclife/contracts/fixtures';
import { TWO_WEEK } from '../fixtures/rotas';
import { fullContentPatch } from '../src/index';
import { createFakeRepo, type FakeRepo } from './helpers/fake-repo';
import { leave, shift } from './helpers/events';
import { adapter, extractFixture } from './helpers/setup';

const op = (n: number) => fixtureId(0xe000 + n);
const meta = (n: number) => ({ operationId: op(n), approvedBy: IDS.sam, now: FIXTURE_NOW });
/** Everything except what the repository must change on every write. */
const content = (e: CalendarEvent) => {
  const { revision: _r, updatedAt: _u, updatedBy: _b, ...rest } = e as CalendarEvent & Record<string, unknown>;
  return rest;
};
const snapshot = (repo: FakeRepo) => new Map([...repo.events.values()].map((e) => [e.id, content(e)]));

function marker(n: number, date: string, kind: 'rest' | 'leave', code: string, extra: Record<string, unknown> = {}): CalendarEvent {
  const e = leave(n, date, new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) as unknown as Record<string, unknown>;
  return { ...e, kind, shiftCode: code, title: code, ...extra } as unknown as CalendarEvent;
}

/** Existing events covering every kind of change the TWO_WEEK rota proposes (7-20 Dec 2026). */
function richCalendar(): CalendarEvent[] {
  return [
    // Unchanged duplicate.
    shift(1, '2026-12-07', '07:00', '15:00', 'E', { notes: 'swap agreed with Alex', location: 'Ward 7' }),
    // Updated (N -> L): code, times and title change; notes and location must survive; source is added.
    shift(2, '2026-12-09', '21:00', '07:30', 'N', { notes: 'bring lanyard', location: 'Ward 9', breakMinutes: 45 }),
    // A manual entry without code, break or source that the rota turns into an Early shift.
    (() => {
      const e = shift(3, '2026-12-15', '09:00', '17:00', 'E', { title: 'Shift', notes: 'manual', location: 'Clinic' }) as unknown as Record<string, unknown>;
      delete e.shiftCode;
      return e as unknown as CalendarEvent;
    })(),
    // A rest-day marker on a day that now has a Long day shift: the marker becomes the shift.
    marker(4, '2026-12-14', 'rest', 'OFF', { notes: 'dentist?', location: 'home' }),
    // Possible cancellations the user removes: a shift on a rest day and one on a leave day.
    shift(5, '2026-12-10', '07:00', '15:00', 'E', { notes: 'cover for Priya', location: 'Ward 7', breakMinutes: 30, source: { type: 'manual' } }),
    shift(6, '2026-12-16', '13:00', '21:00', 'L', { notes: 'training after', location: 'Education centre' }),
    // Another household calendar's event is never touched.
    shift(7, '2026-12-08', '09:00', '17:00', 'X', { calendarId: IDS.jamieWork, createdBy: IDS.jamie, updatedBy: IDS.jamie, notes: 'not mine' }),
  ];
}

async function importAll(repo: FakeRepo) {
  const a = adapter();
  const batch = await extractFixture(a, TWO_WEEK);
  const listed = await repo.listEvents({ window: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' } });
  assert.ok(listed.ok);
  const proposal = a.compare(batch, listed.value);
  const r = await a.approve(proposal, { excluded: [], removeCancelled: proposal.possibleCancellations.map((c) => c.existing.id) }, repo, meta(1));
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  return { a, receipt: r.value, proposal };
}

for (const redactTombstones of [false, true]) {
  test(`undo restores every field of created, updated, converted and removed events${redactTombstones ? ' (repository keeps slim tombstones)' : ''}`, async () => {
    const repo = createFakeRepo({ events: richCalendar(), redactTombstones });
    const before = snapshot(repo);
    const { a, receipt, proposal } = await importAll(repo);
    assert.deepEqual(proposal.possibleCancellations.map((c) => c.existing.id).sort(), [fixtureId(0x5005), fixtureId(0x5006)].sort());
    const converted = repo.events.get(fixtureId(0x5004))!;
    assert.equal(converted.timing, 'timed', 'the rest-day marker became the Long day shift');
    assert.equal(converted.notes, 'dentist?', 'fields the update does not touch are kept');
    const removed = repo.events.get(fixtureId(0x5005))!;
    assert.ok(removed.deletedAt);
    if (redactTombstones) assert.equal(removed.notes, undefined, 'the tombstone really lost its notes');

    const u = await a.undo(receipt, repo, { operationId: op(2) });
    assert.ok(u.ok, JSON.stringify(!u.ok && u.error));
    const after = snapshot(repo);
    // Created events are tombstones again; every pre-existing event is back field for field.
    for (const [id, was] of before) assert.deepEqual(after.get(id), was, `event ${id}`);
    for (const [id, now] of after) if (!before.has(id)) assert.ok((now as { deletedAt?: string }).deletedAt, `created ${id} is removed again`);
  });
}

test('the inverse of a removal is restore + a patch that sets every client field (null where absent)', async () => {
  const repo = createFakeRepo({ events: richCalendar() });
  const { receipt } = await importAll(repo);
  const ops = receipt.inverse.operations.filter((o) => o.op !== 'create' && o.id === fixtureId(0x5006));
  assert.deepEqual(ops.map((o) => o.op), ['restore', 'update']);
  const [restore, update] = ops as [Extract<typeof ops[number], { op: 'restore' }>, Extract<typeof ops[number], { op: 'update' }>];
  assert.equal(update.expectedRevision, restore.expectedRevision + 1);
  const original = richCalendar().find((e) => e.id === fixtureId(0x5006))!;
  assert.deepEqual(update.patch, fullContentPatch(original));
  assert.deepEqual(
    Object.keys(update.patch).sort(),
    ['breakMinutes', 'end', 'kind', 'leaveCoversWork', 'location', 'notes', 'recurrence', 'recurrenceOf', 'shiftCode', 'source', 'start', 'timing', 'title', 'zone'].sort(),
  );
  assert.equal(update.patch.breakMinutes, null);
  assert.equal(update.patch.leaveCoversWork, null, 'v0.3: the confirmation is cleared where the original had none');
  assert.equal(update.patch.source, null);
});

test('undo while offline changes nothing and can be retried once online', async () => {
  const repo = createFakeRepo({ events: richCalendar(), redactTombstones: true });
  const { a, receipt } = await importAll(repo);
  const afterImport = snapshot(repo);
  repo.offline = true;
  const offline = await a.undo(receipt, repo, { operationId: op(3) });
  assert.ok(!offline.ok && offline.error.code === 'offline');
  assert.deepEqual(snapshot(repo), afterImport, 'nothing was written');
  repo.offline = false;
  const online = await a.undo(receipt, repo, { operationId: op(4) });
  assert.ok(online.ok, JSON.stringify(!online.ok && online.error));
  // A retry with the same operation ID is idempotent; a new undo of the same receipt is a conflict.
  const replay = await a.undo(receipt, repo, { operationId: op(4) });
  assert.ok(replay.ok);
  const again = await a.undo(receipt, repo, { operationId: op(5) });
  assert.ok(!again.ok && again.error.code === 'conflict');
});

test('revision conflicts: an edited, a re-deleted or an already restored event blocks the whole undo', async () => {
  const cases: [string, (repo: FakeRepo, r: ImportReceipt) => void][] = [
    ['an imported shift edited afterwards', (repo, r) => {
      const created = r.applied.operations.find((o) => o.op === 'create')!;
      repo.touch(created.op === 'create' ? created.draft.id : '', { notes: 'my own note' } as Partial<CalendarEvent>);
    }],
    ['an updated shift edited afterwards', (repo) => repo.touch(fixtureId(0x5002), { location: 'Ward 3' } as Partial<CalendarEvent>)],
    ['a removed shift restored by someone else', (repo) => {
      const e = repo.events.get(fixtureId(0x5005))!;
      const { deletedAt: _d, ...live } = e as CalendarEvent & { deletedAt?: string };
      repo.events.set(e.id, { ...live, revision: e.revision + 1 } as CalendarEvent);
    }],
    ['a removed shift whose tombstone changed', (repo) => {
      const e = repo.events.get(fixtureId(0x5006))!;
      repo.events.set(e.id, { ...e, revision: e.revision + 2 });
    }],
  ];
  for (const [name, change] of cases) {
    const repo = createFakeRepo({ events: richCalendar() });
    const { a, receipt } = await importAll(repo);
    change(repo, receipt);
    const changed = snapshot(repo);
    const writes = repo.applyCalls;
    const r = await a.undo(receipt, repo, { operationId: op(9) });
    assert.ok(!r.ok && r.error.code === 'conflict', name);
    assert.equal((r.error.current as { conflicts: unknown[] }).conflicts.length, 1, name);
    assert.equal(repo.applyCalls, writes, `${name}: the pre-check stops before any write`);
    assert.deepEqual(snapshot(repo), changed, `${name}: nothing undone`);
  }
});

test('random synthetic calendars: approve then undo is the identity on every field', async () => {
  let seed = 0x5eed;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
  for (let round = 0; round < 12; round++) {
    const events: CalendarEvent[] = [];
    for (let i = 0; i < 10; i++) {
      const day = String(7 + Math.floor(rand() * 14)).padStart(2, '0');
      const date = `2026-12-${day}`;
      const extra: Record<string, unknown> = {};
      if (rand() < 0.6) extra.notes = pick(['n1', 'call ward', 'swap?', 'x'.repeat(40)]);
      if (rand() < 0.5) extra.location = pick(['Ward 7', 'Clinic', 'Home']);
      if (rand() < 0.4) extra.source = { type: 'manual' };
      let e: CalendarEvent;
      if (rand() < 0.3) e = marker(0x100 + round * 16 + i, date, pick(['rest', 'leave']), pick(['OFF', 'AL']), extra);
      else {
        const [s, en, code] = pick([['07:00', '15:00', 'E'], ['13:00', '21:00', 'L'], ['21:00', '07:30', 'N'], ['09:00', '17:00', 'TR']] as const);
        e = shift(0x100 + round * 16 + i, date, s, en, code, extra);
        if (rand() < 0.3) delete (e as unknown as Record<string, unknown>).shiftCode;
        if (rand() < 0.5) e = { ...e, breakMinutes: pick([15, 30, 60]) };
      }
      events.push(e);
    }
    const repo = createFakeRepo({ events, redactTombstones: rand() < 0.5 });
    const before = snapshot(repo);
    const { a, receipt } = await importAll(repo);
    const u = await a.undo(receipt, repo, { operationId: op(100 + round) });
    assert.ok(u.ok, `round ${round}: ${JSON.stringify(!u.ok && u.error)}`);
    const after = snapshot(repo);
    for (const [id, was] of before) assert.deepEqual(after.get(id), was, `round ${round}, event ${id}`);
  }
});

test('approve while offline writes nothing and returns offline (batches need the server)', async () => {
  const repo = createFakeRepo({ events: richCalendar() });
  const before = snapshot(repo);
  repo.offline = true;
  const a = adapter();
  const batch = await extractFixture(a, TWO_WEEK);
  const proposal = a.compare(batch, [...repo.events.values()]);
  const r = await a.approve(proposal, { excluded: [], removeCancelled: [] }, repo, meta(50));
  assert.ok(!r.ok && r.error.code === 'offline');
  assert.deepEqual(snapshot(repo), before);
});
