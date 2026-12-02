// Rota pattern intelligence: detectShiftPattern and projectPattern on synthetic rotas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEventDraft, type CalendarEvent, type Occurrence } from '@synclife/contracts';
import { CALENDARS, IDS } from '@synclife/contracts/fixtures';
import { detectShiftPattern, expandEvents, projectPattern, resolveLocalDateTime, validateEvent, type ShiftPattern } from '@synclife/calendar-engine';
import { allDay, local, prng, timed } from './helpers';

const DAY = 86_400_000;
const ZONE = 'Europe/London';
const CODES: Record<string, { start: string; end: string; next: boolean; title: string; breakMinutes: number }> = {
  E: { start: '07:00', end: '15:00', next: false, title: 'Early', breakMinutes: 30 },
  L: { start: '14:00', end: '22:00', next: false, title: 'Late', breakMinutes: 30 },
  N: { start: '21:00', end: '07:30', next: true, title: 'Night', breakMinutes: 45 },
  D: { start: '08:00', end: '20:00', next: false, title: 'Long day', breakMinutes: 60 },
};

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const at = (date: string, time: string) => {
  const r = resolveLocalDateTime(date, time, ZONE, { ambiguous: 'earlier', nonexistent: 'shift-forward' });
  assert.ok(r.ok);
  return r.instant;
};

interface RotaOptions {
  restMarkers?: boolean;
  leave?: Set<number>;
  swaps?: Map<number, string>;
  calendarId?: string;
}

/** Synthetic rota: template[i] is a code or 'OFF', repeated from `anchor` for `days` days. */
function rota(template: string[], anchor: string, days: number, o: RotaOptions = {}): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  const calendarId = o.calendarId ?? IDS.samWork;
  for (let i = 0; i < days; i++) {
    const date = addDays(anchor, i);
    if (o.leave?.has(i)) {
      events.push(allDay(date, addDays(date, 1), { calendarId, kind: 'leave', title: 'Annual leave', shiftCode: 'AL' }));
      continue;
    }
    const code = o.swaps?.get(i) ?? template[i % template.length]!;
    if (code === 'OFF') {
      if (o.restMarkers) events.push(allDay(date, addDays(date, 1), { calendarId, kind: 'rest', title: 'OFF', shiftCode: 'OFF' }));
      continue;
    }
    const c = CODES[code]!;
    events.push(timed(at(date, c.start), at(c.next ? addDays(date, 1) : date, c.end), { calendarId, kind: 'shift', shiftCode: code, title: c.title, breakMinutes: c.breakMinutes, location: 'Ward 7' }));
  }
  return events;
}
const expand = (events: CalendarEvent[]) => expandEvents(events, { start: '2025-01-01T00:00:00Z', end: '2029-01-01T00:00:00Z' });
const codesOf = (p: ShiftPattern) => p.days.map((d) => d.shifts.map((s) => s.shiftCode).join('+') || 'OFF');
const found = (r: ReturnType<typeof detectShiftPattern>): ShiftPattern => {
  assert.equal(r.status, 'found', JSON.stringify(r));
  return (r as { pattern: ShiftPattern }).pattern;
};

/** Expected shifts (code|start|end) per date for the generator's continuation. */
function expected(template: string[], anchor: string, from: string, days: number): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const offset = Math.round((Date.parse(`${from}T00:00:00Z`) - Date.parse(`${anchor}T00:00:00Z`)) / DAY);
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    const code = template[(((offset + i) % template.length) + template.length) % template.length]!;
    if (code === 'OFF') continue;
    const c = CODES[code]!;
    out.set(date, [`${code}|${at(date, c.start)}|${at(c.next ? addDays(date, 1) : date, c.end)}`]);
  }
  return out;
}
function predicted(p: ShiftPattern, from: string, days: number, existing?: Occurrence[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const x of projectPattern(p, { startDate: from, endDate: addDays(from, days) }, { existing }).predictions) {
    const d = x.draft;
    if (d.timing !== 'timed') continue;
    out.set(x.date, [...(out.get(x.date) ?? []), `${d.shiftCode}|${d.start}|${d.end}`]);
  }
  return out;
}

const FORTNIGHT = ['E', 'E', 'L', 'L', 'OFF', 'OFF', 'OFF', 'N', 'N', 'N', 'OFF', 'OFF', 'D', 'OFF'];

test('14-day rota over 8 weeks: period 14, full confidence, exact template and projection', () => {
  const occ = expand(rota(FORTNIGHT, '2026-11-02', 56, { restMarkers: true }));
  const p = found(detectShiftPattern(occ, IDS.samWork));
  assert.equal(p.periodDays, 14);
  assert.equal(p.confidence, 1);
  assert.equal(p.evidence.kappa, 1);
  assert.equal(p.evidence.cycles, 4);
  assert.deepEqual(p.evidence.mismatches, []);
  assert.equal(p.anchorDate, '2026-11-02');
  assert.deepEqual(codesOf(p), FORTNIGHT);
  assert.deepEqual(p.days[7]!.shifts[0], { title: 'Night', kind: 'shift', shiftCode: 'N', startTime: '21:00', endTime: '07:30', endDayOffset: 1, breakMinutes: 45, location: 'Ward 7' });
  assert.deepEqual(predicted(p, '2026-12-28', 42), expected(FORTNIGHT, '2026-11-02', '2026-12-28', 42));
  // Without rest markers the trailing rest day is outside the observed span: slightly fewer cycles seen.
  const plain = found(detectShiftPattern(expand(rota(FORTNIGHT, '2026-11-02', 56)), IDS.samWork));
  assert.equal(plain.periodDays, 14);
  assert.equal(plain.evidence.observedUntil, '2026-12-26');
  assert.equal(plain.confidence, 0.986);
});

test('predictions are wrapped drafts that validate, with stable ids, and are never created', () => {
  const occ = expand(rota(FORTNIGHT, '2026-11-02', 56, { restMarkers: true }));
  const p = found(detectShiftPattern(occ, IDS.samWork));
  const a = projectPattern(p, { startDate: '2026-12-28', endDate: '2027-01-11' });
  const b = projectPattern(p, { startDate: '2026-12-28', endDate: '2027-01-11' });
  assert.deepEqual(a, b);
  assert.equal(a.status, 'ok');
  assert.ok(a.predictions.length > 0);
  for (const x of a.predictions) {
    assert.equal(x.prediction, true);
    assert.equal(x.confidence, 1);
    assert.ok(parseEventDraft(x.draft).ok, x.date);
    assert.ok(validateEvent(x.draft, { calendars: CALENDARS, actingUserId: IDS.sam }).ok, x.date);
    assert.equal(x.draft.source, undefined, 'not marked as imported');
  }
  assert.equal(new Set(a.predictions.map((x) => x.draft.id)).size, a.predictions.length);
});

test('rest markers and empty days mean the same; leave days are ignored and listed', () => {
  const plain = found(detectShiftPattern(expand(rota(FORTNIGHT, '2026-11-02', 56)), IDS.samWork));
  const marked = found(detectShiftPattern(expand(rota(FORTNIGHT, '2026-11-02', 56, { restMarkers: true })), IDS.samWork));
  assert.deepEqual(codesOf(marked), codesOf(plain));
  const withLeave = found(detectShiftPattern(expand(rota(FORTNIGHT, '2026-11-02', 56, { leave: new Set([15, 16, 29]), restMarkers: true })), IDS.samWork));
  assert.equal(withLeave.periodDays, 14);
  assert.equal(withLeave.confidence, 1);
  assert.deepEqual(withLeave.evidence.leaveDays, ['2026-11-17', '2026-11-18', '2026-12-01']);
  assert.deepEqual(codesOf(withLeave), FORTNIGHT);
});

test('a swapped shift is reported as a mismatch without changing the pattern', () => {
  const occ = expand(rota(FORTNIGHT, '2026-11-02', 70, { swaps: new Map([[32, 'L']]), restMarkers: true })); // an extra Late on a rest day
  const p = found(detectShiftPattern(occ, IDS.samWork));
  assert.equal(p.periodDays, 14);
  assert.deepEqual(p.evidence.mismatches, ['2026-12-04']);
  assert.ok(p.confidence > 0.85 && p.confidence < 1, String(p.confidence));
  assert.deepEqual(codesOf(p), FORTNIGHT);
  assert.equal(p.days[4]!.agreement, 0.8);
});

test('weekly office pattern is 7 days, not a multiple of it; 28-day rota over 3 cycles scores 0.8', () => {
  const office = ['D', 'D', 'D', 'D', 'D', 'OFF', 'OFF'];
  const occ = expand(rota(office, '2026-11-02', 56, { calendarId: IDS.jamieWork }));
  const p = found(detectShiftPattern(occ, IDS.jamieWork));
  assert.equal(p.periodDays, 7);
  assert.equal(p.confidence, 1);
  const four = [...FORTNIGHT, 'N', 'N', 'OFF', 'OFF', 'E', 'E', 'E', 'L', 'L', 'OFF', 'OFF', 'D', 'D', 'OFF'];
  const q = found(detectShiftPattern(expand(rota(four, '2026-09-07', 84, { restMarkers: true })), IDS.samWork));
  assert.equal(q.periodDays, 28);
  assert.equal(q.confidence, 0.8);
  assert.deepEqual(codesOf(q), four);
});

test('night shifts across the clock changes: one template, 9 h and 11 h projected nights', () => {
  const nights = ['N', 'N', 'N', 'N', 'OFF', 'OFF', 'OFF', 'OFF']; // 4 on, 4 off
  const occ = expand(rota(nights, '2026-02-26', 64)); // spans 29 Mar 2026
  const p = found(detectShiftPattern(occ, IDS.samWork));
  assert.equal(p.periodDays, 8);
  assert.equal(p.confidence, 1);
  assert.deepEqual(p.days[0]!.shifts.map((s) => [s.startTime, s.endTime, s.endDayOffset]), [['21:00', '07:30', 1]]);
  const pr = [
    ...projectPattern(p, { startDate: '2026-10-01', endDate: '2026-11-01' }).predictions,
    ...projectPattern(p, { startDate: '2027-03-01', endDate: '2027-04-01' }).predictions,
  ];
  const hours = (d: (typeof pr)[number]['draft']) => (d.timing === 'timed' ? (Date.parse(d.end) - Date.parse(d.start)) / 3_600_000 : 0);
  const offset = (t: string) => (Date.parse(`${local(t).replace(' ', 'T')}:00Z`) - Date.parse(t)) / 3_600_000;
  // Cycle: nights on 26 Feb 2026 + 8k .. +3, so 16-19 and 24-27 Oct 2026.
  const byDate = new Map(pr.map((x) => [x.date, x.draft]));
  assert.deepEqual([...byDate.keys()].filter((d) => d >= '2026-10-14' && d <= '2026-10-28'), ['2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19', '2026-10-24', '2026-10-25', '2026-10-26', '2026-10-27']);
  assert.equal(hours(byDate.get('2026-10-24')!), 11.5); // 21:00 BST -> 07:30 GMT
  assert.equal(hours(byDate.get('2026-10-17')!), 10.5);
  let springNights = 0;
  for (const x of pr) {
    const d = x.draft as { start: string; end: string };
    assert.equal(local(d.start).slice(11), '21:00');
    assert.equal(local(d.end).slice(11), '07:30');
    assert.equal(hours(x.draft), 10.5 - (offset(d.end) - offset(d.start)), x.date);
    if (hours(x.draft) === 9.5) springNights++;
  }
  assert.equal(springNights, 1, 'exactly one night crosses 28 Mar 2027');
});

test('projection: skips dates with entries, unobserved and inconsistent days; DST gap is flagged; low confidence gives nothing', () => {
  const pattern: ShiftPattern = {
    calendarId: IDS.samWork,
    zone: ZONE,
    periodDays: 2,
    anchorDate: '2026-03-01',
    days: [
      { offset: 0, shifts: [{ title: 'Silly o clock', kind: 'shift', shiftCode: 'X', startTime: '01:30', endTime: '05:00', endDayOffset: 0 }], observed: 4, agreement: 1 },
      { offset: 1, shifts: [{ title: 'Late', kind: 'shift', shiftCode: 'L', startTime: '14:00', endTime: '22:00', endDayOffset: 0 }], observed: 4, agreement: 0.25 },
    ],
    confidence: 0.9,
    evidence: { observedFrom: '2026-03-01', observedUntil: '2026-03-08', cycles: 4, comparedDays: 6, matchedDays: 5, agreement: 0.83, chanceAgreement: 0.5, kappa: 0.67, mismatches: [], leaveDays: [] },
    alternatives: [],
  };
  const existing = expand([allDay('2026-03-27', '2026-03-28', { calendarId: IDS.samWork, kind: 'leave', title: 'Annual leave' })]);
  const r = projectPattern(pattern, { startDate: '2026-03-27', endDate: '2026-03-31' }, { existing });
  assert.deepEqual(r.skipped, [
    { date: '2026-03-27', reason: 'existing' },
    { date: '2026-03-28', reason: 'low_agreement' },
    { date: '2026-03-30', reason: 'low_agreement' },
  ]);
  assert.deepEqual(r.predictions.map((x) => [x.date, x.adjusted, x.confidence]), [['2026-03-29', true, 0.9]]);
  const gap = r.predictions[0]!.draft;
  assert.equal(gap.timing === 'timed' && gap.start, '2026-03-29T01:30:00Z'); // 01:30 does not exist -> 02:30 BST
  const unobserved = { ...pattern, days: [{ ...pattern.days[0]!, observed: 0, agreement: 0 }, pattern.days[1]!] };
  assert.deepEqual(projectPattern(unobserved, { startDate: '2026-04-02', endDate: '2026-04-03' }).skipped, [{ date: '2026-04-02', reason: 'unobserved' }]);
  assert.deepEqual(projectPattern({ ...pattern, confidence: 0.3 }, { startDate: '2026-04-01', endDate: '2026-04-10' }), { status: 'low_confidence', predictions: [], skipped: [] });
  assert.throws(() => projectPattern(pattern, { startDate: '2026-01-01', endDate: '2028-01-01' }), RangeError);
});

test('no pattern: no shifts, not enough data, or a random rota', () => {
  const meetings = expand([timed('2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z', { calendarId: IDS.samWork, kind: 'meeting' })]);
  assert.deepEqual(detectShiftPattern(meetings, IDS.samWork), { status: 'none', reason: 'no_shifts', observedDays: 0 });
  const one = expand(rota(['E'], '2026-12-01', 1));
  assert.equal((detectShiftPattern(one, IDS.samWork) as { reason: string }).reason, 'not_enough_data');
  const rnd = prng(31337);
  const codes = ['E', 'L', 'N', 'D', 'OFF', 'OFF'];
  const random = Array.from({ length: 84 }, () => codes[Math.floor(rnd() * codes.length)]!);
  const r = detectShiftPattern(expand(rota(random, '2026-09-07', 84)), IDS.samWork);
  assert.equal(r.status, 'none');
  assert.equal(r.status === 'none' && r.reason, 'no_repeating_cycle');
  assert.ok(r.status === 'none' && (r.bestConfidence ?? 0) < 0.5);
  // Other calendars are ignored.
  assert.equal(detectShiftPattern(expand(rota(FORTNIGHT, '2026-11-02', 56)), IDS.jamieWork).status, 'none');
});

test('deterministic: input order does not matter', () => {
  const occ = expand(rota(FORTNIGHT, '2026-11-02', 70, { swaps: new Map([[3, 'E'], [40, 'OFF']]), leave: new Set([20]) }));
  const a = detectShiftPattern(occ, IDS.samWork);
  const rnd = prng(4);
  for (let i = 0; i < 5; i++) assert.deepEqual(detectShiftPattern([...occ].sort(() => rnd() - 0.5), IDS.samWork), a);
});

/** Shortest q dividing P with template[i] === template[(i + q) % P]. */
function fundamental(t: string[]): number {
  for (let q = 1; q < t.length; q++) if (t.length % q === 0 && t.every((x, i) => x === t[(i + q) % t.length])) return q;
  return t.length;
}

test('property: seeded random rotas are recovered exactly, and the next two cycles are predicted exactly', () => {
  const rnd = prng(14_28);
  const periods = [4, 5, 7, 8, 10, 12, 14, 21, 28];
  const codes = ['E', 'L', 'N', 'D'];
  let trials = 0;
  let unobservedSeen = 0;
  for (let t = 0; t < 40; t++) {
    const P = periods[Math.floor(rnd() * periods.length)]!;
    const template = Array.from({ length: P }, () => (rnd() < 0.35 ? 'OFF' : codes[Math.floor(rnd() * codes.length)]!));
    if (template.filter((x) => x !== 'OFF').length < 2) continue;
    const cycles = 3 + Math.floor(rnd() * 3);
    const days = P * cycles;
    const leave = new Set<number>();
    for (let i = 0; i < days; i++) if (rnd() < 0.03) leave.add(i);
    const anchor = addDays('2026-01-05', Math.floor(rnd() * 300));
    const occ = expand(rota(template, anchor, days, { leave, restMarkers: true }));
    const p = found(detectShiftPattern(occ, IDS.samWork, { maxPeriodDays: 28 }));
    const f = fundamental(template);
    assert.equal(p.periodDays, f, `trial ${t}: ${template.join(',')}`);
    const from = addDays(anchor, days);
    // Cycle days only ever seen on leave are unknown: reported as unobserved, never predicted or assumed off.
    const proj = projectPattern(p, { startDate: from, endDate: addDays(from, 2 * P) });
    const unobserved = new Set(proj.skipped.filter((x) => x.reason === 'unobserved').map((x) => x.date));
    const exp = expected(template, anchor, from, 2 * P);
    for (const d of unobserved) exp.delete(d);
    assert.deepEqual(predicted(p, from, 2 * P), exp, `trial ${t}`);
    assert.ok([...unobserved].every((d) => p.days[(Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${p.anchorDate}T00:00:00Z`)) / DAY) % f + f) % f]!.observed === 0));
    unobservedSeen += unobserved.size;
    trials++;
  }
  assert.ok(trials >= 30, String(trials));
  assert.ok(unobservedSeen > 0, 'the seed exercises a cycle day seen only on leave');
});

test('property: with 2% random swaps the cycle is still found in nearly every seeded trial', (t) => {
  const rnd = prng(2026);
  const periods = [7, 8, 10, 14, 21, 28];
  const codes = ['E', 'L', 'N', 'D'];
  let ok = 0;
  let total = 0;
  for (let k = 0; k < 40; k++) {
    const P = periods[Math.floor(rnd() * periods.length)]!;
    const template = Array.from({ length: P }, () => (rnd() < 0.35 ? 'OFF' : codes[Math.floor(rnd() * codes.length)]!));
    if (template.filter((x) => x !== 'OFF').length < 2) continue;
    const days = P * (4 + Math.floor(rnd() * 3));
    const swaps = new Map<number, string>();
    for (let i = 0; i < days; i++) if (rnd() < 0.02) swaps.set(i, ['E', 'L', 'N', 'D', 'OFF'][Math.floor(rnd() * 5)]!);
    const r = detectShiftPattern(expand(rota(template, '2026-01-05', days, { swaps })), IDS.samWork, { maxPeriodDays: 28 });
    total++;
    if (r.status === 'found' && r.pattern.periodDays === fundamental(template)) ok++;
  }
  t.diagnostic(`noisy recovery: ${ok}/${total}`);
  assert.ok(ok / total >= 0.9, `${ok}/${total}`);
});
