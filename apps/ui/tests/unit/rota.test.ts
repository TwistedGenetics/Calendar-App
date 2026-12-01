import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport, rowIssues, rowStatus, sampleRecognition, type Recognition } from '../../src/domain/rota';
import { buildDemoEvents, demoAnchor } from '../../src/data/demo';
import { canImportRota } from '../../src/domain/permissions';
import { DEFAULT_CALENDARS } from '../../src/data/demo';

const events = buildDemoEvents(NOW);
const sample = () => sampleRecognition(demoAnchor(NOW), 'Sam', 'sample', true);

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
  const rec = sample();
  rec.rows[8]!.end = { value: 15 * 60, confidence: 'high' };
  rec.rows[13]!.code = { value: 'N', confidence: 'high' };
  rec.rows[13]!.start = { value: 21 * 60, confidence: 'high' };
  rec.rows[13]!.end = { value: 7 * 60 + 30, confidence: 'high' };

  rec.rows[5]!.decision = 'keep';
  const keep = planImport(rec, events, 'sam-work', 'sam', 'b1');
  assert.equal(keep.counts.removed, 0);
  assert.equal(keep.remove.length, 1, 'only the changed shift is replaced');

  rec.rows[5]!.decision = 'remove';
  const remove = planImport(rec, events, 'sam-work', 'sam', 'b2');
  assert.equal(remove.counts.removed, 1);
  assert.equal(remove.counts.changed, 1);
  assert.equal(remove.counts.added, 5, '4 new shifts + 1 annual leave day');
  assert.ok(remove.add.every((e) => e.calendarId === 'sam-work' && e.importBatchId === 'b2'));
  const night = remove.add.find((e) => e.shiftCode === 'N' && e.start.getDate() === 20)!;
  assert.equal(night.end.getDate(), 21, 'night shift ends the next morning');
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
