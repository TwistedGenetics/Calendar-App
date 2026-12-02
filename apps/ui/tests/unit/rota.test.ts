import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDS } from '@synclife/contracts/fixtures';
import { parseEventDraft, type BatchOperation } from '@synclife/contracts';
import {
  planImport,
  recognitionFingerprint,
  rowIssues,
  rowStatus,
  sampleRecognition,
  uncertainTime,
  type ImportContext,
  type Recognition,
} from '../../src/domain/rota';
import { demoAnchor, DEFAULT_CALENDARS } from '../../src/data/demo';
import { buildSeedEvents } from '../../src/data/seed';
import { canImportRota } from '../../src/domain/permissions';
import { dateKey } from '../../src/domain/dates';
import { sequentialUuids } from '../../src/domain/ids';
import { demoHouseholdIndex } from '../../src/model/household';
import { toViewEvents } from '../../src/model/mapping';
import { engine } from '../../src/services/engine';
import { createDemoConnection } from '../../src/services/demoConnection';

const events = toViewEvents(buildSeedEvents(NOW), demoHouseholdIndex(), NOW, engine);
const samSample = () => sampleRecognition(demoAnchor(NOW), 'sam', 'Sam', 'sample', true);
const jamieSample = () => sampleRecognition(demoAnchor(NOW), 'jamie', 'Jamie', 'sample', true);
const uuid = sequentialUuids('e000');
const ctx = (batchId: string, calendar: 'sam-work' | 'jamie-work' = 'sam-work'): ImportContext => ({
  calendarId: calendar,
  calendarUuid: calendar === 'sam-work' ? IDS.samWork : IDS.jamieWork,
  batchId,
  sourceFingerprint: recognitionFingerprint(calendar === 'sam-work' ? samSample() : jamieSample()),
  zone: 'Europe/London',
  newId: uuid,
  location: calendar === 'sam-work' ? 'Ward 7' : 'City Depot',
});
/** Answers the three planted questions in Sam's sample (illegible end, unreadable code, missing shift). */
function answered(decision: 'keep' | 'remove'): Recognition {
  const rec = samSample();
  rec.rows[8]!.end = { value: 16 * 60, confidence: 'high' };
  rec.rows[13]!.code = { value: 'N', confidence: 'high' };
  rec.rows[13]!.start = { value: 22 * 60, confidence: 'high' };
  rec.rows[13]!.end = { value: 6 * 60, confidence: 'high' };
  rec.rows[5]!.decision = decision;
  return rec;
}

function summary(rec: Recognition, calendarId: 'sam-work' | 'jamie-work') {
  const counts: Record<string, number> = {};
  let issues = 0;
  for (const row of rec.rows) {
    const s = rowStatus(row, events, calendarId);
    counts[s] = (counts[s] ?? 0) + 1;
    issues += rowIssues(row, s).length;
  }
  return { counts, issues };
}

test('Jamie’s sample is the mockup rota: w/c 7 Dec, five rows, Friday uncertain at 67%', () => {
  const rec = jamieSample();
  assert.equal(rec.title, 'Work Rota – w/c 7 Dec 2026');
  assert.deepEqual(
    rec.rows.map((r) => [dateKey(r.date), r.code.value]),
    [
      ['2026-12-07', 'D'],
      ['2026-12-08', 'N'],
      ['2026-12-09', 'N'],
      ['2026-12-10', 'OFF'],
      ['2026-12-11', 'D'],
    ],
  );
  assert.deepEqual(
    rec.rows.map((r) => rowStatus(r, events, 'jamie-work')),
    ['new', 'new', 'duplicate', 'off', 'changed'],
    'Wed 9 Dec night is already in the calendar; Fri 11 Dec changes Night -> Day',
  );
  assert.deepEqual(rec.rows.map(uncertainTime), [null, null, null, null, 67]);
  assert.equal(summary(rec, 'jamie-work').issues, 0, 'an uncertain time is flagged for checking but does not block');
  const plan = planImport(rec, events, ctx(uuid(), 'jamie-work'));
  assert.deepEqual(plan.counts, { added: 3, changed: 1, removed: 0, skipped: 1 });
  const off = plan.creates.find((d) => d.shiftCode === 'OFF')!;
  assert.deepEqual(off.timing === 'all-day' && [off.startDate, off.endDate, off.kind, off.title], ['2026-12-10', '2026-12-11', 'other', 'OFF']);
  assert.equal(plan.updates[0]!.patch.shiftCode, 'D');
  assert.ok(plan.creates.every((d) => d.calendarId === IDS.jamieWork && parseEventDraft(d).ok));
  assert.ok(plan.creates.filter((d) => d.timing === 'timed').every((d) => d.location === 'City Depot'));
});

test('Sam’s sample vs the published rota: a duplicate, a change, a missing shift and new shifts', () => {
  const { counts, issues } = summary(samSample(), 'sam-work');
  assert.deepEqual(counts, { off: 4, changed: 1, new: 6, cancelled: 1, duplicate: 1, leave: 1 });
  assert.equal(issues, 3, 'missing-shift decision + illegible end time + unreadable code');
});

test('unknown fields are never invented: unreadable cells stay null', () => {
  const rec = samSample();
  assert.equal(rec.rows[13]!.code.value, null);
  assert.equal(rec.rows[13]!.start.value, null);
  assert.equal(rec.rows[8]!.end.value, null);
  assert.equal(rec.rows[8]!.source, 'D*');
});

test('shifts missing from the new rota are only removed after an explicit "remove" decision', () => {
  const keep = planImport(answered('keep'), events, ctx(uuid()));
  assert.equal(keep.counts.removed, 0);
  assert.equal(keep.deletes.length, 0, 'nothing is removed without a decision');
  assert.equal(keep.updates.length, 1, 'only the changed shift is replaced (updated in place)');

  const b2 = uuid();
  const remove = planImport(answered('remove'), events, ctx(b2));
  assert.equal(remove.counts.removed, 1);
  assert.equal(remove.counts.changed, 1);
  assert.equal(remove.counts.added, 11, '6 new shifts + 4 rest days + 1 annual leave day');
  assert.equal(remove.deletes.length, 1);
  assert.equal(dateKey(remove.deletes[0]!.start), '2027-01-02');
  assert.ok(remove.creates.every((d) => d.calendarId === IDS.samWork && d.source?.type === 'rota-import' && d.source.importBatchId === b2));
  assert.ok(remove.creates.every((d) => parseEventDraft(d).ok), 'valid contract drafts');
  const update = remove.updates[0]!;
  assert.equal(update.existing.calendarId, 'sam-work');
  assert.equal(update.existing.revision, 1, 'sent as expectedRevision');
  assert.equal(update.patch.shiftCode, 'L');
  const night = remove.creates.find((d) => d.shiftCode === 'N' && d.timing === 'timed' && d.start.startsWith('2027-01-08'))!;
  assert.ok(night && night.timing === 'timed');
  assert.equal(night.end, '2027-01-09T06:00:00Z', 'night shift ends the next morning');
  const leave = remove.creates.find((d) => d.kind === 'leave')!;
  assert.deepEqual(leave.timing === 'all-day' && [leave.startDate, leave.endDate], ['2027-01-07', '2027-01-08']);
});

test('SCENARIOS.duplicateImport: importing the same rota twice yields only duplicates and no writes', async () => {
  const demo = createDemoConnection({ now: () => NOW, newId: sequentialUuids('e100') });
  assert.ok((await demo.demo.signInAsMember(IDS.sam)).ok);
  const opened = await demo.openRepository();
  assert.ok(opened.ok);
  if (!opened.ok) return;
  const repo = opened.value;
  const plan = planImport(answered('remove'), events, ctx(uuid()));
  const operations: BatchOperation[] = [
    ...plan.creates.map((draft): BatchOperation => ({ op: 'create', draft })),
    ...plan.updates.map((u): BatchOperation => ({ op: 'update', id: u.existing.eventId, patch: u.patch, expectedRevision: u.existing.revision })),
    ...plan.deletes.map((e): BatchOperation => ({ op: 'delete', id: e.eventId, expectedRevision: e.revision })),
  ];
  const applied = await repo.applyBatch({ batchId: uuid(), operations }, { operationId: uuid() });
  assert.ok(applied.ok, 'imported as one batch');
  const listed = await repo.listEvents({ window: { start: '2025-01-01T00:00:00Z', end: '2028-01-01T00:00:00Z' } });
  assert.ok(listed.ok);
  if (!listed.ok) return;
  const after = toViewEvents(listed.value, demoHouseholdIndex(IDS.sam), NOW, engine);
  const again = answered('remove');
  const statuses = again.rows.map((r) => rowStatus(r, after, 'sam-work'));
  assert.ok(statuses.every((st) => st === 'duplicate'), statuses.join(','));
  const second = planImport(again, after, ctx(uuid()));
  assert.equal(second.creates.length + second.updates.length + second.deletes.length, 0, 'no writes the second time');
});

test('excluded rows are skipped and do not block import', () => {
  const rec = samSample();
  for (const i of [5, 8, 13]) rec.rows[i]!.include = false;
  assert.equal(summary(rec, 'sam-work').issues, 0);
});

test('imports may only target the importing user’s own work calendar', () => {
  assert.equal(canImportRota(DEFAULT_CALENDARS['sam-work'], 'sam'), true);
  assert.equal(canImportRota(DEFAULT_CALENDARS['sam-work'], 'jamie'), false);
  assert.equal(canImportRota(DEFAULT_CALENDARS.family, 'jamie'), false);
});
