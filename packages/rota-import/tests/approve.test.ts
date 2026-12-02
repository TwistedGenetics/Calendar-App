import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ApprovalDecisions, CalendarEvent, DraftBatch, ImportProposal, ImportReceipt } from '@synclife/contracts';
import { EVENTS, FIXTURE_NOW, fixtureId, IDS, SCENARIOS } from '@synclife/contracts/fixtures';
import { MISSING_TIMES, PROMPT_INJECTION, SAM_TEMPLATE, TWO_WEEK, UNKNOWN_CODE, UNREADABLE_HEADER_DATE, doc } from '../fixtures/rotas';
import { buildOcrDocument } from '../fixtures/builder';
import { diffPatch, inversePatch, type RotaImportAdapter } from '../src/index';
import { createFakeRepo } from './helpers/fake-repo';
import { shift } from './helpers/events';
import { adapter, extractDoc, extractFixture } from './helpers/setup';

const op = (n: number) => fixtureId(0xc000 + n);
const meta = (n: number, approvedBy = IDS.sam) => ({ operationId: op(n), approvedBy, now: FIXTURE_NOW });
const none: ApprovalDecisions = { excluded: [], removeCancelled: [] };
const live = (events: Map<string, CalendarEvent>) => [...events.values()].filter((e) => !e.deletedAt);

async function scenario(existing: CalendarEvent[] = []) {
  const a = adapter();
  const repo = createFakeRepo({ events: existing });
  const batch = await extractFixture(a, TWO_WEEK);
  const listed = await repo.listEvents({ window: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' } });
  assert.ok(listed.ok);
  const proposal = a.compare(batch, listed.value);
  return { a, repo, batch, proposal };
}

const drafted = (b: DraftBatch, date: string) => b.shifts.find((s) => s.date.value === date)!.draftId;

test('approve: one atomic batch honouring exclusions and explicit removals; undo restores everything', async () => {
  const dup = shift(1, '2026-12-07', '07:00', '15:00', 'E');
  const changed = shift(2, '2026-12-09', '21:00', '07:30', 'N', { title: 'Night', breakMinutes: 45, source: { type: 'manual' } });
  const onRestDay = shift(3, '2026-12-10', '07:00', '15:00', 'E', { location: 'Ward 7' });
  const keepMe = shift(4, '2026-12-13', '07:00', '15:00', 'E');
  const { a, repo, batch, proposal } = await scenario([dup, changed, onRestDay, keepMe, EVENTS.samEarly, EVENTS.familyDinner]);
  const before = structuredClone([...repo.events.values()]);
  assert.equal(proposal.possibleCancellations.length, 2);

  const excluded = [drafted(batch, '2026-12-20')];
  const r = await a.approve(proposal, { excluded, removeCancelled: [onRestDay.id] }, repo, meta(1));
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  const receipt = r.value;
  assert.equal(repo.batches.length, 1, 'exactly one write batch');
  const kinds = receipt.applied.operations.map((o) => o.op);
  // 14 entries (9 shifts, 2 leave, 3 rest-day markers) - 1 duplicate - 1 update - 1 excluded = 11 creates.
  assert.deepEqual([kinds.filter((k) => k === 'create').length, kinds.filter((k) => k === 'update').length, kinds.filter((k) => k === 'delete').length], [11, 1, 1]);
  assert.equal(receipt.batchId, batch.batchId);
  assert.equal(receipt.calendarId, IDS.samWork);
  assert.equal(receipt.approvedBy, IDS.sam);
  assert.equal(receipt.approvedAt, FIXTURE_NOW);

  // Excluded draft not written; the cancellation the user did not choose is kept.
  const afterApprove = live(repo.events);
  assert.ok(!afterApprove.some((e) => e.timing === 'timed' && e.start.startsWith('2026-12-20')));
  assert.ok(afterApprove.some((e) => e.id === keepMe.id));
  assert.ok(repo.events.get(onRestDay.id)!.deletedAt);
  const updated = repo.events.get(changed.id)!;
  assert.deepEqual(updated.timing === 'timed' && [updated.start, updated.end, updated.shiftCode, updated.title, updated.revision], ['2026-12-09T13:00:00Z', '2026-12-09T21:00:00Z', 'L', 'Late', 2]);
  assert.equal(updated.source?.type, 'rota-import');
  // Nothing outside Sam's work calendar was touched.
  assert.deepEqual(repo.events.get(EVENTS.familyDinner.id), EVENTS.familyDinner);

  // Undo: one inverse batch, everything back exactly as it was. The removed shift is restored
  // with its own ID (v0.2 `restore`), and the provenance the update added is cleared again.
  assert.deepEqual(receipt.inverse.operations.filter((o) => o.op === 'restore').map((o) => o.op === 'restore' && o.id), [onRestDay.id]);
  const u = await a.undo(receipt, repo, { operationId: op(2) });
  assert.ok(u.ok, JSON.stringify(!u.ok && u.error));
  assert.equal(repo.batches.length, 2);
  const strip = (e: CalendarEvent) => {
    const { revision: _r, updatedAt: _u, updatedBy: _b, ...rest } = e as CalendarEvent & Record<string, unknown>;
    return rest;
  };
  assert.deepEqual(strip(repo.events.get(changed.id)!), strip(changed));
  assert.deepEqual(strip(repo.events.get(onRestDay.id)!), strip(onRestDay));
  const sorted = (es: CalendarEvent[]) => es.map(strip).sort((x, y) => String(x.id).localeCompare(String(y.id)));
  assert.deepEqual(sorted(live(repo.events)), sorted(before.filter((e) => !e.deletedAt)));
});

test('undo is exact: fields an update added are cleared with null, and a marker turned into a shift comes back as the marker', async () => {
  const manual = shift(11, '2026-12-08', '09:00', '17:00', 'E', { title: 'Early' });
  delete (manual as unknown as Record<string, unknown>).shiftCode; // a manual entry without code, break or source
  const marker: CalendarEvent = { ...shift(12, '2026-12-09', '00:00', '01:00', 'OFF'), timing: 'all-day', startDate: '2026-12-09', endDate: '2026-12-10', kind: 'rest', title: 'OFF', shiftCode: 'OFF' } as unknown as CalendarEvent;
  delete (marker as unknown as Record<string, unknown>).start;
  delete (marker as unknown as Record<string, unknown>).end;
  const { a, repo, proposal } = await scenario([manual, marker]);
  const upd = new Map(proposal.updates.map((u) => [u.existing.id, u.proposed.draft]));
  assert.equal(upd.get(manual.id)?.shiftCode, 'E');
  assert.equal(upd.get(marker.id)?.timing, 'timed', 'the rest-day marker becomes the published shift');
  assert.ok(!proposal.possibleCancellations.some((c) => c.existing.id === marker.id), 'never a cancellation prompt');
  const r = await a.approve(proposal, none, repo, meta(21));
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  const asShift = repo.events.get(marker.id)!;
  assert.deepEqual(asShift.timing === 'timed' && [asShift.kind, asShift.shiftCode, asShift.start, asShift.end, asShift.breakMinutes], ['shift', 'L', '2026-12-09T13:00:00Z', '2026-12-09T21:00:00Z', 30]);
  const inv = r.value.inverse.operations.find((o) => o.op === 'update' && o.id === manual.id);
  assert.ok(inv && inv.op === 'update');
  assert.deepEqual([inv.patch.shiftCode, inv.patch.breakMinutes, inv.patch.source], [null, null, null]);
  const u = await a.undo(r.value, repo, { operationId: op(22) });
  assert.ok(u.ok, JSON.stringify(!u.ok && u.error));
  const strip = (e: CalendarEvent) => {
    const { revision: _r, updatedAt: _u, updatedBy: _b, ...rest } = e as CalendarEvent & Record<string, unknown>;
    return rest;
  };
  assert.deepEqual(strip(repo.events.get(manual.id)!), strip(manual));
  assert.deepEqual(strip(repo.events.get(marker.id)!), strip(marker));
});

test('SCENARIOS.duplicateImport: importing the same document twice yields only duplicates and no writes', async () => {
  assert.match(SCENARIOS.duplicateImport, /only duplicates and no writes/);
  const a = adapter();
  const repo = createFakeRepo();
  const first = await extractFixture(a, TWO_WEEK);
  const r1 = await a.approve(a.compare(first, []), none, repo, meta(1));
  assert.ok(r1.ok);
  const callsAfterFirst = repo.applyCalls;
  const second = await extractFixture(a, TWO_WEEK);
  assert.notEqual(second.batchId, first.batchId);
  assert.equal(second.sourceFingerprint, first.sourceFingerprint);
  const p2 = a.compare(second, live(repo.events));
  assert.equal(p2.duplicates.length, 14);
  assert.deepEqual([p2.additions.length, p2.updates.length, p2.possibleCancellations.length, p2.unresolvedDraftIds.length], [0, 0, 0, 0]);
  const r2 = await a.approve(p2, none, repo, meta(2));
  assert.ok(r2.ok);
  assert.deepEqual(r2.value.applied.operations, []);
  assert.deepEqual(r2.value.inverse.operations, []);
  assert.equal(repo.applyCalls, callsAfterFirst, 'no write was attempted');

  // An imported shift edited afterwards is still a duplicate of the same document (the edit is respected)...
  const night = live(repo.events).find((e) => e.shiftCode === 'N')!;
  repo.touch(night.id, { end: '2026-12-12T08:00:00Z' } as Partial<CalendarEvent>);
  const p3 = a.compare(await extractFixture(a, TWO_WEEK), live(repo.events));
  assert.equal(p3.updates.length, 0);
  // ...but a different document (new fingerprint) proposes restoring the rota time.
  const otherDoc = buildOcrDocument({ ...TWO_WEEK.spec, footer: ['Revised version'] });
  const p4 = a.compare(await extractDoc(a, otherDoc), live(repo.events));
  assert.deepEqual(p4.updates.map((u) => u.existing.id), [night.id]);
});

test('approve refuses any destination other than the approver\'s own work calendar', async () => {
  // Jamie approving Sam's import, or claiming to be Sam while signed in as Jamie.
  const { a, repo, proposal } = await scenario();
  repo.setUser(IDS.jamie);
  for (const m of [meta(1, IDS.jamie), meta(2, IDS.sam)]) {
    const r = await a.approve(proposal, none, repo, m);
    assert.ok(!r.ok && r.error.code === 'unauthorized');
  }
  repo.setUser(IDS.outsider);
  const out = await a.approve(proposal, none, repo, meta(3, IDS.outsider));
  assert.ok(!out.ok && out.error.code === 'unauthorized');
  assert.equal(repo.applyCalls, 0);

  // Into the family calendar or the partner's calendar, even when extracted that way.
  for (const calendarId of [IDS.family, IDS.jamieWork]) {
    const b2 = adapter();
    const r = await b2.extract({ kind: 'ocr', name: 'x', document: doc(TWO_WEEK) }, SAM_TEMPLATE, { calendarId, now: FIXTURE_NOW });
    assert.ok(r.ok);
    const repo2 = createFakeRepo();
    const res = await b2.approve(b2.compare(r.value, []), none, repo2, meta(4));
    assert.ok(!res.ok && res.error.code === 'unauthorized', calendarId);
    assert.equal(repo2.applyCalls, 0);
  }
});

test('approve rejects tampered proposals and decisions', async () => {
  const { a, repo, proposal } = await scenario([shift(3, '2026-12-10', '07:00', '15:00', 'E')]);
  const tamper = (f: (p: ImportProposal) => void) => {
    const p = structuredClone(proposal);
    f(p);
    return p;
  };
  const cases: [ImportProposal, ApprovalDecisions][] = [
    [tamper((p) => (p.additions[0]!.draft.calendarId = IDS.jamieWork)), none],
    [tamper((p) => (p.additions[0]!.draft = { ...p.additions[0]!.draft, id: fixtureId(0x9999) })), none],
    [tamper((p) => ((p.additions[0]!.draft as unknown as Record<string, unknown>).createdBy = IDS.jamie)), none],
    [tamper((p) => (p.possibleCancellations[0]!.existing = { ...EVENTS.familyDinner })), none],
    [proposal, { excluded: [], removeCancelled: [EVENTS.samEarly.id] }],
    [proposal, { excluded: [fixtureId(0x7777)], removeCancelled: [] }],
    [proposal, { excluded: 'all' as unknown as string[], removeCancelled: [] }],
  ];
  for (const [p, d] of cases) {
    const r = await a.approve(p, d, repo, meta(1));
    assert.ok(!r.ok && r.error.code === 'invalid', JSON.stringify(d));
  }
  const badMeta = await a.approve(proposal, none, repo, { operationId: 'x', approvedBy: IDS.sam, now: FIXTURE_NOW });
  assert.ok(!badMeta.ok && badMeta.error.code === 'invalid');
  assert.equal(repo.applyCalls, 0);
});

test('unresolved entries block approval until answered or left out; no deletion ever happens by default', async () => {
  const a = adapter();
  const existing = [shift(50, '2026-12-08', '07:00', '15:00', 'E'), shift(51, '2026-12-10', '09:00', '17:00', 'X'), EVENTS.familyDinner];
  const repo = createFakeRepo({ events: existing });
  const b = await extractFixture(a, PROMPT_INJECTION);
  const p = a.compare(b, existing);
  const blocked = await a.approve(p, none, repo, meta(1));
  assert.ok(!blocked.ok && blocked.error.code === 'invalid' && /need|needs/.test(blocked.error.message));
  assert.equal(repo.applyCalls, 0);
  const r = await a.approve(p, { excluded: p.unresolvedDraftIds, removeCancelled: [] }, repo, meta(2));
  assert.ok(r.ok);
  assert.ok(r.value.applied.operations.every((o) => o.op !== 'delete'));
  assert.ok(existing.every((e) => !repo.events.get(e.id)!.deletedAt), 'nothing deleted');
});

test('reviseDraft answers unresolved fields, after which the entry can be imported', async () => {
  const a: RotaImportAdapter = adapter();
  let b = await extractFixture(a, MISSING_TIMES);
  const tr = b.shifts[0]!;
  assert.deepEqual(tr.unresolved, ['start', 'end']);
  const r = a.reviseDraft(b, tr.draftId, { start: '09:00', end: '17:00' });
  assert.ok(r.ok);
  b = r.value;
  assert.deepEqual(b.shifts[0]!.unresolved, []);
  assert.equal(b.shifts[0]!.start.confidence, 1);
  assert.equal(b.shifts[0]!.start.note, 'Entered by you.');
  assert.ok(a.compare(b, []).additions.some((x) => x.draftId === tr.draftId));

  let u = await extractFixture(a, UNKNOWN_CODE);
  const xt = u.shifts.find((s) => s.kind === 'unknown')!;
  const fixed = a.reviseDraft(u, xt.draftId, { code: 'e' });
  assert.ok(fixed.ok);
  u = fixed.value;
  const s = u.shifts.find((x) => x.draftId === xt.draftId)!;
  assert.deepEqual([s.kind, s.code.value, s.start.value, s.end.value, s.breakMinutes.value, s.unresolved], ['shift', 'E', '07:00', '15:00', 30, []]);
  assert.ok(s.code.evidence?.text, 'the original reading stays visible');

  const d = await extractFixture(a, UNREADABLE_HEADER_DATE);
  const undated = d.shifts.find((x) => x.date.value === null)!;
  const dated = a.reviseDraft(d, undated.draftId, { date: '2026-12-09' });
  assert.ok(dated.ok && dated.value.shifts.find((x) => x.draftId === undated.draftId)!.unresolved.length === 0);

  for (const [id, changes] of [
    [xt.draftId, { code: 'ZZ' }],
    [xt.draftId, { start: '7am' }],
    [xt.draftId, { date: '2026-02-30' }],
    [xt.draftId, { breakMinutes: -5 }],
  ] as const) {
    const res = a.reviseDraft(u, id, changes);
    assert.ok(!res.ok && res.error.code === 'invalid', JSON.stringify(changes));
  }
  const missing = a.reviseDraft(u, fixtureId(0x1234), { code: 'E' });
  assert.ok(!missing.ok && missing.error.code === 'not_found');
});

test('approve surfaces a conflict when an event changed after comparison, and writes nothing', async () => {
  const changed = shift(2, '2026-12-09', '21:00', '07:30', 'N');
  const { a, repo, proposal } = await scenario([changed]);
  repo.touch(changed.id, { title: 'Edited on the other device' });
  const snapshot = JSON.stringify([...repo.events.values()]);
  const r = await a.approve(proposal, none, repo, meta(1));
  assert.ok(!r.ok && r.error.code === 'conflict');
  assert.equal(JSON.stringify([...repo.events.values()]), snapshot, 'atomic: nothing applied');
});

test('approve is idempotent when retried with the same operation ID', async () => {
  const { a, repo, proposal } = await scenario();
  const r1 = await a.approve(proposal, none, repo, meta(1));
  const count = repo.events.size;
  const r2 = await a.approve(proposal, none, repo, meta(1));
  assert.ok(r1.ok && r2.ok);
  assert.deepEqual(r2.value, r1.value);
  assert.equal(repo.events.size, count);
  assert.equal(repo.batches.length, 1);
});

test('undo reports conflicts when imported events changed since, and changes nothing', async () => {
  const { a, repo, proposal } = await scenario();
  const r = await a.approve(proposal, none, repo, meta(1));
  assert.ok(r.ok);
  const created = r.value.applied.operations.find((o) => o.op === 'create')!;
  const id = created.op === 'create' ? created.draft.id : '';
  repo.touch(id, { title: 'Swapped with a colleague' });
  const snapshot = JSON.stringify([...repo.events.values()]);
  const calls = repo.applyCalls;
  const u = await a.undo(r.value, repo, { operationId: op(9) });
  assert.ok(!u.ok && u.error.code === 'conflict');
  assert.deepEqual((u.error.current as { conflicts: unknown[] }).conflicts, [{ eventId: id, expectedRevision: 1, actualRevision: 2, deleted: false }]);
  assert.equal(repo.applyCalls, calls, 'inverse batch not sent');
  assert.equal(JSON.stringify([...repo.events.values()]), snapshot);
});

test('undo refuses tampered receipts and other users', async () => {
  const { a, repo, proposal } = await scenario();
  const r = await a.approve(proposal, none, repo, meta(1));
  assert.ok(r.ok);
  const tampered: ImportReceipt = structuredClone(r.value);
  tampered.inverse.operations.push({ op: 'delete', id: EVENTS.familyDinner.id, expectedRevision: 1 });
  const t = await a.undo(tampered, repo, { operationId: op(3) });
  assert.ok(!t.ok && t.error.code === 'invalid');
  const otherCal: ImportReceipt = { ...structuredClone(r.value), calendarId: IDS.jamieWork };
  const oc = await a.undo(otherCal, repo, { operationId: op(4) });
  assert.ok(!oc.ok && oc.error.code === 'unauthorized');
  repo.setUser(IDS.jamie);
  const j = await a.undo(r.value, repo, { operationId: op(5) });
  assert.ok(!j.ok && j.error.code === 'unauthorized');
});

test('diffPatch only touches changed fields; inversePatch restores the originals', () => {
  const existing = shift(60, '2026-12-09', '21:00', '07:30', 'N', { title: 'Night', breakMinutes: 45 });
  const draft = { ...shift(60, '2026-12-09', '13:00', '21:00', 'L', { title: 'Late', breakMinutes: 30 }) } as Record<string, unknown>;
  for (const k of ['householdId', 'revision', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt']) delete draft[k];
  const patch = diffPatch(existing, draft as never);
  assert.deepEqual(Object.keys(patch).sort(), ['breakMinutes', 'end', 'shiftCode', 'start', 'timing', 'title', 'zone']);
  assert.ok(!('source' in patch), 'no provenance added to an event that had none (it could not be removed on undo)');
  const inv = inversePatch(existing, patch);
  assert.deepEqual(inv, { timing: 'timed', start: existing.start, end: existing.end, zone: existing.zone, title: 'Night', shiftCode: 'N', breakMinutes: 45 });
});
