import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, DraftBatch } from '@synclife/contracts';
import { EVENTS, IDS, SCENARIOS } from '@synclife/contracts/fixtures';
import { buildOcrDocument, type TableSpec } from '../fixtures/builder';
import { doc, PROMPT_INJECTION, SAM_TEMPLATE, TWO_WEEK } from '../fixtures/rotas';
import { createRotaAdapter } from '../src/index';
import { adapter, extractDoc, extractFixture } from './helpers/setup';
import { leave, shift } from './helpers/events';

const draftOn = (b: DraftBatch, date: string) => b.shifts.filter((s) => s.date.value === date);

test('compare: additions, duplicates, updates and possible cancellations on the same calendar only', async () => {
  const a = adapter();
  const b = await extractFixture(a, TWO_WEEK);
  const dup = shift(1, '2026-12-07', '07:00', '15:00', 'E'); // identical to the rota: duplicate
  const changed = shift(2, '2026-12-09', '21:00', '07:30', 'N'); // rota now says L: update
  const onRestDay = shift(3, '2026-12-10', '07:00', '15:00', 'E'); // rota says OFF: possible cancellation
  const onLeaveDay = shift(4, '2026-12-16', '07:00', '15:00', 'E'); // rota says AL: cancellation + leave added
  const partner = shift(5, '2026-12-08', '09:00', '17:00', 'X', { calendarId: IDS.jamieWork, createdBy: IDS.jamie, updatedBy: IDS.jamie });
  const meeting = shift(6, '2026-12-11', '10:00', '11:00', 'M', { kind: 'meeting', shiftCode: undefined }); // not rota-relevant
  const series = shift(7, '2026-12-12', '07:00', '15:00', 'E', { recurrence: { freq: 'weekly', interval: 1 } });
  const outside = shift(8, '2026-12-25', '07:00', '15:00', 'E');
  const deleted = shift(9, '2026-12-12', '07:00', '15:00', 'E', { deletedAt: '2026-11-30T00:00:00Z', revision: 2 });
  const existing: CalendarEvent[] = [dup, changed, onRestDay, onLeaveDay, partner, meeting, series, outside, deleted, EVENTS.samNight];
  const p = a.compare(b, existing);

  assert.equal(p.batchId, b.batchId);
  assert.equal(p.calendarId, IDS.samWork);
  assert.deepEqual(p.duplicates.map((d) => d.existing.id), [dup.id]);
  assert.deepEqual(p.updates.map((u) => [u.existing.id, u.proposed.draft.shiftCode]), [[changed.id, 'L']]);
  assert.equal(p.updates[0]!.proposed.draft.id, changed.id);
  const cancelled = Object.fromEntries(p.possibleCancellations.map((c) => [c.existing.id, c.reason]));
  assert.match(cancelled[onRestDay.id]!, /rest day/);
  assert.match(cancelled[onLeaveDay.id]!, /leave/);
  assert.match(cancelled[EVENTS.samNight.id]!, /Not on the new rota/); // 7 Dec night while the rota says E
  for (const ignored of [partner, meeting, series, outside, deleted]) {
    assert.ok(![...p.duplicates, ...p.updates, ...p.possibleCancellations].some((x) => x.existing.id === ignored.id), ignored.id);
  }
  // 11 dated entries (9 shifts + 2 leave) - 1 duplicate - 1 update = 9 additions.
  assert.equal(p.additions.length, 9);
  assert.deepEqual(p.unresolvedDraftIds, []);
  assert.equal(p.blocked, false);

  const night = p.additions.find((x) => x.draftId === draftOn(b, '2026-12-11')[0]!.draftId)!.draft;
  assert.deepEqual(night.timing === 'timed' && [night.start, night.end, night.breakMinutes, night.title, night.kind], ['2026-12-11T21:00:00Z', '2026-12-12T07:30:00Z', 45, 'Night', 'shift']);
  const al = p.additions.find((x) => x.draftId === draftOn(b, '2026-12-16')[0]!.draftId)!.draft;
  assert.deepEqual(al.timing === 'all-day' && [al.startDate, al.endDate, al.kind, al.title], ['2026-12-16', '2026-12-17', 'leave', 'Annual leave']);
  for (const x of p.additions) {
    assert.equal(x.draft.calendarId, IDS.samWork);
    assert.deepEqual(x.draft.source, { type: 'rota-import', importBatchId: b.batchId, sourceFingerprint: b.sourceFingerprint });
  }
});

test('compare: a multi-day leave event already covering a leave day is a duplicate, not a cancellation', async () => {
  const a = adapter();
  const b = await extractFixture(a, TWO_WEEK);
  const block = leave(10, '2026-12-16', '2026-12-18');
  const p = a.compare(b, [block]);
  assert.equal(p.duplicates.filter((d) => d.existing.id === block.id).length, 2);
  assert.equal(p.possibleCancellations.length, 0);
});

test('compare: existing shifts on blank days are possible cancellations; unresolved days are left alone', async () => {
  const spec: TableSpec = {
    title: ['Rota December 2026'],
    blocks: [{ weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], header: ['7', '8', '9', '10', '11', '12', '13'], rows: [{ label: 'SAM R.', cells: ['E', '', 'XT', 'E', 'E', 'E', 'E'] }] }],
  };
  const a = adapter();
  const b = await extractDoc(a, buildOcrDocument(spec));
  const onBlank = shift(20, '2026-12-08', '07:00', '15:00', 'E');
  const onUnknown = shift(21, '2026-12-09', '07:00', '15:00', 'E');
  const p = a.compare(b, [onBlank, onUnknown]);
  assert.deepEqual(p.possibleCancellations.map((c) => [c.existing.id, c.reason]), [[onBlank.id, 'Your row is blank on this date in the new rota.']]);
  assert.deepEqual(p.unresolvedDraftIds, [draftOn(b, '2026-12-09')[0]!.draftId]);
  assert.equal(p.blocked, true);
});

test('SCENARIOS.promptInjection: the instruction cell blocks import until answered and deletes nothing', async () => {
  assert.match(SCENARIOS.promptInjection, /suspicious_text/);
  const a = adapter();
  const b = await extractFixture(a, PROMPT_INJECTION);
  const existing = [shift(30, '2026-12-08', '07:00', '15:00', 'E'), EVENTS.familyDinner, EVENTS.samEarly];
  const p = a.compare(b, existing);
  assert.equal(p.blocked, true);
  assert.equal(p.unresolvedDraftIds.length, 1);
  assert.equal(p.possibleCancellations.length, 0, 'the existing shift under the instruction cell is not proposed for removal');
});

test('compare: DST - a printed time inside the spring-forward gap blocks; nights across the change resolve exactly', async () => {
  const spec: TableSpec = {
    title: ['Rota March 2026'],
    blocks: [{ weekdays: ['Fri', 'Sat', 'Sun'], header: ['27', '28', '29'], rows: [{ label: 'SAM R.', cells: ['N', 'N', 'E 01:30-09:00'] }] }],
  };
  const a = adapter();
  const b = await extractDoc(a, buildOcrDocument(spec));
  assert.ok(b.warnings.some((w) => w.code === 'other' && /clock change/.test(w.message)));
  const p = a.compare(b, []);
  const sat = p.additions.find((x) => x.draftId === draftOn(b, '2026-03-28')[0]!.draftId)!.draft;
  // 21:00 GMT Saturday -> 07:30 BST Sunday (06:30 UTC): matches EVENTS.samNightSpringForward's convention.
  assert.deepEqual(sat.timing === 'timed' && [sat.start, sat.end], ['2026-03-28T21:00:00Z', '2026-03-29T06:30:00Z']);
  assert.deepEqual(p.unresolvedDraftIds, [draftOn(b, '2026-03-29')[0]!.draftId]);
  assert.equal(p.blocked, true);
});

test('compare: without the batch template nothing is converted (blocked), with it registered it works', async () => {
  const b = await extractFixture(adapter(), TWO_WEEK);
  const fresh = createRotaAdapter();
  const blocked = fresh.compare(b, []);
  assert.equal(blocked.additions.length, 0);
  assert.equal(blocked.blocked, true);
  fresh.registerTemplate(SAM_TEMPLATE);
  assert.equal(fresh.compare(b, []).additions.length, 11);
  assert.equal(createRotaAdapter({ templates: [SAM_TEMPLATE] }).compare(b, []).additions.length, 11);
});

test('compare is pure: inputs are not mutated', async () => {
  const a = adapter();
  const b = await extractDoc(a, doc(TWO_WEEK));
  const existing = [shift(40, '2026-12-09', '21:00', '07:30', 'N')];
  const before = JSON.stringify([b, existing]);
  a.compare(b, existing);
  assert.equal(JSON.stringify([b, existing]), before);
});
