import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDS } from '@synclife/contracts/fixtures';
import { parseEventDraft, type BatchOperation } from '@synclife/contracts';
import { planImport, recognitionFingerprint, rowIssues, rowStatus, sampleRecognition, type ImportContext, type Recognition } from '../../src/domain/rota';
import { demoAnchor } from '../../src/data/demo';
import { buildSeedEvents, createDemoWorld } from '../../src/data/seed';
import { canImportRota } from '../../src/domain/permissions';
import { DEFAULT_CALENDARS } from '../../src/data/demo';
import { sequentialUuids } from '../../src/domain/ids';
import { demoHouseholdIndex } from '../../src/model/household';
import { toViewEvents } from '../../src/model/mapping';
import { engine } from '../../src/services/engine';
import { createMockRepository, MockServer } from '../../src/adapters/mockRepository';

const events = toViewEvents(buildSeedEvents(NOW), demoHouseholdIndex(), NOW, engine);
const sample = () => sampleRecognition(demoAnchor(NOW), 'Sam', 'sample', true);
const uuid = sequentialUuids('e000');
const ctx = (batchId: string): ImportContext => ({
  calendarId: 'sam-work',
  calendarUuid: IDS.samWork,
  batchId,
  sourceFingerprint: recognitionFingerprint(sample()),
  zone: 'Europe/London',
  newId: uuid,
});
/** Answers the three planted questions in the sample (illegible end, unreadable code, cancellation). */
function answered(decision: 'keep' | 'remove'): Recognition {
  const rec = sample();
  rec.rows[8]!.end = { value: 15 * 60, confidence: 'high' };
  rec.rows[13]!.code = { value: 'N', confidence: 'high' };
  rec.rows[13]!.start = { value: 21 * 60, confidence: 'high' };
  rec.rows[13]!.end = { value: 7 * 60 + 30, confidence: 'high' };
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

test('sample rota vs Sam’s published rota: duplicates, a change, a cancellation and new shifts', () => {
  const { counts, issues } = summary(sample(), 'sam-work');
  // Rows 7-9 and 13 are new shifts; row 10 is annual leave; five rest days.
  assert.deepEqual(counts, { duplicate: 2, changed: 1, off: 5, cancelled: 1, new: 4, leave: 1 });
  assert.equal(issues, 3, 'cancellation decision + illegible end time + unreadable code');
});

test('unknown fields are never invented: unreadable cells stay null', () => {
  const rec = sample();
  assert.equal(rec.rows[13]!.code.value, null);
  assert.equal(rec.rows[13]!.start.value, null);
  assert.equal(rec.rows[8]!.end.value, null);
  assert.equal(rec.rows[8]!.source, 'E*');
});

test('absent shifts are only removed after an explicit "remove" decision', () => {
  const b1 = uuid();
  const keep = planImport(answered('keep'), events, ctx(b1));
  assert.equal(keep.counts.removed, 0);
  assert.equal(keep.deletes.length, 0, 'nothing is removed without a decision');
  assert.equal(keep.updates.length, 1, 'only the changed shift is replaced (updated in place)');

  const b2 = uuid();
  const remove = planImport(answered('remove'), events, ctx(b2));
  assert.equal(remove.counts.removed, 1);
  assert.equal(remove.counts.changed, 1);
  assert.equal(remove.counts.added, 5, '4 new shifts + 1 annual leave day');
  assert.equal(remove.deletes.length, 1);
  assert.ok(remove.creates.every((d) => d.calendarId === IDS.samWork && d.source?.type === 'rota-import' && d.source.importBatchId === b2));
  assert.ok(remove.creates.every((d) => parseEventDraft(d).ok), 'valid contract drafts');
  const update = remove.updates[0]!;
  assert.equal(update.existing.calendarId, 'sam-work');
  assert.equal(update.existing.revision, 1, 'sent as expectedRevision');
  assert.equal(update.patch.shiftCode, 'L');
  const night = remove.creates.find((d) => d.shiftCode === 'N' && d.timing === 'timed' && d.start.startsWith('2026-12-20'))!;
  assert.ok(night && night.timing === 'timed');
  assert.equal(night.end, '2026-12-21T07:30:00Z', 'night shift ends the next morning');
  const leave = remove.creates.find((d) => d.kind === 'leave')!;
  assert.deepEqual(leave.timing === 'all-day' && [leave.startDate, leave.endDate], ['2026-12-17', '2026-12-18']);
});

test('SCENARIOS.duplicateImport: importing the same rota twice yields only duplicates and no writes', async () => {
  const server = new MockServer(createDemoWorld(NOW));
  const repo = createMockRepository(server, IDS.sam, { newId: uuid });
  const plan = planImport(answered('remove'), events, ctx(uuid()));
  const operations: BatchOperation[] = [
    ...plan.creates.map((draft): BatchOperation => ({ op: 'create', draft })),
    ...plan.updates.map((u): BatchOperation => ({ op: 'update', id: u.existing.eventId, patch: u.patch, expectedRevision: u.existing.revision })),
    ...plan.deletes.map((e): BatchOperation => ({ op: 'delete', id: e.eventId, expectedRevision: e.revision })),
  ];
  const applied = await repo.applyBatch({ batchId: uuid(), operations }, { operationId: uuid() });
  assert.ok(applied.ok, 'imported as one batch');
  const pulled = await repo.pullChanges(null);
  assert.ok(pulled.ok);
  const after = toViewEvents(pulled.value.events, demoHouseholdIndex(IDS.sam), NOW, engine);
  const again = answered('remove');
  const statuses = again.rows.map((r) => rowStatus(r, after, 'sam-work'));
  assert.ok(statuses.every((st) => st === 'duplicate' || st === 'off'), statuses.join(','));
  const second = planImport(again, after, ctx(uuid()));
  assert.equal(second.creates.length + second.updates.length + second.deletes.length, 0, 'no writes the second time');
});

test('excluded rows are skipped and do not block import', () => {
  const rec = sample();
  for (const i of [5, 8, 13]) rec.rows[i]!.include = false;
  assert.equal(summary(rec, 'sam-work').issues, 0);
});

test('imports may only target the importing user’s own work calendar', () => {
  assert.equal(canImportRota(DEFAULT_CALENDARS['sam-work'], 'sam'), true);
  assert.equal(canImportRota(DEFAULT_CALENDARS['sam-work'], 'jamie'), false);
  assert.equal(canImportRota(DEFAULT_CALENDARS.family, 'jamie'), false);
});
