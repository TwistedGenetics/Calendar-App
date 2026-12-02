// Contract v0.3 adoption, rota data: FieldEvidence.source, ShiftCodeDef.aliases, leave that
// replaces work (only on explicit confirmation) and deleted-event retention on undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDraftBatch } from '@synclife/contracts';
import type { DraftBatch, FieldEvidence } from '@synclife/contracts';
import { buildOcrDocument } from '../fixtures/builder';
import { ALL_FIXTURES, doc, NIGHTS, SAM_TEMPLATE, TWO_WEEK } from '../fixtures/rotas';
import { reviseDraft, suggestFromLegend, validateTemplate } from '../src/index';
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
