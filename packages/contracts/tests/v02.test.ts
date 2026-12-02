// Contract v0.2 additions (provisional, additive).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLEARABLE_EVENT_FIELDS,
  parseCalendarEvent,
  parseCalendarPatch,
  parseDraftBatch,
  parseEventDraft,
  parseEventPatch,
  parseEventQuery,
  parseRevisionedWriteMeta,
  parseWriteBatch,
  parseWriteMeta,
} from '@synclife/contracts';
import { EVENTS, FIXTURE_ZONE, IDS, MARKER_EVENTS, SCENARIOS, fixtureId } from '@synclife/contracts/fixtures';

test('patches: null clears clearable fields only; empty and unknown keys are rejected', () => {
  assert.ok(parseEventPatch({ location: null }).ok, SCENARIOS.clearOptionalField);
  for (const f of CLEARABLE_EVENT_FIELDS) assert.ok(parseEventPatch({ [f]: null }).ok, f);
  assert.ok(!parseEventPatch({ title: null }).ok, 'required field cannot be cleared');
  assert.ok(!parseEventPatch({}).ok, 'empty patch');
  assert.ok(!parseEventPatch({ calendarId: IDS.family }).ok, 'calendarId is not patchable');
  assert.ok(!parseEventPatch({ revision: 9 }).ok, 'server-managed field');
  assert.ok(!parseEventPatch({ role: 'owner' }).ok, 'unknown field');
  assert.ok(!parseEventPatch({ timing: 'timed', start: '2026-12-01T10:00:00Z' }).ok, 'timing change needs full timing');
  assert.ok(parseEventPatch({ timing: 'all-day', startDate: '2026-12-01', endDate: '2026-12-02' }).ok);
});

test('write metadata, batches (including restore) and queries are strictly validated', () => {
  assert.ok(parseWriteMeta({ operationId: fixtureId(0x5001) }).ok);
  assert.ok(!parseWriteMeta({ operationId: fixtureId(0x5001), role: 'admin' }).ok);
  assert.ok(parseRevisionedWriteMeta({ operationId: fixtureId(0x5001), expectedRevision: 2 }).ok);
  assert.ok(!parseRevisionedWriteMeta({ operationId: fixtureId(0x5001), expectedRevision: 0 }).ok);
  const draft = { id: fixtureId(0x5002), calendarId: IDS.family, title: 'x', kind: 'social', timing: 'timed', start: '2026-12-01T10:00:00Z', end: '2026-12-01T11:00:00Z', zone: FIXTURE_ZONE };
  const ok = parseWriteBatch({
    batchId: fixtureId(0x5003),
    operations: [
      { op: 'create', draft },
      { op: 'update', id: EVENTS.familyDinner.id, patch: { notes: null }, expectedRevision: 1 },
      { op: 'delete', id: EVENTS.samEarly.id, expectedRevision: 1 },
      { op: 'restore', id: EVENTS.deletedAppointment.id, expectedRevision: 2 },
    ],
  });
  assert.ok(ok.ok, JSON.stringify(!ok.ok && ok.error.issues));
  assert.ok(!parseWriteBatch({ batchId: fixtureId(0x5003), operations: [] }).ok, 'empty batch');
  const bad = parseWriteBatch({ batchId: fixtureId(0x5003), operations: [{ op: 'create', draft: { ...draft, createdBy: IDS.sam } }] });
  assert.ok(!bad.ok && bad.error.issues!.some((i) => i.path.startsWith('operations.0.draft')), 'nested draft errors carry their path');
  assert.ok(parseEventQuery({ window: { start: '2026-12-01T00:00:00Z', end: '2026-12-08T00:00:00Z' } }).ok);
  assert.ok(!parseEventQuery({ window: { start: '2026-12-08T00:00:00Z', end: '2026-12-01T00:00:00Z' } }).ok);
  assert.ok(parseCalendarPatch({ name: 'Sam Rota' }).ok);
  assert.ok(!parseCalendarPatch({ name: 'x', ownerId: IDS.jamie }).ok, 'ownership cannot be patched');
});

test('rota day markers use kind "rest" / "leave" and validate', () => {
  for (const e of Object.values(MARKER_EVENTS)) assert.ok(parseCalendarEvent(e).ok, e.title);
  assert.ok(parseEventDraft({ id: fixtureId(0x5004), calendarId: IDS.samWork, title: 'OFF', kind: 'rest', shiftCode: 'OFF', timing: 'all-day', startDate: '2026-12-21', endDate: '2026-12-22', zone: FIXTURE_ZONE }).ok);
});

test('draft batches accept the v0.2 context fields and the clock_change warning', () => {
  const batch = {
    batchId: fixtureId(0x5005),
    sourceFingerprint: 'sha256:0123456789abcdef',
    templateId: fixtureId(0x5006),
    ownerId: IDS.jamie,
    calendarId: IDS.jamieWork,
    personRow: { value: 'JAMIE', confidence: 0.97 },
    dateRange: { start: '2026-12-07', end: '2026-12-11' },
    zone: FIXTURE_ZONE,
    codes: [{ code: 'D', label: 'Day', kind: 'shift' }, { code: 'OFF', label: 'Off', kind: 'off' }],
    coveredDates: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'],
    shifts: [],
    warnings: [{ code: 'clock_change', message: 'The clocks change during this shift.' }],
    createdAt: '2026-12-01T10:30:00Z',
  };
  assert.ok(parseDraftBatch(batch).ok);
  assert.ok(!parseDraftBatch({ ...batch, zone: 'Nowhere/Land' }).ok);
});
