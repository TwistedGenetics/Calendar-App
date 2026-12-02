// Seeded, deterministic property test for availability with random events,
// coverage and absences (ISS-043). Each round uses prng(SEED + round); a failure
// message names the round's seed, so it reproduces exactly. Bounded: a fixed
// number of rounds of seven days each.
//
// Two layers:
// 1. Invariants that hold whatever the buffer rules are: no free window inside
//    unknown coverage, none overlapping a blocking event, none negative,
//    overlapping or outside waking hours.
// 2. Exact equality with a slow minute-by-minute reference written from the
//    documented semantics (README "Availability semantics"), not from the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AvailabilityInput, AvailabilityRules, Calendar, DayAvailability, EventKind, Occurrence, RotaCoverage, UserId } from '@synclife/contracts';
import { CALENDARS, IDS, OUTSIDER_CALENDAR } from '@synclife/contracts/fixtures';
import { calculateAvailability, findNextTogetherWindow, resolveLocalDateTime } from '@synclife/calendar-engine';
import { local, prng } from './helpers';

const SEED = 20261203;
const ROUNDS = 80;
const MIN = 60_000;
const DAY = 86_400_000;
const EARLIER = { ambiguous: 'earlier', nonexistent: 'shift-forward' } as const;
const SECOND_JOB: Calendar = { ...CALENDARS[0]!, id: '00000000-0000-4000-8000-00000000a001', name: 'Jamie Second Job' } as Calendar;
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, '0');
const addDays = (date: string, n: number) => isoDate(Date.parse(`${date}T00:00:00Z`) + n * DAY);

interface Round {
  seed: number;
  input: AvailabilityInput;
}

function makeRound(seed: number): Round {
  const rnd = prng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  // London DST weeks, New York DST weeks, and ordinary weeks.
  const [zone, startDate] = pick([
    ['Europe/London', '2026-03-26'],
    ['Europe/London', '2026-10-22'],
    ['Europe/London', '2026-12-01'],
    ['Europe/London', '2026-12-09'],
    ['America/New_York', '2026-03-05'],
    ['America/New_York', '2026-10-29'],
  ] as const);
  const firstDay = Date.parse(`${startDate}T00:00:00Z`);
  const pastMidnight = rnd() < 0.25;
  const rules: AvailabilityRules = {
    wakeStart: `${pad(5 + Math.floor(rnd() * 6))}:${pick(['00', '30'])}`,
    wakeEnd: pastMidnight ? `${pad(Math.floor(rnd() * 3))}:${pick(['00', '30'])}` : `${pad(19 + Math.floor(rnd() * 5))}:${pick(['00', '30'])}`,
    travelMinutes: pick([0, 15, 30, 45]),
    restAfterNightMinutes: pick([0, 240, 360]),
    minWindowMinutes: pick([15, 30, 60, 90]),
    travelExemptPattern: 'remote|home',
  };
  const calendars = rnd() < 0.3 ? [...CALENDARS, SECOND_JOB] : CALENDARS;
  const coverage: RotaCoverage[] = [];
  for (const userId of [IDS.jamie, IDS.sam]) {
    const r = rnd();
    if (r < 0.45) coverage.push({ userId, knownUntil: null });
    else if (r < 0.88) coverage.push({ userId, knownUntil: addDays(startDate, Math.floor(rnd() * 11) - 1) });
    else if (r < 0.92) coverage.push({ userId, knownUntil: 'soon' }); // unparsable: never confirmed
    else if (r < 0.96) {
      coverage.push({ userId, knownUntil: addDays(startDate, 5) }, { userId, knownUntil: addDays(startDate, Math.floor(rnd() * 7)) }); // duplicates: earliest wins
    } // else: no entry at all
  }
  if (rnd() < 0.5) coverage.reverse();

  const kinds: EventKind[] = ['shift', 'shift', 'work', 'work', 'meeting', 'social', 'leave', 'leave', 'leave', 'rest', 'rest', 'other', 'holiday', 'appointment'];
  const cals = [...calendars, OUTSIDER_CALENDAR]; // the outsider's calendar is not passed in: ignored
  const occurrences: Occurrence[] = [];
  const n = 12 + Math.floor(rnd() * 24);
  for (let i = 0; i < n; i++) {
    const kind = pick(kinds);
    const absence = kind === 'leave' || kind === 'rest';
    const cal = absence && rnd() < 0.8 ? pick(calendars.filter((c) => c.kind === 'work')) : pick(cals);
    const s = firstDay - DAY + Math.floor(rnd() * 9 * 96) * 15 * MIN;
    const maxLen = absence ? 120 : 56; // quarter hours: absences up to 30 h, others up to 14 h
    let e = s + (1 + Math.floor(rnd() * maxLen)) * 15 * MIN;
    if (rnd() < 0.03) e = s - 15 * MIN; // malformed: ignored
    const o: Occurrence = {
      eventId: `s${seed}-e${i}`,
      calendarId: cal.id,
      title: absence ? 'Annual leave' : 'Event',
      kind,
      allDay: rnd() < 0.08,
      start: new Date(s).toISOString(),
      end: new Date(e).toISOString(),
      zone,
      occurrenceDate: isoDate(s),
    };
    if (kind === 'other' && rnd() < 0.5) o.shiftCode = 'AL'; // leave-like code, wrong kind: ordinary event
    if (rnd() < 0.3) o.location = pick(['Home office', 'Ward 7', 'remote', 'Canal Street']);
    occurrences.push(o);
    if (rnd() < 0.05) occurrences.push({ ...o }); // the same occurrence twice counts once
  }
  // Night shifts with leave over their start, end, middle or all of them (rest after nights).
  const nights = Math.floor(rnd() * 4);
  for (let i = 0; i < nights; i++) {
    const cal = pick(calendars.filter((c) => c.kind === 'work'));
    const date = addDays(startDate, Math.floor(rnd() * 8) - 1);
    const s = at(date, `${pad(19 + Math.floor(rnd() * 5))}:${pick(['00', '30'])}`, zone);
    const e = s + (8 + Math.floor(rnd() * 4)) * 60 * MIN;
    const hours = (h: number) => h * 60 * MIN;
    const part = pick(['start', 'end', 'middle', 'all'] as const);
    const spans: Record<typeof part, [number, number]> = {
      start: [s - hours(1), s + hours(2 + Math.floor(rnd() * 5))],
      end: [e - hours(2 + Math.floor(rnd() * 5)), e + hours(1)],
      middle: [s + hours(2), s + hours(5)],
      all: [s - hours(1), e + hours(1)],
    };
    const [ls, le] = spans[part];
    const base = { calendarId: cal.id, title: 'Night', allDay: false, zone, occurrenceDate: isoDate(s) };
    occurrences.push({ ...base, eventId: `s${seed}-n${i}`, kind: 'shift', start: new Date(s).toISOString(), end: new Date(e).toISOString() });
    occurrences.push({ ...base, eventId: `s${seed}-l${i}`, kind: pick(['leave', 'rest'] as const), start: new Date(ls).toISOString(), end: new Date(le).toISOString() });
  }
  return { seed, input: { range: { startDate, endDate: addDays(startDate, 7) }, zone, occurrences, calendars, coverage, rules } };
}

const at = (date: string, time: string, zone: string): number => {
  const r = resolveLocalDateTime(date, time, zone, EARLIER);
  assert.ok(r.ok, `${date} ${time} ${zone}`);
  return Date.parse(r.instant);
};

/** userId -> first unknown instant, in the order unknownFor lists users. */
function referenceCuts(inp: AvailabilityInput): Map<UserId, number> {
  const last = new Map<UserId, string | null | 'never'>();
  for (const c of inp.coverage) {
    const v = c.knownUntil === null ? null : /^\d{4}-\d{2}-\d{2}$/.test(c.knownUntil) ? c.knownUntil : 'never';
    const prev = last.get(c.userId);
    if (prev === undefined || prev === null) last.set(c.userId, v);
    else if (v === 'never' || prev === 'never') last.set(c.userId, 'never');
    else if (v !== null && v < prev) last.set(c.userId, v);
  }
  for (const cal of inp.calendars) if (cal.kind === 'work' && !last.has(cal.ownerId)) last.set(cal.ownerId, 'never');
  const cuts = new Map<UserId, number>();
  for (const [u, v] of last) cuts.set(u, v === null ? Infinity : v === 'never' ? -Infinity : at(addDays(v, 1), '00:00', inp.zone));
  return cuts;
}

interface Reference {
  cuts: Map<UserId, number>;
  /** Minute-resolution busy flags over [base, base + length minutes). */
  base: number;
  busy: Uint8Array;
  /** Intervals no window may overlap (no buffers): the layer-1 invariant. */
  blocking: { s: number; e: number; why: string }[];
}

function reference(inp: AvailabilityInput): Reference {
  const cuts = referenceCuts(inp);
  const base = Date.parse(`${inp.range.startDate}T00:00:00Z`) - 4 * DAY;
  const len = (Date.parse(`${inp.range.endDate}T00:00:00Z`) + 4 * DAY - base) / MIN;
  const busy = new Uint8Array(len);
  const mark = (s: number, e: number) => {
    for (let m = Math.max(0, (s - base) / MIN); m < Math.min(len, (e - base) / MIN); m++) busy[m] = 1;
  };
  const cal = new Map(inp.calendars.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const valid = inp.occurrences.filter((o) => {
    const key = `${o.eventId}|${Date.parse(o.start)}`;
    if (o.allDay || !cal.has(o.calendarId) || !(Date.parse(o.end) > Date.parse(o.start)) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const isAbsence = (o: Occurrence) => cal.get(o.calendarId)!.kind === 'work' && (o.kind === 'leave' || o.kind === 'rest');
  const isWork = (o: Occurrence) => cal.get(o.calendarId)!.kind === 'work' && (o.kind === 'shift' || o.kind === 'work');
  const ownerCut = (o: Occurrence) => {
    const c = cal.get(o.calendarId)!;
    return c.kind === 'work' ? (cuts.get(c.ownerId) ?? -Infinity) : -Infinity;
  };
  // Trusted absence minutes per calendar.
  const trusted = new Map<string, Uint8Array>();
  for (const o of valid.filter(isAbsence)) {
    const flags = trusted.get(o.calendarId) ?? new Uint8Array(len);
    trusted.set(o.calendarId, flags);
    const cut = ownerCut(o);
    for (let t = Date.parse(o.start); t < Date.parse(o.end); t += MIN) if (t < cut) flags[(t - base) / MIN] = 1;
  }
  const blocking: Reference['blocking'] = [];
  const exempt = /remote|home/i;
  for (const o of valid) {
    const s = Date.parse(o.start);
    const e = Date.parse(o.end);
    if (isAbsence(o)) {
      const cut = ownerCut(o);
      if (e > cut) {
        mark(Math.max(s, cut), e);
        blocking.push({ s: Math.max(s, cut), e, why: `untrusted absence ${o.eventId}` });
      }
    } else if (isWork(o)) {
      const flags = trusted.get(o.calendarId);
      const travel = o.location && exempt.test(o.location) ? 0 : inp.rules.travelMinutes;
      const startDate = local(o.start, inp.zone).slice(0, 10);
      let run: number | null = null;
      for (let t = s; t <= e; t += MIN) {
        const working = t < e && !(flags && flags[(t - base) / MIN]);
        if (working && run === null) run = t;
        if (!working && run !== null) {
          const rest = local(new Date(t - MIN).toISOString(), inp.zone).slice(0, 10) > startDate ? inp.rules.restAfterNightMinutes : 0;
          mark(run - travel * MIN, t + (travel + rest) * MIN);
          blocking.push({ s: run, e: t, why: `remaining work ${o.eventId}` });
          run = null;
        }
      }
    } else {
      mark(s, e);
      blocking.push({ s, e, why: `${o.kind} ${o.eventId} on ${o.calendarId}` });
    }
  }
  return { cuts, base, busy, blocking };
}

const fmt = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

function check(round: Round, days: DayAvailability[], ref: Reference): number {
  const { input: inp, seed } = round;
  const label = (date: string) => `seed=${seed} ${inp.zone} ${date} rules=${JSON.stringify(inp.rules)} coverage=${JSON.stringify(inp.coverage)}`;
  const firstCut = Math.min(...ref.cuts.values());
  let prevEnd = -Infinity;
  let windows = 0;
  assert.equal(days.length, 7, `seed=${seed}`);
  for (const d of days) {
    const ws = at(d.date, inp.rules.wakeStart, inp.zone);
    const wakeEndDate = inp.rules.wakeEnd > inp.rules.wakeStart ? d.date : addDays(d.date, 1);
    const we = at(wakeEndDate, inp.rules.wakeEnd, inp.zone);
    assert.deepEqual(d.wake, { start: fmt(ws), end: fmt(we) }, label(d.date));

    // Layer 1: invariants.
    const expectedUnknown = [...ref.cuts].filter(([, cut]) => we > cut).map(([u]) => u);
    assert.deepEqual(d.unknownFor, expectedUnknown, `unknownFor ${label(d.date)}`);
    if (d.unknownFor.length > 0) {
      assert.equal(d.status, 'unknown', label(d.date));
      assert.deepEqual([d.windows, d.totalFreeMinutes], [[], 0], `free window inside unknown coverage ${label(d.date)}`);
    }
    for (const w of d.windows) {
      const s = Date.parse(w.start);
      const e = Date.parse(w.end);
      const where = `${w.start}..${w.end} ${label(d.date)}`;
      assert.ok(e > s && w.minutes > 0 && w.minutes === (e - s) / MIN, `negative or inconsistent window ${where}`);
      assert.ok(w.minutes >= inp.rules.minWindowMinutes, `window below minimum ${where}`);
      assert.ok(s >= prevEnd, `overlapping or unsorted windows ${where}`);
      assert.ok(s >= ws && e <= we, `window outside waking hours ${where}`);
      assert.ok(e <= firstCut, `free window inside unknown coverage ${where}`);
      for (const b of ref.blocking) assert.ok(!(b.s < e && b.e > s), `window overlaps ${b.why} ${fmt(b.s)}..${fmt(b.e)}: ${where}`);
      prevEnd = e;
      windows++;
    }
    assert.equal(d.totalFreeMinutes, d.windows.reduce((t, w) => t + w.minutes, 0), label(d.date));
    if (d.status !== 'unknown') assert.equal(d.status, d.totalFreeMinutes >= 180 ? 'good' : d.totalFreeMinutes > 0 ? 'limited' : 'none', label(d.date));

    // Layer 2: exact windows and busy blocks against the minute reference.
    const idx = (t: number) => (t - ref.base) / MIN;
    const runs: string[] = [];
    if (expectedUnknown.length === 0) {
      let run: number | null = null;
      for (let t = ws; t <= we; t += MIN) {
        const free = t < we && !ref.busy[idx(t)];
        if (free && run === null) run = t;
        if (!free && run !== null) {
          if ((t - run) / MIN >= inp.rules.minWindowMinutes) runs.push(`${fmt(run)}/${fmt(t)}`);
          run = null;
        }
      }
    }
    assert.deepEqual(d.windows.map((w) => `${fmt(Date.parse(w.start))}/${fmt(Date.parse(w.end))}`), runs, `windows ${label(d.date)}`);
    // `busy` lists exactly the busy time inside waking hours (as blocks with buffers).
    for (let t = ws; t < we; t += MIN) {
      const listed = d.busy.some((b) => Date.parse(b.start) <= t && t < Date.parse(b.end));
      if (listed !== Boolean(ref.busy[idx(t)])) assert.fail(`busy list ${listed ? 'has' : 'misses'} ${fmt(t)} ${label(d.date)}`);
    }
    for (const b of d.busy) assert.ok(Date.parse(b.start) < we && Date.parse(b.end) > ws && Date.parse(b.end) > Date.parse(b.start), `busy block outside the day ${JSON.stringify(b)} ${label(d.date)}`);
  }
  return windows;
}

test('property (seeded): random events, coverage and absences never give a free window inside unknown coverage, over a blocking event, negative/overlapping, or outside waking hours; windows equal a minute reference', (t) => {
  const started = performance.now();
  let windows = 0;
  let unknownDays = 0;
  let absences = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const r = makeRound(SEED + round);
    const days = calculateAvailability(r.input);
    windows += check(r, days, reference(r.input));
    unknownDays += days.filter((d) => d.status === 'unknown').length;
    absences += r.input.occurrences.filter((o) => o.kind === 'leave' || o.kind === 'rest').length;
  }
  t.diagnostic(`${ROUNDS} rounds (seeds ${SEED}..${SEED + ROUNDS - 1}): ${windows} windows, ${unknownDays} unknown days, ${absences} absences in ${(performance.now() - started).toFixed(0)} ms`);
  // The generator must actually exercise the interesting cases.
  assert.ok(windows > 300 && unknownDays > 100 && absences > 500, `${windows}/${unknownDays}/${absences}`);
});

test('property (seeded): stepping Find Next through random weeks with absences and coverage cut-offs returns every known window, then unknown/none', () => {
  for (let round = 0; round < 12; round++) {
    const seed = SEED + 1000 + round;
    const { input } = makeRound(seed);
    const days = calculateAvailability(input);
    const min = Math.max(60, input.rules.minWindowMinutes);
    const expected = days.flatMap((d) => d.windows).filter((w) => w.minutes >= min).map((w) => `${w.start}/${w.end}`);
    const stepped: string[] = [];
    let after = `${addDays(input.range.startDate, -1)}T00:00:00Z`;
    for (let guard = 0; guard < 200; guard++) {
      const r = findNextTogetherWindow(input, after, { preferences: { minMinutes: min } });
      if (r.status !== 'found') {
        assert.equal(r.status, days.some((d) => d.status === 'unknown') ? 'unknown' : 'none', `seed=${seed}`);
        break;
      }
      stepped.push(`${r.window.start}/${r.window.end}`);
      after = r.window.end;
    }
    assert.deepEqual(stepped, expected, `seed=${seed}`);
  }
});
