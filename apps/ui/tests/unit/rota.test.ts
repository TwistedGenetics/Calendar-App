// Rota review on the REAL @synclife/rota-import pipeline: the synthetic sample OCR
// documents go through extract -> reviseDraft -> compare; the review rows, counts,
// decisions and rest-day markers are the UI's presentation of the result.
import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDS } from '@synclife/contracts/fixtures';
import { parseEventDraft, type ApprovalDecisions, type CalendarEvent, type DraftBatch, type ImportProposal, type RotaTemplate } from '@synclife/contracts';
import { approvalDecisions, emptyChoices, fromTemplate, importCounts, planRestMarkers, problemNote, reviewRows, summaryText, uncertainTime, type RowChoices } from '../../src/domain/rota';
import { DEFAULT_CALENDARS } from '../../src/data/demo';
import { buildSeedEvents } from '../../src/data/seed';
import { sampleRota } from '../../src/data/sampleRota';
import { canImportRota } from '../../src/domain/permissions';
import { sequentialUuids } from '../../src/domain/ids';
import { createUiRotaAdapter, findOcrEngine, registerOcrEngine, templateFor } from '../../src/services/rota';

const existing: CalendarEvent[] = buildSeedEvents(NOW);
const uuid = sequentialUuids('e000');
const at = NOW.toISOString().replace('.000Z', 'Z');

async function read(who: 'jamie' | 'sam') {
  const { adapter } = createUiRotaAdapter();
  const userId = who === 'jamie' ? IDS.jamie : IDS.sam;
  const name = who === 'jamie' ? 'Jamie' : 'Sam';
  const sample = sampleRota(NOW, who === 'jamie' ? 'first' : 'second', name);
  const template = templateFor(userId, name, 'Europe/London');
  const r = await adapter.extract({ kind: 'ocr', name: 'sample', document: sample.document }, template, { calendarId: who === 'jamie' ? IDS.jamieWork : IDS.samWork, now: at });
  assert.ok(r.ok, r.ok ? '' : r.error.message);
  return { adapter, batch: (r as { ok: true; value: DraftBatch }).value, template, sample };
}

const view = (adapter: Awaited<ReturnType<typeof read>>['adapter'], batch: DraftBatch, choices: RowChoices = emptyChoices(), events = existing) => {
  const proposal = adapter.compare(batch, events);
  return { proposal, rows: reviewRows(batch, proposal, events, choices) };
};

test('Jamie’s sample through the real pipeline: w/c 7 Dec, five rows, Friday’s printed times at 67%', async () => {
  const { adapter, batch, sample } = await read('jamie');
  assert.equal(sample.title, 'Work Rota – w/c 7 Dec 2026');
  assert.equal(batch.personRow.value, 'Jamie');
  assert.deepEqual(batch.dateRange, { start: '2026-12-07', end: '2026-12-11' });
  assert.deepEqual(batch.warnings, []);
  const { proposal, rows } = view(adapter, batch);
  assert.deepEqual(
    rows.map((r) => [r.kind, r.code.value, r.status]),
    [
      ['shift', 'D', 'new'],
      ['shift', 'N', 'new'],
      ['shift', 'N', 'duplicate'],
      ['off', 'OFF', 'off'],
      ['shift', 'D', 'changed'],
    ],
    'Wed 9 Dec night is already in the calendar; Fri 11 Dec changes Night -> Day',
  );
  assert.deepEqual(rows.map(uncertainTime), [null, null, null, null, 67]);
  assert.equal(rows[4]!.code.confidence, 'high', 'the code was clear, only the times were hard to read');
  assert.equal(rows[4]!.start.note, undefined, '"Printed on the rota." is provenance, not a problem');
  assert.equal(rows.reduce((n, r) => n + r.issues.length, 0), 0, 'an uncertain time is flagged for checking but does not block');
  const counts = importCounts(rows, proposal);
  assert.equal(summaryText(counts), 'This will add 2 shifts, mark 1 rest day, change 1 shift. 1 shift is already in your calendar.', 'the approved Review Shifts wording');
  assert.deepEqual([counts.added, counts.changed, counts.removed, counts.skipped], [3, 1, 0, 1]);
  assert.deepEqual(planRestMarkers(batch, rows, (await read('jamie')).template, uuid, proposal), { creates: [], deletes: [] }, 'rota-import proposes the marker itself');
  const restAdds = proposal.additions.map((a) => a.draft).filter((d) => d.kind === 'rest');
  assert.equal(restAdds.length, 1);
  const off = restAdds[0]!;
  assert.deepEqual(off.timing === 'all-day' && [off.startDate, off.endDate, off.kind, off.title, off.shiftCode], ['2026-12-10', '2026-12-11', 'rest', 'OFF', 'OFF']);
  assert.ok(parseEventDraft(off).ok && off.calendarId === IDS.jamieWork && off.source?.importBatchId === batch.batchId);
  assert.equal(proposal.updates[0]!.proposed.draft.shiftCode, 'D');
});

test('Sam’s sample vs the published rota: a duplicate, a change, a missing shift, new shifts and three questions', async () => {
  const { adapter, batch } = await read('sam');
  assert.equal(batch.personRow.value, 'SAM R.', 'found by the template alias among other staff rows');
  assert.ok(batch.warnings.some((w) => w.code === 'year_rollover'));
  const { rows } = view(adapter, batch);
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  assert.deepEqual(counts, { off: 4, changed: 1, new: 6, cancelled: 1, duplicate: 1, leave: 1 });
  assert.deepEqual(
    rows.flatMap((r) => r.issues),
    ['Not on the new rota: choose keep or remove.', 'End time missing.', 'Shift code missing.'],
  );
  assert.equal(rows[4]!.code.confidence, 'medium', 'smudged code at 70%');
  assert.match(rows[4]!.code.note!, /70% confidence/);
  assert.equal(uncertainTime(rows[4]!), null, 'template times follow the code; no separate uncertain-time card');
});

test('unknown fields are never invented: the unreadable cell and the illegible end time stay null until answered', async () => {
  const { adapter, batch } = await read('sam');
  const { rows } = view(adapter, batch);
  assert.equal(rows[13]!.code.value, null);
  assert.equal(rows[13]!.start.value, null);
  assert.equal(rows[8]!.end.value, null);
  assert.equal(rows[8]!.start.value, 8 * 60, 'the legible start is kept');
  assert.match(rows[13]!.code.note!, /Too unclear to read/);
  // Answers go through rota-import's reviseDraft.
  let b = batch;
  for (const [i, change] of [
    [8, { end: '16:00' }],
    [13, { code: 'N' }],
  ] as const) {
    const r = adapter.reviseDraft(b, b.shifts[i]!.draftId, change);
    assert.ok(r.ok);
    b = (r as { ok: true; value: DraftBatch }).value;
  }
  const after = view(adapter, b).rows;
  assert.deepEqual([after[13]!.code.value, after[13]!.start.value, after[13]!.end.value], ['N', 22 * 60, 6 * 60], 'times from the template once the code is chosen');
  assert.deepEqual(after.flatMap((r) => r.issues), ['Not on the new rota: choose keep or remove.']);
});

test('shifts missing from the new rota are only removed after an explicit "remove" decision', async () => {
  const { adapter, batch, template } = await read('sam');
  const answered = (() => {
    let b = batch;
    for (const [i, change] of [
      [8, { end: '16:00' }],
      [13, { code: 'N' }],
    ] as const) b = (adapter.reviseDraft(b, b.shifts[i]!.draftId, change) as { ok: true; value: DraftBatch }).value;
    return b;
  })();
  const missing = answered.shifts[5]!.draftId;
  const keep = view(adapter, answered, { excluded: new Set(), decisions: new Map([[missing, 'keep']]) });
  assert.deepEqual(approvalDecisions(keep.rows, keep.proposal).removeCancelled, [], 'nothing is removed without a decision');
  assert.equal(planRestMarkers(answered, keep.rows, template, uuid, keep.proposal).creates.length, 0, 'the proposal carries the markers');
  assert.equal(restMarkersWritten(keep.proposal, approvalDecisions(keep.rows, keep.proposal)), 4, 'no rest-day marker over a kept shift');
  const remove = view(adapter, answered, { excluded: new Set(), decisions: new Map([[missing, 'remove']]) });
  const decisions = approvalDecisions(remove.rows, remove.proposal);
  assert.equal(decisions.removeCancelled.length, 1);
  const removed = existing.find((e) => e.id === decisions.removeCancelled[0])!;
  assert.equal(removed.timing === 'timed' && removed.start.slice(0, 10), '2027-01-02');
  const counts = importCounts(remove.rows, remove.proposal);
  assert.deepEqual([counts.added, counts.changed, counts.removed], [11, 1, 1], '6 new shifts + 4 rest days + 1 leave day; Tue 29 Dec changed; Sat 2 Jan removed');
  assert.equal(restMarkersWritten(remove.proposal, decisions), 5, 'the removed day is marked OFF');
  const night = remove.proposal.additions.find((a) => a.draft.timing === 'timed' && a.draft.start.startsWith('2027-01-08'))!.draft;
  assert.equal(night.timing === 'timed' && night.end, '2027-01-09T06:00:00Z', 'night shift ends the next morning');
  assert.ok(remove.proposal.additions.every((a) => a.draft.calendarId === IDS.samWork && a.draft.source?.type === 'rota-import'));
});

test('excluded rows are skipped, do not block import and are passed to approve()', async () => {
  const { adapter, batch } = await read('sam');
  const excluded = new Set([5, 8, 13].map((i) => batch.shifts[i]!.draftId));
  const { rows, proposal } = view(adapter, batch, { excluded, decisions: new Map() });
  assert.equal(rows.reduce((n, r) => n + r.issues.length, 0), 0);
  assert.deepEqual(
    approvalDecisions(rows, proposal).excluded.sort(),
    [5, 8, 13].map((i) => batch.shifts[i]!.draftId).sort(),
    'all three are listed by the proposal (row 5 is a rest day, which rota-import now proposes as a marker)',
  );
});

test('pipeline notes: provenance is not shown, problems are', () => {
  assert.equal(problemNote('Printed on the rota.'), undefined);
  assert.equal(problemNote('From your template for D.'), undefined);
  assert.equal(problemNote('Printed on the rota. Low recognition confidence; check against the source.'), 'Low recognition confidence; check against the source.');
});

test('photos are read only by a registered on-device OCR engine; without one there is none', () => {
  assert.equal(findOcrEngine(), null);
  const engine = { name: 'test-engine', recognize: async () => ({ ok: false as const, error: { code: 'unknown' as const, message: 'x' } }) };
  registerOcrEngine(engine);
  try {
    assert.equal(findOcrEngine(), engine);
    assert.equal(createUiRotaAdapter().engine?.name, 'test-engine');
  } finally {
    registerOcrEngine(null);
  }
  const platformEngine = { kind: 'web', ocrEngine: engine } as never;
  assert.equal(findOcrEngine(platformEngine), engine, 'or offered by the platform services');
});

test('the template belongs to the user: stable ID, own codes, name aliases', () => {
  const t: RotaTemplate = templateFor(IDS.sam, 'Sam', 'Europe/London');
  assert.equal(t.id, templateFor(IDS.sam, 'Sam', 'Europe/London').id);
  assert.notEqual(t.id, templateFor(IDS.jamie, 'Jamie', 'Europe/London').id);
  assert.deepEqual(t.personAliases, ['Sam', 'Sam R.']);
  assert.deepEqual(t.codes.map((c) => c.code), ['D', 'L', 'N', 'OFF', 'AL']);
  assert.deepEqual(t.codes.find((c) => c.code === 'N'), { code: 'N', label: 'Night Shift', kind: 'shift', start: '22:00', end: '06:00', breakMinutes: 45 });
});

test('imports may only target the importing user’s own work calendar', () => {
  assert.equal(canImportRota(DEFAULT_CALENDARS['sam-work'], 'sam'), true);
  assert.equal(canImportRota(DEFAULT_CALENDARS['sam-work'], 'jamie'), false);
  assert.equal(canImportRota(DEFAULT_CALENDARS.family, 'jamie'), false);
});

/** Rest-day markers approve() would write: proposed rest additions the user did not exclude. */
function restMarkersWritten(proposal: ImportProposal, decisions: ApprovalDecisions): number {
  const excluded = new Set(decisions.excluded);
  return proposal.additions.filter((a) => a.draft.kind === 'rest' && !excluded.has(a.draftId)).length;
}

test('v0.3 FieldEvidence.source decides whether a time came from the template; the note is not parsed when source is set', async () => {
  const ev = (over: object) => ({ value: '08:00', confidence: 0.8, ...over }) as Parameters<typeof fromTemplate>[0];
  assert.equal(fromTemplate(ev({ source: 'template' })), true);
  assert.equal(fromTemplate(ev({ source: 'printed', note: 'From your template for D.' })), false, 'source wins over the note');
  assert.equal(fromTemplate(ev({ source: 'user' })), false);
  assert.equal(fromTemplate(ev({ note: 'From your template for D.' })), true, 'v0.2 batches without source: the note is still read');
  assert.equal(fromTemplate(ev({})), false);
  // In the review: a template time at medium confidence is not flagged on its own; a printed one is.
  const { adapter, batch } = await read('jamie');
  const shift = batch.shifts[0]!;
  const tweak = (source: 'template' | 'printed'): DraftBatch => ({
    ...batch,
    shifts: [{ ...shift, start: { ...shift.start, confidence: 0.7, source }, end: { ...shift.end, confidence: 0.7, source } }, ...batch.shifts.slice(1)],
  });
  assert.equal(view(adapter, tweak('template')).rows[0]!.start.confidence, 'high');
  assert.equal(view(adapter, tweak('printed')).rows[0]!.start.confidence, 'medium');
});

// ---------------------------------------------------------------- rota-004: leave that replaces work

test('rota-004: all-day leave asks whether it replaces the shifts that day, No by default; only an explicit Yes reaches approve()', async () => {
  const { adapter, batch } = await read('sam');
  const { rows, proposal } = view(adapter, batch);
  const al = rows.find((r) => r.status === 'leave')!;
  assert.equal(al.code.value, 'AL');
  assert.deepEqual(rows.map((r) => r.coversWork).filter((c) => c !== null), [false], 'offered on the one all-day leave row only, off by default');
  assert.ok(!('leaveCoversWork' in approvalDecisions(rows, proposal)), 'nothing is written unless the owner says so');

  const yes = view(adapter, batch, { ...emptyChoices(), coversWork: new Set([al.id]) });
  assert.equal(yes.rows.find((r) => r.id === al.id)!.coversWork, true);
  assert.deepEqual(approvalDecisions(yes.rows, yes.proposal).leaveCoversWork, [al.id]);
  const counts = importCounts(yes.rows, yes.proposal);
  assert.deepEqual([counts.coversWork, counts.coversWorkOnly], [1, 0]);
  assert.match(summaryText(counts), /add 1 leave day.*\. 1 leave day will replace your shifts\./);

  // Leaving the day out of the import drops the confirmation with it.
  const out = view(adapter, batch, { ...emptyChoices(), excluded: new Set([al.id]), coversWork: new Set([al.id]) });
  assert.ok(!('leaveCoversWork' in approvalDecisions(out.rows, out.proposal)));
});

test('rota-004: leave already in the calendar: confirming writes only that (a change, not "unchanged"); an earlier confirmation is shown and never cleared', async () => {
  const { adapter, batch } = await read('sam');
  const first = view(adapter, batch);
  const al = first.proposal.additions.find((a) => a.draft.kind === 'leave')!.draft;
  const stored = (extra: Partial<CalendarEvent>): CalendarEvent =>
    ({ ...al, id: 'f0000000-0000-4000-8000-000000000001', householdId: IDS.household, revision: 1, createdBy: IDS.sam, updatedBy: IDS.sam, createdAt: at, updatedAt: at, ...extra }) as CalendarEvent;

  const plain = view(adapter, batch, emptyChoices(), [...existing, stored({})]);
  const dup = plain.rows.find((r) => r.code.value === 'AL')!;
  assert.deepEqual([dup.status, dup.coversWork], ['duplicate', false]);
  const before = importCounts(plain.rows, plain.proposal);
  const yes = view(adapter, batch, { ...emptyChoices(), coversWork: new Set([dup.id]) }, [...existing, stored({})]);
  const after = importCounts(yes.rows, yes.proposal);
  assert.deepEqual([after.changed - before.changed, before.duplicates - after.duplicates, after.coversWorkOnly], [1, 1, 1], 'counted as a change');
  assert.deepEqual(approvalDecisions(yes.rows, yes.proposal).leaveCoversWork, [dup.id]);
  assert.ok(summaryText(after).includes('1 leave day will replace your shifts.'));

  const confirmed = view(adapter, batch, { ...emptyChoices(), coversWork: new Set([dup.id]) }, [...existing, stored({ leaveCoversWork: true })]);
  assert.equal(confirmed.rows.find((r) => r.id === dup.id)!.coversWork, 'already');
  assert.ok(!('leaveCoversWork' in approvalDecisions(confirmed.rows, confirmed.proposal)), 'nothing to write');
});
