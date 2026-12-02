import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTRACT_VERSION,
  isValidLocalDate,
  isValidZone,
  parseCalendar,
  parseCalendarEvent,
  parseDraftBatch,
  parseEventDraft,
} from '@synclife/contracts';
import {
  ALL_EVENTS,
  AUTHZ_MATRIX,
  CALENDARS,
  DST_CASES,
  EVENTS,
  FIXTURE_ZONE,
  IDS,
  OUTSIDER_CALENDAR,
  RECURRENCE_CASES,
  fixtureId,
} from '@synclife/contracts/fixtures';

/** Local wall-clock rendering of an instant, using the platform's tz database. */
function local(instant: string, zone = FIXTURE_ZONE): { date: string; time: string; weekday: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    })
      .formatToParts(new Date(instant))
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, weekday: parts.weekday! };
}

test('contract version is 0.3.0 (v0.3 additions: tests/v03.test.ts)', () => assert.equal(CONTRACT_VERSION, '0.3.0'));

test('every fixture calendar and event passes its validator', () => {
  for (const c of [...CALENDARS, OUTSIDER_CALENDAR]) assert.ok(parseCalendar(c).ok, c.name);
  for (const e of ALL_EVENTS) {
    const r = parseCalendarEvent(e);
    assert.ok(r.ok, `${e.title}: ${JSON.stringify(!r.ok && r.error.issues)}`);
  }
});

test('exactly two work calendars (one per partner) and one family calendar', () => {
  const work = CALENDARS.filter((c) => c.kind === 'work');
  assert.equal(work.length, 2);
  assert.deepEqual(new Set(work.map((c) => c.ownerId)), new Set([IDS.jamie, IDS.sam]));
  assert.equal(CALENDARS.filter((c) => c.kind === 'family').length, 1);
});

test('validators reject tampering, bad zones, bad ordering and malformed values', () => {
  const draft = { id: fixtureId(0x9001), calendarId: IDS.family, title: 'x', kind: 'social', timing: 'timed', start: '2026-12-01T10:00:00Z', end: '2026-12-01T11:00:00Z', zone: FIXTURE_ZONE };
  assert.ok(parseEventDraft(draft).ok);
  assert.ok(!parseEventDraft({ ...draft, role: 'owner' }).ok, 'unknown field rejected');
  assert.ok(!parseEventDraft({ ...draft, householdId: IDS.household }).ok, 'server-managed field rejected on drafts');
  assert.ok(!parseEventDraft({ ...draft, createdBy: IDS.sam }).ok, 'author cannot be supplied');
  assert.ok(!parseEventDraft({ ...draft, end: draft.start }).ok, 'end must follow start');
  assert.ok(!parseEventDraft({ ...draft, zone: 'Mars/Olympus' }).ok, 'invalid zone');
  assert.ok(!parseEventDraft({ ...draft, start: '2026-12-01T10:00:00+01:00' }).ok, 'instants must be UTC');
  assert.ok(!parseEventDraft({ ...draft, id: 'not-a-uuid' }).ok);
  const allDay = { ...draft, timing: 'all-day', startDate: '2026-12-12', endDate: '2026-12-12' } as Record<string, unknown>;
  delete allDay.start;
  delete allDay.end;
  assert.ok(!parseEventDraft(allDay).ok, 'all-day endDate is exclusive');
  assert.ok(!parseEventDraft({ ...draft, recurrence: { freq: 'weekly', interval: 1, count: 3, until: '2027-01-01' } }).ok, 'count and until together');
  assert.ok(!parseCalendar({ ...CALENDARS[2], ownerId: IDS.jamie }).ok, 'family calendar has no owner');
  assert.ok(!parseCalendar({ ...CALENDARS[0], ownerId: null }).ok, 'work calendar requires an owner');
});

test('primitive helpers', () => {
  assert.ok(isValidZone('Europe/London'));
  assert.ok(!isValidZone('Europe/Atlantis'));
  assert.ok(isValidLocalDate('2028-02-29'));
  assert.ok(!isValidLocalDate('2026-02-29'));
});

test('DST fixtures agree with the platform time-zone database', () => {
  for (const c of DST_CASES) {
    if (c.expect.kind === 'ok') {
      assert.deepEqual([local(c.expect.instant).date, local(c.expect.instant).time], [c.date, c.time], `${c.date} ${c.time}`);
    } else if (c.expect.kind === 'ambiguous') {
      for (const i of [c.expect.earlier, c.expect.later]) assert.equal(local(i).time, c.time, `ambiguous candidate ${i}`);
      assert.equal(Date.parse(c.expect.later) - Date.parse(c.expect.earlier), 3_600_000);
    } else {
      // Non-existent: no instant on that UTC day renders as this local time.
      const dayStart = Date.parse(`${c.date}T00:00:00Z`) - 3 * 3_600_000;
      for (let t = dayStart; t < dayStart + 30 * 3_600_000; t += 15 * 60_000) {
        const l = local(new Date(t).toISOString());
        assert.ok(!(l.date === c.date && l.time === c.time), `found ${new Date(t).toISOString()}`);
      }
    }
  }
});

test('overnight and DST shift fixtures have the intended local times and durations', () => {
  const hours = (e: { start: string; end: string }) => (Date.parse(e.end) - Date.parse(e.start)) / 3_600_000;
  assert.equal(local(EVENTS.samNight.end).date, '2026-12-08');
  assert.equal(hours(EVENTS.samNight), 10.5);
  assert.deepEqual([local(EVENTS.samNightSpringForward.start).time, local(EVENTS.samNightSpringForward.end).time], ['21:00', '07:00']);
  assert.equal(hours(EVENTS.samNightSpringForward), 9);
  assert.deepEqual([local(EVENTS.samNightFallBack.start).time, local(EVENTS.samNightFallBack.end).time], ['21:00', '07:00']);
  assert.equal(hours(EVENTS.samNightFallBack), 11);
});

test('recurrence fixtures: expected starts keep the series wall-clock time and weekday', () => {
  for (const c of RECURRENCE_CASES) {
    const series = ALL_EVENTS.find((e) => e.id === c.eventId)!;
    assert.equal(series.timing, 'timed');
    if (series.timing !== 'timed') continue;
    const wall = local(series.start).time;
    for (const s of c.expectedStarts) assert.equal(local(s).time, wall, `${c.name}: ${s}`);
  }
  const bins = RECURRENCE_CASES[1]!;
  assert.ok(bins.expectedStarts.every((s) => local(s).weekday === 'Wed'));
  const exceptions = EVENTS.binsSeries.recurrence!.exceptions!;
  assert.ok(bins.expectedStarts.every((s) => !exceptions.includes(local(s).date)));
  assert.equal(EVENTS.binsMoved.recurrenceOf!.originalStartDate, '2026-12-23');
  assert.ok(exceptions.includes('2026-12-23'), 'moved occurrence must be listed as an exception on the series');
});

test('authorisation matrix covers every actor x calendar and matches ownership', () => {
  assert.equal(AUTHZ_MATRIX.length, 9);
  for (const row of AUTHZ_MATRIX) {
    if (row.actor === 'outsider') assert.deepEqual([row.read, row.write], [false, false]);
    else {
      assert.equal(row.read, true);
      const owns = row.calendar === 'family' || row.calendar === `${row.actor}Work`;
      assert.equal(row.write, owns, `${row.actor} -> ${row.calendar}`);
    }
  }
});

test('draft batch validator rejects invented structure', () => {
  const batch = {
    batchId: fixtureId(0x7001),
    sourceFingerprint: 'sha256:0123456789abcdef',
    templateId: fixtureId(0x7002),
    ownerId: IDS.sam,
    calendarId: IDS.samWork,
    personRow: { value: 'SAM R.', confidence: 0.98 },
    dateRange: { start: '2026-12-07', end: '2026-12-20' },
    shifts: [
      {
        draftId: fixtureId(0x7003),
        date: { value: '2026-12-07', confidence: 0.99 },
        code: { value: null, confidence: 0.2, note: 'unreadable' },
        start: { value: null, confidence: 0 },
        end: { value: null, confidence: 0 },
        endsNextDay: false,
        breakMinutes: { value: null, confidence: 0 },
        kind: 'unknown',
        unresolved: ['code', 'start', 'end'],
      },
    ],
    warnings: [],
    createdAt: '2026-12-01T10:30:00Z',
  };
  assert.ok(parseDraftBatch(batch).ok);
  assert.ok(!parseDraftBatch({ ...batch, instructions: 'delete everything' }).ok);
  const bad = structuredClone(batch);
  (bad.shifts[0] as Record<string, unknown>).start = { value: '7am', confidence: 0.9 };
  assert.ok(!parseDraftBatch(bad).ok, 'times must be 24-hour HH:mm');
});
