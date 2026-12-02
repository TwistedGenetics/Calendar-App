// Contract v0.3 adoption, rota data: FieldEvidence.source, ShiftCodeDef.aliases, leave that
// replaces work (only on explicit confirmation) and deleted-event retention on undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DraftBatch, FieldEvidence } from '@synclife/contracts';
import { buildOcrDocument } from '../fixtures/builder';
import { ALL_FIXTURES, doc, NIGHTS, SAM_TEMPLATE, TWO_WEEK } from '../fixtures/rotas';
import { reviseDraft } from '../src/index';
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
