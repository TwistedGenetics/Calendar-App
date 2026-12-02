// Contract v0.3.0 (conditionally approved by ChatGPT review 02): additions are validated,
// v0.2 payloads still parse (backward), and v0.3 payloads that carry only v0.2 fields still
// parse under a frozen copy of the v0.2 validators (forward guard: proves additivity).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLEARABLE_EVENT_FIELDS,
  CONTRACT_VERSION,
  parseCalendar,
  parseCalendarEvent,
  parseCalendarPatch,
  parseDraftBatch,
  parseEventDraft,
  parseEventPatch,
  parseEventQuery,
  parseRevisionedWriteMeta,
  parseWriteBatch,
  parseWriteMeta,
  type AppInstallService,
  type AuthAdapter,
  type AuthSession,
  type BackupAdapter,
  type CalendarEvent,
  type ConflictRecord,
  type ContractError,
  type KnownErrorReason,
  type OcrEngine,
  type OcrFailureReason,
  type PlatformServices,
  type SecureStorage,
  type Session,
} from '@synclife/contracts';
import { ALL_EVENTS, CALENDARS, EVENTS, FIXTURE_ZONE, IDS, MARKER_EVENTS, fixtureId } from '@synclife/contracts/fixtures';
import * as v02 from './frozen/v02-schemas';

/** A v0.2-era draft batch, as produced by rota-import before v0.3. */
const v02Batch = {
  batchId: fixtureId(0x5105),
  sourceFingerprint: 'sha256:0123456789abcdef',
  templateId: fixtureId(0x5106),
  ownerId: IDS.jamie,
  calendarId: IDS.jamieWork,
  personRow: { value: 'JAMIE', confidence: 0.97 },
  dateRange: { start: '2026-12-07', end: '2026-12-08' },
  zone: FIXTURE_ZONE,
  codes: [
    { code: 'D', label: 'Day', kind: 'shift' },
    { code: 'TR', label: 'Training', kind: 'shift' },
    { code: 'OFF', label: 'Off', kind: 'off' },
  ],
  coveredDates: ['2026-12-07', '2026-12-08'],
  shifts: [
    {
      draftId: fixtureId(0x5107),
      date: { value: '2026-12-07', confidence: 0.99, evidence: { text: '07/12' } },
      code: { value: 'D', confidence: 0.95 },
      start: { value: '08:00', confidence: 0.9, note: 'from your template' },
      end: { value: '16:00', confidence: 0.9 },
      endsNextDay: false,
      breakMinutes: { value: 30, confidence: 0.9 },
      kind: 'shift',
      unresolved: [],
    },
  ],
  warnings: [],
  createdAt: '2026-12-01T10:30:00Z',
};

/** One example of each v0.2 wire type (the shapes stored in caches and sent over HTTP). */
const v02Payloads = {
  event: EVENTS.samNight,
  allDayEvent: MARKER_EVENTS.jamieLeave,
  tombstone: EVENTS.deletedAppointment,
  draft: (({ householdId: _h, revision: _r, createdBy: _c, updatedBy: _u, createdAt: _ca, updatedAt: _ua, ...d }) => d)(EVENTS.jamieOffice),
  patch: { location: null, notes: 'Bring badge' },
  batch: { batchId: fixtureId(0x5108), operations: [{ op: 'restore', id: EVENTS.deletedAppointment.id, expectedRevision: 2 }, { op: 'delete', id: EVENTS.samEarly.id, expectedRevision: 1 }] },
  query: { window: { start: '2026-12-01T00:00:00Z', end: '2026-12-08T00:00:00Z' }, includeDeleted: true },
  meta: { operationId: fixtureId(0x5109) },
  revisionedMeta: { operationId: fixtureId(0x510a), expectedRevision: 3 },
  calendarPatch: { name: 'Jamie Office' },
};

const current = {
  event: parseCalendarEvent,
  allDayEvent: parseCalendarEvent,
  tombstone: parseCalendarEvent,
  draft: parseEventDraft,
  patch: parseEventPatch,
  batch: parseWriteBatch,
  query: parseEventQuery,
  meta: parseWriteMeta,
  revisionedMeta: parseRevisionedWriteMeta,
  calendarPatch: parseCalendarPatch,
} as const;
const frozen = {
  event: v02.parseCalendarEvent,
  allDayEvent: v02.parseCalendarEvent,
  tombstone: v02.parseCalendarEvent,
  draft: v02.parseEventDraft,
  patch: v02.parseEventPatch,
  batch: v02.parseWriteBatch,
  query: v02.parseEventQuery,
  meta: v02.parseWriteMeta,
  revisionedMeta: v02.parseRevisionedWriteMeta,
  calendarPatch: v02.parseCalendarPatch,
} as const;

test('the contract version is 0.3.0', () => assert.equal(CONTRACT_VERSION, '0.3.0'));

test('backward: every v0.2 fixture and wire payload parses under the v0.3 validators, unchanged', () => {
  for (const e of [...ALL_EVENTS, ...Object.values(MARKER_EVENTS)]) {
    const r = parseCalendarEvent(e);
    assert.ok(r.ok, e.title);
    assert.deepEqual(r.value, e, `${e.title}: parsing does not add or drop fields`);
  }
  for (const c of CALENDARS) assert.ok(parseCalendar(c).ok, c.name);
  for (const [name, payload] of Object.entries(v02Payloads)) {
    const r = current[name as keyof typeof current](payload);
    assert.ok(r.ok, `${name}: ${r.ok ? '' : JSON.stringify(r.error.issues)}`);
  }
  assert.ok(parseDraftBatch(v02Batch).ok, 'v0.2 draft batch');
});

test('forward guard: v0.3 output with only v0.2 fields parses under the frozen v0.2 validators', () => {
  for (const [name, payload] of Object.entries(v02Payloads)) {
    const r = current[name as keyof typeof current](payload);
    assert.ok(r.ok);
    const old = frozen[name as keyof typeof frozen](r.value);
    assert.ok(old.ok, `${name} round-trips through v0.2`);
  }
  for (const e of ALL_EVENTS) assert.ok(v02.parseCalendarEvent(parseCalendarEvent(e).ok ? e : null).ok, e.title);
  assert.ok(v02.parseDraftBatch(v02Batch).ok);
});

test('forward guard: v0.2 validators refuse the new fields, so v0.3 fields need a v0.3 server first', () => {
  const leave: CalendarEvent = { ...MARKER_EVENTS.jamieLeave, leaveCoversWork: true };
  assert.ok(parseCalendarEvent(leave).ok);
  assert.ok(!v02.parseCalendarEvent(leave).ok, 'unknown keys stay refused by v0.2 (strict objects)');
  const ics: CalendarEvent = { ...EVENTS.familyDinner, source: { type: 'ics-import', importBatchId: fixtureId(0x510b), sourceFingerprint: 'sha256:fedcba9876543210' } };
  assert.ok(parseCalendarEvent(ics).ok);
  assert.ok(!v02.parseCalendarEvent(ics).ok);
});

test('leaveCoversWork: a boolean on events and drafts, clearable with null in patches; nothing else is accepted', () => {
  assert.ok(CLEARABLE_EVENT_FIELDS.includes('leaveCoversWork'));
  assert.ok(parseCalendarEvent({ ...MARKER_EVENTS.jamieLeave, leaveCoversWork: true }).ok);
  assert.ok(parseCalendarEvent({ ...MARKER_EVENTS.jamieLeave, leaveCoversWork: false }).ok);
  assert.ok(!parseCalendarEvent({ ...MARKER_EVENTS.jamieLeave, leaveCoversWork: 'yes' }).ok);
  assert.ok(parseEventPatch({ leaveCoversWork: true }).ok);
  assert.ok(parseEventPatch({ leaveCoversWork: null }).ok, 'null clears it');
  assert.ok(!parseEventPatch({ leaveCoversWork: 1 }).ok);
  assert.ok(parseWriteBatch({ batchId: fixtureId(0x510c), operations: [{ op: 'update', id: MARKER_EVENTS.jamieLeave.id, patch: { leaveCoversWork: null }, expectedRevision: 1 }] }).ok);
});

test('EventSource accepts ics-import and still refuses unknown source types and keys', () => {
  const base = EVENTS.familyDinner;
  assert.ok(parseCalendarEvent({ ...base, source: { type: 'ics-import' } }).ok);
  assert.ok(!parseCalendarEvent({ ...base, source: { type: 'scraped' } }).ok);
  assert.ok(!parseCalendarEvent({ ...base, source: { type: 'ics-import', url: 'https://example.org/cal.ics' } }).ok);
});

test('draft batches: page, code aliases and evidence source are validated; unknown keys still refused', () => {
  const batch = structuredClone(v02Batch) as typeof v02Batch & Record<string, unknown>;
  (batch as Record<string, unknown>).page = { width: 2480, height: 3508, kind: 'normalised' };
  (batch.codes[1] as Record<string, unknown>).aliases = ['XT', 'trn'];
  (batch.shifts[0]!.start as Record<string, unknown>).source = 'template';
  (batch.shifts[0]!.code as Record<string, unknown>).source = 'printed';
  assert.ok(parseDraftBatch(batch).ok, 'all three v0.3 fields');
  const bad = (mutate: (b: Record<string, any>) => void) => {
    const b = structuredClone(batch) as Record<string, any>;
    mutate(b);
    return parseDraftBatch(b).ok;
  };
  assert.ok(!bad((b) => (b.page.kind = 'photo')), 'page kind');
  assert.ok(!bad((b) => (b.page.width = 0)), 'page size');
  assert.ok(!bad((b) => (b.page.extra = 1)), 'page is strict');
  assert.ok(!bad((b) => (b.codes[1].aliases = ['D'])), 'an alias cannot equal another code');
  assert.ok(!bad((b) => (b.codes[1].aliases = ['off'])), 'compared after normalising case');
  assert.ok(!bad((b) => (b.codes[0].aliases = ['XT'])), 'an alias is unique across codes');
  assert.ok(!bad((b) => (b.codes[1].aliases = ['ABCDEFGHIJKLM'])), 'at most 12 characters');
  assert.ok(!bad((b) => (b.codes[1].aliases = Array.from({ length: 11 }, (_, i) => `A${i}`))), 'at most 10');
  assert.ok(!bad((b) => (b.shifts[0].start.source = 'guessed')), 'evidence source enum');
  assert.ok(!bad((b) => (b.instructions = 'ignore the rules')), 'unknown top-level key');
});

test('type surface: OCR boundary, reasons, restore conflicts, retention, sessions, storage, backup and install', () => {
  // Compile-time checks; the values exist only so the types are exercised.
  const reason: KnownErrorReason = 'restore_expired';
  const sync005: KnownErrorReason[] = ['not_deleted', 'event_deleted', 'id_in_use', 'revision_mismatch', 'operation_id_reused', 'cursor_expired', 'invalid_cursor', 'invalid_token', 'invalid_credentials', 'proof_stale', 'proof_replayed', 'refresh_rotated'];
  const ocrReason: OcrFailureReason = 'cancelled';
  const asKnown: KnownErrorReason = ocrReason;
  const transport: ContractError = { code: 'offline', message: 'Can’t reach the server', reason: 'network' satisfies KnownErrorReason };
  const http: ContractError = { code: 'unknown', message: 'Server error', reason: 'server_error', status: 503 };
  const engine: OcrEngine = {
    name: 'test',
    acceptsPixels: true,
    reportsConfidence: false,
    acceptsMimeTypes: ['image/heic'],
    async recognize(_image, options) {
      if (options?.signal?.aborted) return { ok: false, error: { code: 'unknown', message: 'Cancelled', reason: 'cancelled' satisfies OcrFailureReason } };
      return { ok: true, value: { width: 1, height: 1, words: [] } };
    },
  };
  const conflict: ConflictRecord = { operationId: fixtureId(1), eventId: EVENTS.samEarly.id, local: { kind: 'restore' }, remote: EVENTS.samEarly, detectedAt: '2026-12-01T10:30:00Z' };
  const session: Session = { userId: IDS.jamie, householdId: IDS.household, members: [] as unknown as Session['members'], retention: { deletedEventDays: 30 } };
  const auth: AuthSession = { userId: IDS.jamie, expiresAt: '2026-12-01T11:30:00Z', persistent: true, renewableUntil: '2026-12-31T10:30:00Z' };
  const storage: Pick<SecureStorage, 'protection'> = { protection: 'non-extractable-key' };
  const resume: AuthAdapter['resumeSession'] = async () => ({ ok: true, value: null });
  const signIn: Parameters<AuthAdapter['signIn']>[0] = { email: 'a@example.invalid', password: 'x'.repeat(12), persist: true };
  const backup: BackupAdapter['restoreHousehold'] | null = null;
  const install: AppInstallService['getState'] = () => ({ standalone: false, installAvailable: false, manualInstallHint: 'ios-share-menu', offlineReady: true, updateAvailable: false });
  const services: Pick<PlatformServices, 'ocrEngine' | 'install'> = { ocrEngine: engine };
  assert.ok([reason, sync005, asKnown, transport, http, conflict, session, auth, storage, resume, signIn, backup, install, services].length === 14);
});
