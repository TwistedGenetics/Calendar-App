// Together Time intelligence: findNextTogetherWindow and rankTogetherWindows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_DEFAULT_RULES, type AvailabilityInput, type CalendarEvent, type DayAvailability } from '@synclife/contracts';
import { ALL_EVENTS, CALENDARS, COVERAGE, FIXTURE_NOW, IDS, MARKER_EVENTS } from '@synclife/contracts/fixtures';
import { calculateAvailability, expandEvents, findNextTogetherWindow, rankTogetherWindows, type RankedWindow } from '@synclife/calendar-engine';
import { local, prng, timed } from './helpers';

const DAY = 86_400_000;
const ALWAYS = [
  { userId: IDS.jamie, knownUntil: null },
  { userId: IDS.sam, knownUntil: null },
];

function input(events: CalendarEvent[], startDate: string, endDate: string, extra: Partial<AvailabilityInput> = {}): AvailabilityInput {
  const window = {
    start: new Date(Date.parse(`${startDate}T00:00:00Z`) - 2 * DAY).toISOString(),
    end: new Date(Date.parse(`${endDate}T00:00:00Z`) + 2 * DAY).toISOString(),
  };
  return { range: { startDate, endDate }, zone: 'Europe/London', occurrences: expandEvents(events, window), calendars: CALENDARS, coverage: ALWAYS, rules: ENGINE_DEFAULT_RULES, ...extra };
}
const span = (w: { start: string; end: string }) => `${local(w.start)}-${local(w.end).slice(11)}`;
const found = (r: ReturnType<typeof findNextTogetherWindow>): RankedWindow => {
  assert.equal(r.status, 'found', JSON.stringify(r));
  return (r as { window: RankedWindow }).window;
};

test('rank: an empty week puts weekend days first, then weekdays in time order', () => {
  const days = calculateAvailability(input([], '2026-12-07', '2026-12-14'));
  const ranked = rankTogetherWindows(days, { zone: 'Europe/London' });
  assert.deepEqual(
    ranked.map((w) => `${w.date} ${w.weekday} ${w.score}`),
    ['2026-12-12 SA 90', '2026-12-13 SU 90', '2026-12-07 MO 65', '2026-12-08 TU 65', '2026-12-09 WE 65', '2026-12-10 TH 65', '2026-12-11 FR 65'],
  );
  for (const w of ranked) {
    assert.equal(w.score, w.reasons.reduce((s, r) => s + ('points' in r ? r.points : 0), 0));
    assert.ok(w.reasons.every((r) => !('points' in r) || Number.isInteger(r.points)));
  }
});

test('rank: longer windows beat shorter ones; evening beats daytime of the same length', () => {
  const a = timed('2026-12-08T08:00:00Z', '2026-12-08T10:00:00Z'); // leaves 10:00-22:30
  const b = timed('2026-12-08T12:00:00Z', '2026-12-08T19:00:00Z'); // splits it: 10:00-12:00, 19:00-22:30
  const days = calculateAvailability(input([a, b], '2026-12-08', '2026-12-09'));
  assert.deepEqual(rankTogetherWindows(days).map(span), ['2026-12-08 19:00-22:30', '2026-12-08 10:00-12:00']);
  // Same length (2 h): the evening one ranks first.
  const c = timed('2026-12-09T12:00:00Z', '2026-12-09T19:00:00Z');
  const d = timed('2026-12-09T21:00:00Z', '2026-12-09T22:30:00Z');
  const e = timed('2026-12-09T08:00:00Z', '2026-12-09T10:00:00Z');
  const days2 = calculateAvailability(input([c, d, e], '2026-12-09', '2026-12-10'));
  const r2 = rankTogetherWindows(days2);
  assert.deepEqual(r2.map(span), ['2026-12-09 19:00-21:00', '2026-12-09 10:00-12:00']);
  assert.deepEqual(r2[0]!.reasons.find((r) => r.code === 'evening'), { code: 'evening', minutes: 120, points: 25 });
  assert.equal(r2[1]!.reasons.find((r) => r.code === 'evening'), undefined);
});

test('rank: unknown days contribute nothing; minimums (global and per weekday) drop short windows', () => {
  const days = calculateAvailability(input(ALL_EVENTS, '2026-12-10', '2026-12-17', { coverage: COVERAGE }));
  const ranked = rankTogetherWindows(days);
  assert.ok(ranked.length > 0);
  assert.ok(ranked.every((w) => w.date <= '2026-12-13'), 'Sam is unknown from 14 Dec');
  const noWeekend = rankTogetherWindows(days, { minMinutesByWeekday: { SA: 900, SU: 900 } });
  assert.ok(noWeekend.every((w) => w.weekday !== 'SA' && w.weekday !== 'SU'));
  assert.deepEqual(rankTogetherWindows(days, { minMinutes: 10_000 }), []);
  assert.equal(rankTogetherWindows(days, { limit: 2 }).length, 2);
  // A day marked unknown is skipped even if a caller hands it windows.
  const forged: DayAvailability = { ...days[0]!, status: 'unknown', unknownFor: [IDS.sam] };
  assert.deepEqual(rankTogetherWindows([forged]), []);
});

test('rank: deterministic whatever the input order (fixed seed)', () => {
  const rnd = prng(77);
  const events = Array.from({ length: 40 }, () => {
    const s = Date.parse('2026-12-01T08:00:00Z') + Math.floor(rnd() * 28 * 24 * 4) * 15 * 60_000;
    return timed(new Date(s).toISOString(), new Date(s + (1 + Math.floor(rnd() * 12)) * 15 * 60_000).toISOString(), { calendarId: [IDS.jamieWork, IDS.samWork, IDS.family][Math.floor(rnd() * 3)]! });
  });
  const days = calculateAvailability(input(events, '2026-12-01', '2026-12-29'));
  const expected = rankTogetherWindows(days, { weights: { soon: 10 } });
  for (let i = 0; i < 5; i++) {
    const shuffled = [...days].sort(() => rnd() - 0.5);
    assert.deepEqual(rankTogetherWindows(shuffled, { weights: { soon: 10 }, from: '2026-12-01' }), expected);
  }
  for (let i = 1; i < expected.length; i++) {
    const [a, b] = [expected[i - 1]!, expected[i]!];
    assert.ok(a.score > b.score || (a.score === b.score && a.start <= b.start));
  }
});

test('rank: invalid preferences throw RangeError', () => {
  const days = calculateAvailability(input([], '2026-12-07', '2026-12-08'));
  assert.throws(() => rankTogetherWindows(days, { zone: 'Mars/Olympus' }), RangeError);
  assert.throws(() => rankTogetherWindows(days, { minMinutes: -1 }), RangeError);
  assert.throws(() => rankTogetherWindows(days, { eveningStart: '25:00' }), RangeError);
  assert.throws(() => rankTogetherWindows(days, { weekendDays: ['XX' as never] }), RangeError);
  assert.throws(() => rankTogetherWindows(days, { weights: { length: Number.NaN } }), RangeError);
});

test('findNext: from the fixture "now" the next window is Tue 18:00-22:30, then Wed 08:00-20:00', () => {
  const inp = input(ALL_EVENTS, '2026-12-01', '2027-01-01', { coverage: COVERAGE });
  const first = found(findNextTogetherWindow(inp, FIXTURE_NOW));
  assert.equal(span(first), '2026-12-01 18:00-22:30');
  assert.equal(first.minutes, 270);
  assert.equal(first.startReason.code, 'event-ends');
  const second = found(findNextTogetherWindow(inp, first.end));
  assert.equal(span(second), '2026-12-02 08:00-20:00');
  assert.equal(second.endReason.code, 'event-starts'); // bins out at 20:00
});

test('findNext: an open window is shortened to start at "after" unless allowInProgress is false', () => {
  const inp = input(ALL_EVENTS, '2026-12-01', '2027-01-01', { coverage: COVERAGE });
  const w = found(findNextTogetherWindow(inp, '2026-12-02T12:00:20Z'));
  assert.equal(w.start, '2026-12-02T12:01:00Z'); // rounded up to the minute
  assert.equal(w.minutes, 479);
  assert.deepEqual(w.reasons[0], { code: 'in-progress', originalStart: '2026-12-02T08:00:00Z', originalMinutes: 720 });
  const next = found(findNextTogetherWindow(inp, '2026-12-02T12:00:00Z', { allowInProgress: false }));
  assert.equal(span(next), '2026-12-02 20:15-22:30');
  // A clipped window shorter than the minimum is skipped.
  const late = found(findNextTogetherWindow(inp, '2026-12-02T19:30:00Z'));
  assert.equal(span(late), '2026-12-02 20:15-22:30');
});

test('findNext: never treats unknown days as free', () => {
  const inp = input(ALL_EVENTS, '2026-12-01', '2027-01-01', { coverage: COVERAGE });
  const r = findNextTogetherWindow(inp, '2026-12-13T22:00:00Z');
  assert.equal(r.status, 'unknown');
  if (r.status !== 'unknown') return;
  assert.equal(r.unknownFrom, '2026-12-14');
  assert.deepEqual(r.unknownFor, [IDS.sam]);
  assert.equal(r.searchedUntil, '2027-01-01');
  // No coverage entries at all: every day is unknown for both work-calendar owners.
  const none = findNextTogetherWindow({ ...inp, coverage: [] }, FIXTURE_NOW);
  assert.equal(none.status, 'unknown');
  if (none.status === 'unknown') assert.deepEqual([...none.unknownFor].sort(), [IDS.jamie, IDS.sam].sort());
  // Rest-day markers on unknown days do not make them free.
  const withMarkers = input([...ALL_EVENTS, ...Object.values(MARKER_EVENTS)], '2026-12-01', '2027-01-01', { coverage: COVERAGE });
  assert.equal(findNextTogetherWindow(withMarkers, '2026-12-13T22:00:00Z').status, 'unknown');
});

test('findNext: none when every known day is full; maxDays limits the horizon; minMinutes is honoured', () => {
  const full = [0, 1, 2].map((i) => timed(new Date(Date.parse('2026-12-07T07:00:00Z') + i * DAY).toISOString(), new Date(Date.parse('2026-12-07T23:00:00Z') + i * DAY).toISOString()));
  const r = findNextTogetherWindow(input(full, '2026-12-07', '2026-12-10'), '2026-12-07T00:00:00Z');
  assert.deepEqual(r, { status: 'none', searchedFrom: '2026-12-07', searchedUntil: '2026-12-10' });
  const inp = input(ALL_EVENTS, '2026-12-01', '2027-01-01', { coverage: COVERAGE });
  const limited = findNextTogetherWindow(input(full, '2026-12-07', '2026-12-20'), '2026-12-07T00:00:00Z', { maxDays: 3 });
  assert.equal(limited.status, 'none');
  const long = found(findNextTogetherWindow(inp, FIXTURE_NOW, { preferences: { minMinutes: 300 } }));
  assert.equal(span(long), '2026-12-02 08:00-20:00');
  assert.throws(() => findNextTogetherWindow(inp, 'yesterday'), RangeError);
  assert.throws(() => findNextTogetherWindow(inp, FIXTURE_NOW, { maxDays: 0 }), RangeError);
});

test('findNext: DST spring-forward day uses BST waking hours and evening band', () => {
  const inp = input([], '2026-03-28', '2026-04-02');
  const w = found(findNextTogetherWindow(inp, '2026-03-28T23:00:00Z'));
  assert.equal(w.date, '2026-03-29');
  assert.equal(w.start, '2026-03-29T07:00:00Z'); // 08:00 BST
  assert.equal(w.minutes, 870);
  assert.deepEqual(w.reasons.find((r) => r.code === 'evening'), { code: 'evening', minutes: 330, points: 25 });
});

test('findNext: a waking window that runs past midnight is found from just after midnight', () => {
  const inp = input([], '2026-12-01', '2026-12-05', { rules: { ...ENGINE_DEFAULT_RULES, wakeStart: '10:00', wakeEnd: '01:00', minWindowMinutes: 30 } });
  const w = found(findNextTogetherWindow(inp, '2026-12-02T00:10:00Z', { preferences: { minMinutes: 30 } }));
  assert.equal(w.date, '2026-12-01');
  assert.equal(w.start, '2026-12-02T00:10:00Z');
  assert.equal(w.end, '2026-12-02T01:00:00Z');
  // With the default 60-minute minimum the 50 minutes left are not enough.
  const strict = found(findNextTogetherWindow({ ...inp, rules: { ...inp.rules, minWindowMinutes: 60 } }, '2026-12-02T00:10:00Z'));
  assert.equal(strict.start, '2026-12-02T10:00:00Z');
});

test('property: stepping findNext through a month matches a brute-force scan of calculateAvailability (fixed seed)', () => {
  const rnd = prng(20261202);
  for (let trial = 0; trial < 6; trial++) {
    const events = Array.from({ length: 30 + trial * 10 }, () => {
      const s = Date.parse('2026-10-20T06:00:00Z') + Math.floor(rnd() * 21 * 24 * 4) * 15 * 60_000;
      const kind = rnd() < 0.5 ? 'shift' : 'other';
      return timed(new Date(s).toISOString(), new Date(s + (2 + Math.floor(rnd() * 40)) * 15 * 60_000).toISOString(), {
        calendarId: [IDS.jamieWork, IDS.samWork, IDS.family][Math.floor(rnd() * 3)]!,
        kind,
      });
    });
    const inp = input(events, '2026-10-20', '2026-11-10'); // spans the 25 Oct fall-back
    const min = 30 + Math.floor(rnd() * 4) * 30;
    const all = calculateAvailability(inp)
      .flatMap((d) => d.windows)
      .filter((w) => w.minutes >= Math.max(min, inp.rules.minWindowMinutes));
    const stepped: string[] = [];
    let after = '2026-10-19T00:00:00Z';
    for (;;) {
      const r = findNextTogetherWindow(inp, after, { preferences: { minMinutes: min } });
      if (r.status !== 'found') {
        assert.equal(r.status, 'none');
        break;
      }
      stepped.push(`${r.window.start}/${r.window.end}`);
      after = r.window.end;
    }
    assert.deepEqual(stepped, all.map((w) => `${w.start}/${w.end}`), `trial ${trial}`);
  }
});
