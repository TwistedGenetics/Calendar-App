// Contract v0.3 adoption, rota data: FieldEvidence.source, ShiftCodeDef.aliases, leave that
// replaces work (only on explicit confirmation) and deleted-event retention on undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDraftBatch } from '@synclife/contracts';
import type { DraftBatch, FieldEvidence, ImportReceipt } from '@synclife/contracts';
import { FIXTURE_NOW, fixtureId, IDS } from '@synclife/contracts/fixtures';
import { buildOcrDocument } from '../fixtures/builder';
import { ALL_FIXTURES, doc, NIGHTS, SAM_TEMPLATE, TWO_WEEK } from '../fixtures/rotas';
import { deletedEventDays, reviseDraft, suggestFromLegend, undoAvailableUntil, validateTemplate } from '../src/index';
import { createFakeRepo, type FakeRepo } from './helpers/fake-repo';
import { adapter, extractDoc, extractFixture } from './helpers/setup';

const fieldsOf = (b: DraftBatch) => b.shifts.flatMap((s) => [s.date, s.code, s.start, s.end, s.breakMinutes] as FieldEvidence<unknown>[]);

test('v0.3 FieldEvidence.source: every value says where it came from; empty fields say nothing', async () => {
  for (const f of ALL_FIXTURES) {
    const b = await extractFixture(adapter(), f);
    for (const field of [...fieldsOf(b), b.personRow]) {
      if (field.value === null) assert.equal(field.source, undefined, f.name);
      else assert.ok(['printed', 'template', 'inferred'].includes(field.source ?? ''), `${f.name}: ${JSON.stringify(field)}`);
    }
  }
  // Codes and dates read from the rota are printed; times and breaks filled from the template say so.
  const two = await extractFixture(adapter(), TWO_WEEK);
  const early = two.shifts.find((s) => s.code.value === 'E')!;
  assert.deepEqual([early.date.source, early.code.source, early.start.source, early.end.source, early.breakMinutes.source], ['printed', 'printed', 'template', 'template', 'template']);
  assert.equal(two.personRow.source, 'printed');
  // A code worked out from printed times alone is inferred; the times themselves are printed.
  const nights = await extractFixture(adapter(), NIGHTS);
  const guessed = nights.shifts.find((s) => s.code.source === 'inferred');
  assert.ok(guessed && guessed.start.source === 'printed' && /No code printed/.test(guessed.code.note ?? ''));
  // Dates worked out from a week-commencing line and weekdays are inferred.
  const wc = await extractDoc(
    adapter(),
    buildOcrDocument({
      title: ['Personal rota: Sam Roberts'],
      blocks: [{ header: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], headerLabel: 'Week', rows: [{ label: 'w/c 07/12/2026', cells: ['E', 'E', 'L', 'OFF', 'OFF', 'N', 'N'] }] }],
    }),
  );
  assert.ok(wc.shifts.length === 7 && wc.shifts.every((s) => s.date.source === 'inferred' && s.code.source === 'printed'));
  // Answers given in the review are the user's; times the template fills in on a code change are the template's.
  const unanswered = await extractDoc(adapter(), doc(TWO_WEEK));
  const target = unanswered.shifts.find((s) => s.code.value === 'OFF')!;
  const revised = reviseDraft(unanswered, SAM_TEMPLATE, target.draftId, { code: 'E' });
  assert.ok(revised.ok);
  const r = revised.value.shifts.find((s) => s.draftId === target.draftId)!;
  assert.deepEqual([r.code.source, r.start.source, r.end.source, r.breakMinutes.source, r.date.source], ['user', 'template', 'template', 'template', 'printed']);
  const cleared = reviseDraft(revised.value, SAM_TEMPLATE, target.draftId, { start: null, end: '16:00' });
  assert.ok(cleared.ok);
  const c = cleared.value.shifts.find((s) => s.draftId === target.draftId)!;
  assert.deepEqual([c.start.value, c.start.source, c.end.source], [null, undefined, 'user']);
});

const withAliases = (aliases: Record<string, string[]>) => ({ ...SAM_TEMPLATE, codes: SAM_TEMPLATE.codes.map((c) => (aliases[c.code] ? { ...c, aliases: aliases[c.code] } : { ...c })) });

test('v0.3 ShiftCodeDef.aliases: validated with the template (at most 10, 1-12 characters, unique, never a code)', () => {
  const okT = validateTemplate(withAliases({ TR: ['XT', 'T/R'], AL: ['A/L', 'HOL'] }));
  assert.ok(okT.ok, JSON.stringify(!okT.ok && okT.error));
  const bad = (aliases: Record<string, string[]>, message: RegExp) => {
    const r = validateTemplate(withAliases(aliases));
    assert.ok(!r.ok && r.error.issues!.some((i) => /aliases/.test(i.path) && message.test(i.message)), JSON.stringify(aliases));
  };
  bad({ TR: Array.from({ length: 11 }, (_, i) => `T${i}`) }, /at most 10/);
  bad({ TR: ['THIRTEENCHARS'] }, /1 to 12/);
  bad({ TR: ['  '] }, /1 to 12/);
  bad({ TR: [42 as unknown as string] }, /1 to 12/);
  bad({ TR: [' e '] }, /same as a code/);
  bad({ TR: ['al'] }, /same as a code/);
  bad({ TR: ['XT'], E: [' xt'] }, /Duplicate alias/);
  bad({ SL: ['A/L'] }, /reads the same as another code/);
  bad({ TR: ['X-T'], E: ['XT'] }, /reads the same/);
});

test('v0.3 ShiftCodeDef.aliases: matching uses aliases, events keep the canonical code', async () => {
  const template = withAliases({ TR: ['XT', 'T/R'], AL: ['A/L', 'HOL'], OFF: ['R'] });
  const spec = {
    title: ['Ward 7 Rota December 2026'],
    blocks: [{ weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], header: ['7', '8', '9', '10', '11', '12', '13'], rows: [{ label: 'SAM R.', cells: ['XT', 't/r', 'A/L', 'HOL', 'R', 'E', 'XT 09:00-17:00'] }] }],
  };
  const b = await extractDoc(adapter(), buildOcrDocument(spec), template);
  assert.deepEqual(
    b.shifts.map((s) => [s.code.value, s.kind, s.unresolved.length]),
    [['TR', 'shift', 2], ['TR', 'shift', 2], ['AL', 'leave', 0], ['AL', 'leave', 0], ['OFF', 'off', 0], ['E', 'shift', 0], ['TR', 'shift', 0]],
  );
  const viaAlias = b.shifts[0]!.code;
  assert.ok(viaAlias.source === 'printed' && viaAlias.confidence > 0.9 && /your alias for TR/.test(viaAlias.note ?? ''));
  assert.equal(b.shifts[5]!.code.note, undefined, 'a code printed as itself has no alias note');
  assert.deepEqual([b.shifts[6]!.start.value, b.shifts[6]!.end.value], ['09:00', '17:00']);
  // The codes snapshot carries the aliases and still passes the contract's checks.
  assert.deepEqual(b.codes!.find((c) => c.code === 'TR')!.aliases, ['XT', 'T/R']);
  assert.ok(parseDraftBatch(b).ok);
  // Without the aliases those cells are not in the template.
  const plain = await extractDoc(adapter(), buildOcrDocument(spec));
  assert.ok(plain.shifts.filter((s) => s.code.value === null).length >= 3);
  // The review screen accepts an alias for a code and stores the code itself.
  const r = reviseDraft(b, template, b.shifts[4]!.draftId, { code: 'hol' });
  assert.ok(r.ok && r.value.shifts[4]!.code.value === 'AL' && r.value.shifts[4]!.code.source === 'user');
  // Events created from the batch carry the canonical code.
  const proposal = adapter({ templates: [template] }).compare(b, []);
  const codes = proposal.additions.map((a) => (a.draft as { shiftCode?: string }).shiftCode).filter(Boolean);
  assert.ok(codes.length && codes.every((c) => ['TR', 'AL', 'OFF', 'E'].includes(c!)));
  // A rota key that lists an alias explains the code it belongs to (no duplicate code is suggested).
  const s = suggestFromLegend(template, [{ code: 'XT', label: 'Training', kind: 'shift', start: '09:00', end: '17:00', evidence: { bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, text: 'XT Training' }, confidence: 0.9 }]);
  assert.deepEqual(s.map((x) => [x.type, x.type === 'update-code' ? x.code : '']), [['update-code', 'TR']]);
});

// ---------- leave that replaces work (v0.3 event field, rota-004 decision) and retention (ADR-021)

const op = (n: number) => fixtureId(0xe300 + n);
const meta = (n: number) => ({ operationId: op(n), approvedBy: IDS.sam, now: FIXTURE_NOW });
/** Live events, every field but the bookkeeping ones (revision, updatedAt, updatedBy), in a stable order. */
const content = (repo: FakeRepo) =>
  JSON.stringify(
    [...repo.events.values()]
      .filter((e) => !e.deletedAt)
      .sort((x, y) => x.id.localeCompare(y.id))
      .map((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !['revision', 'updatedAt', 'updatedBy'].includes(k)).sort(([a], [b]) => a.localeCompare(b)))),
  );
const later = (days: number) => new Date(Date.parse(FIXTURE_NOW) + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function proposalFor(repo: FakeRepo, a = adapter()) {
  const batch = await extractFixture(a, TWO_WEEK);
  const listed = await repo.listEvents({ window: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' } });
  assert.ok(listed.ok);
  return { a, batch, proposal: a.compare(batch, listed.value) };
}

test('v0.3 leaveCoversWork: set only on the user\'s explicit confirmation, never inferred', async () => {
  // Without a confirmation, imported leave never says it replaces work.
  const plainRepo = createFakeRepo();
  const plain = await proposalFor(plainRepo);
  const leaveDrafts = plain.proposal.additions.filter((x) => x.draft.kind === 'leave');
  assert.equal(leaveDrafts.length, 2);
  assert.ok(plain.proposal.additions.every((x) => !('leaveCoversWork' in x.draft)), 'compare() never sets it');
  assert.ok((await plain.a.approve(plain.proposal, { excluded: [], removeCancelled: [] }, plainRepo, meta(1))).ok);
  assert.ok([...plainRepo.events.values()].every((e) => e.leaveCoversWork === undefined));

  // Confirmed for one leave day: that event only.
  const repo = createFakeRepo();
  const { a, proposal } = await proposalFor(repo);
  const [first, second] = proposal.additions.filter((x) => x.draft.kind === 'leave');
  const before = content(repo);
  const calls = repo.applyCalls;
  const shiftDraft = proposal.additions.find((x) => x.draft.kind === 'shift')!;
  for (const bad of [{ leaveCoversWork: [shiftDraft.draftId] }, { leaveCoversWork: [first!.draftId], excluded: [first!.draftId] }, { leaveCoversWork: 'all' as unknown as string[] }, { leaveCoversWork: [fixtureId(0x9999)] }]) {
    const r = await a.approve(proposal, { excluded: [], removeCancelled: [], ...bad }, repo, meta(2));
    assert.ok(!r.ok && r.error.code === 'invalid', JSON.stringify(bad));
  }
  assert.equal(repo.applyCalls, calls, 'refused decisions write nothing');
  const approved = await a.approve(proposal, { excluded: [], removeCancelled: [], leaveCoversWork: [first!.draftId] }, repo, meta(3));
  assert.ok(approved.ok, JSON.stringify(!approved.ok && approved.error));
  assert.equal(repo.events.get(first!.draft.id)!.leaveCoversWork, true);
  assert.equal(repo.events.get(second!.draft.id)!.leaveCoversWork, undefined);
  assert.ok([...repo.events.values()].filter((e) => e.kind !== 'leave').every((e) => e.leaveCoversWork === undefined));
  // A proposal that already carries the field (tampered, or from elsewhere) is refused.
  const tampered = structuredClone(proposal);
  (tampered.additions.find((x) => x.draft.kind === 'leave')!.draft as { leaveCoversWork?: boolean }).leaveCoversWork = true;
  const t = await a.approve(tampered, { excluded: [], removeCancelled: [] }, createFakeRepo(), meta(4));
  assert.ok(!t.ok && t.error.code === 'invalid');
  // Undo removes it with the event.
  assert.ok((await a.undo(approved.value, repo, { operationId: op(5) })).ok);
  assert.equal(content(repo), before);
});

test('v0.3 leaveCoversWork: confirming leave that is already in the calendar is an exact, undoable change', async () => {
  const repo = createFakeRepo();
  const first = await proposalFor(repo);
  assert.ok((await first.a.approve(first.proposal, { excluded: [], removeCancelled: [] }, repo, meta(10))).ok);
  const afterFirst = content(repo);
  // The same rota again: everything is a duplicate; the user now confirms one leave day.
  const again = await proposalFor(repo, adapter({ newId: () => fixtureId(0xb777) }));
  const dup = again.proposal.duplicates.find((x) => x.existing.kind === 'leave')!;
  assert.ok(dup);
  const r = await again.a.approve(again.proposal, { excluded: [], removeCancelled: [], leaveCoversWork: [dup.draftId] }, repo, meta(11));
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  assert.deepEqual(r.value.applied.operations, [{ op: 'update', id: dup.existing.id, patch: { leaveCoversWork: true }, expectedRevision: dup.existing.revision }]);
  assert.equal(repo.events.get(dup.existing.id)!.leaveCoversWork, true);
  const inverse = r.value.inverse.operations[0]!;
  assert.ok(inverse.op === 'update' && inverse.patch.leaveCoversWork === null);
  assert.ok((await again.a.undo(r.value, repo, { operationId: op(12) })).ok);
  const e = repo.events.get(dup.existing.id)!;
  assert.ok(!('leaveCoversWork' in e) && e.revision === dup.existing.revision + 2);
  assert.equal(content(repo), afterFirst, 'only revisions moved');
});

test('ADR-021 retention: undo of an import older than the retention period fails before any write (restore_expired)', async () => {
  for (const [retention, days] of [[undefined, 30], [{ deletedEventDays: 7 }, 7]] as const) {
    const repo = createFakeRepo(retention ? { retention } : {});
    const { a, proposal } = await proposalFor(repo);
    const cancel = proposal.possibleCancellations.map((c) => c.existing.id);
    const approved = await a.approve(proposal, { excluded: [], removeCancelled: cancel }, repo, meta(20));
    assert.ok(approved.ok);
    const receipt = approved.value;
    assert.equal(undoAvailableUntil(receipt, retention ? { retention } : null), later(days));
    const afterImport = content(repo);
    const calls = repo.applyCalls;
    const expired = await a.undo(receipt, repo, { operationId: op(21), now: later(days + 0.01) });
    assert.ok(!expired.ok && expired.error.code === 'not_found' && expired.error.reason === 'restore_expired', JSON.stringify(!expired.ok && expired.error));
    assert.match(expired.error.message, new RegExp(`more than ${days} days old`));
    assert.equal(repo.applyCalls, calls, 'nothing was sent to the repository');
    assert.equal(content(repo), afterImport);
    // The adapter's clock is used when undo() is given no time; an explicit time wins.
    const lateAdapter = adapter({ now: () => later(days + 1) });
    const viaClock = await lateAdapter.undo(receipt, repo, { operationId: op(22) });
    assert.ok(!viaClock.ok && viaClock.error.reason === 'restore_expired');
    const inTime = await lateAdapter.undo(receipt, repo, { operationId: op(23), now: later(days - 0.01) });
    assert.ok(inTime.ok, JSON.stringify(!inTime.ok && inTime.error));
  }
  assert.equal(deletedEventDays({ retention: { deletedEventDays: 0 } }), 30, 'a nonsensical period falls back to the ADR-021 default');
  const r = await adapter().undo({} as ImportReceipt, createFakeRepo(), { operationId: op(30), now: 'yesterday' });
  assert.ok(!r.ok && r.error.code === 'invalid');
});
