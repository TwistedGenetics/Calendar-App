// Property-style checks with a fixed seed: the engine is compared with slow,
// obviously-correct reference implementations built directly on Intl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Calendar, Occurrence, Recurrence, Weekday } from '@synclife/contracts';
import { CALENDARS, IDS } from '@synclife/contracts/fixtures';
import { calculateAvailability, detectClashes, expandEvents, resolveLocalDateTime } from '@synclife/calendar-engine';
import { local, prng, timed } from './helpers';

const MIN = 60_000;
const DAY = 86_400_000;
const EARLIER = { ambiguous: 'earlier', nonexistent: 'shift-forward' } as const;
const REJECT = { ambiguous: 'reject', nonexistent: 'reject' } as const;
const ZONES = [
  'Europe/London',
  'America/New_York',
  'Australia/Sydney',
  'Australia/Lord_Howe',
  'Asia/Kolkata',
  'Asia/Kathmandu',
  'America/St_Johns',
  'America/Santiago',
  'Pacific/Chatham',
  'Europe/Berlin',
];
const pad = (n: number) => String(n).padStart(2, '0');
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Offset transitions of `zone` in a year, found by scanning (reference, not engine code). */
function transitions(zone: string, year: number): number[] {
  const off = (t: number) => {
    const [d, hm] = local(new Date(t).toISOString(), zone).split(' ');
    return Date.parse(`${d}T${hm}:00Z`) - Math.floor(t / MIN) * MIN;
  };
  const out: number[] = [];
  let t = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  let prev = off(t);
  for (; t < end; t += 6 * 3_600_000) {
    const o = off(t + 6 * 3_600_000);
    if (o !== prev) {
      let lo = t;
      let hi = t + 6 * 3_600_000;
      while (hi - lo > MIN) {
        const mid = Math.floor((lo + hi) / 2 / MIN) * MIN;
        if (off(mid) === prev) lo = mid;
        else hi = mid;
      }
      out.push(hi);
      prev = o;
    }
  }
  return out;
}

test('property: resolveLocalDateTime agrees with a brute-force scan of all offsets near DST transitions', () => {
  const rnd = prng(20261201);
  let checked = 0;
  const kinds = { unique: 0, ambiguous: 0, nonexistent: 0 };
  for (const zone of ZONES) {
    const year = 2000 + Math.floor(rnd() * 40);
    const ts = transitions(zone, year);
    const anchors = ts.length > 0 ? ts : [Date.UTC(year, Math.floor(rnd() * 12), 15, 12)];
    for (let i = 0; i < 24; i++) {
      const anchor = anchors[i % anchors.length]!;
      // A wall time within +-3 h of the transition (on a 15-minute grid, plus odd minutes sometimes).
      const instant = anchor + (Math.floor(rnd() * 24) - 12) * 15 * MIN + (rnd() < 0.3 ? 7 * MIN : 0);
      const [date, time] = local(new Date(instant).toISOString(), zone).split(' ') as [string, string];
      // Shift the wall time itself so we also land in gaps.
      const wallMs = Date.parse(`${date}T${time}:00Z`) + (Math.floor(rnd() * 5) - 2) * 30 * MIN;
      const wDate = isoDate(wallMs);
      const wTime = new Date(wallMs).toISOString().slice(11, 16);
      const matches: string[] = [];
      for (let o = -14 * 60; o <= 14 * 60; o += 15) {
        const t = wallMs - o * MIN;
        if (local(new Date(t).toISOString(), zone) === `${wDate} ${wTime}`) matches.push(new Date(t).toISOString().replace('.000Z', 'Z'));
      }
      matches.sort();
      const r = resolveLocalDateTime(wDate, wTime, zone, REJECT);
      const label = `${zone} ${wDate} ${wTime}`;
      if (matches.length === 1) {
        kinds.unique++;
        assert.deepEqual(r, { ok: true, instant: matches[0], adjusted: false }, label);
      } else if (matches.length === 2) {
        kinds.ambiguous++;
        assert.deepEqual(r, { ok: false, reason: 'ambiguous', candidates: matches }, label);
      } else {
        kinds.nonexistent++;
        assert.equal(matches.length, 0, label);
        assert.deepEqual(r, { ok: false, reason: 'nonexistent' }, label);
        const shifted = resolveLocalDateTime(wDate, wTime, zone, EARLIER);
        assert.ok(shifted.ok && shifted.adjusted, label);
        // The shifted instant is after the requested wall time, by less than a day.
        const shiftedWall = shifted.ok ? local(shifted.instant, zone) : '';
        const delta = Date.parse(`${shiftedWall.replace(' ', 'T')}:00Z`) - wallMs;
        assert.ok(delta > 0 && delta <= DAY, `${label} shifted to ${shiftedWall}`);
      }
      checked++;
    }
  }
  assert.equal(checked, ZONES.length * 24);
  assert.ok(kinds.unique > 0 && kinds.ambiguous > 0 && kinds.nonexistent > 0, JSON.stringify(kinds));
});

const WD: Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** Naive day-by-day reference for the RRULE subset (see recurrence.ts for the semantics). */
function referenceDays(startDate: string, r: Recurrence, lastDate: string): string[] {
  const s = Date.parse(`${startDate}T00:00:00Z`);
  const sd = new Date(s);
  const wdOf = (ms: number) => (new Date(ms).getUTCDay() + 6) % 7;
  const weekStart = s - wdOf(s) * DAY;
  const days: string[] = [];
  let generated = 0;
  for (let t = s; isoDate(t) <= lastDate; t += DAY) {
    const d = new Date(t);
    const wd = WD[wdOf(t)]!;
    let match: boolean;
    if (t === s) match = true;
    else if (r.freq === 'daily') match = Math.round((t - s) / DAY) % r.interval === 0 && (!r.byWeekday || r.byWeekday.includes(wd));
    else if (r.freq === 'weekly') match = Math.floor(Math.round((t - weekStart) / DAY) / 7) % r.interval === 0 && (r.byWeekday ?? [WD[wdOf(s)]!]).includes(wd);
    else if (r.freq === 'monthly') {
      const months = (d.getUTCFullYear() - sd.getUTCFullYear()) * 12 + d.getUTCMonth() - sd.getUTCMonth();
      match = months % r.interval === 0 && (r.byWeekday ? r.byWeekday.includes(wd) : d.getUTCDate() === sd.getUTCDate());
    } else {
      const years = d.getUTCFullYear() - sd.getUTCFullYear();
      match = years % r.interval === 0 && (r.byWeekday ? r.byWeekday.includes(wd) : d.getUTCMonth() === sd.getUTCMonth() && d.getUTCDate() === sd.getUTCDate());
    }
    if (!match) continue;
    if (r.until && isoDate(t) > r.until) break;
    generated++;
    if (r.count !== undefined && generated > r.count) break;
    if (!(r.exceptions ?? []).includes(isoDate(t))) days.push(isoDate(t));
  }
  return days;
}

test('property: expandEvents matches a naive day-by-day RRULE reference (random series, zones, windows)', (t) => {
  const rnd = prng(42);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
  const zones = ['Europe/London', 'America/New_York', 'Australia/Sydney', 'Asia/Kolkata'];
  let compared = 0;
  for (let i = 0; i < 120; i++) {
    const zone = pick(zones);
    const startDate = isoDate(Date.UTC(2025, 0, 1) + Math.floor(rnd() * 700) * DAY);
    const time = `${pad(Math.floor(rnd() * 24))}:${pick(['00', '15', '30', '45'])}`;
    const durationMin = pick([15, 60, 90, 8 * 60, 10 * 60]);
    const freq = pick(['daily', 'weekly', 'monthly', 'yearly'] as const);
    const r: Recurrence = { freq, interval: 1 + Math.floor(rnd() * 3) };
    if (rnd() < 0.4 && freq !== 'yearly') r.byWeekday = WD.filter(() => rnd() < 0.35);
    if (r.byWeekday?.length === 0) delete r.byWeekday;
    const ending = rnd();
    if (ending < 0.33) r.count = 1 + Math.floor(rnd() * 40);
    else if (ending < 0.66) r.until = isoDate(Date.parse(`${startDate}T00:00:00Z`) + Math.floor(rnd() * 400) * DAY);
    const startRes = resolveLocalDateTime(startDate, time, zone, EARLIER);
    assert.ok(startRes.ok);
    const startMs = Date.parse(startRes.instant);
    const ev = timed(startRes.instant, new Date(startMs + durationMin * MIN).toISOString(), { zone, recurrence: r });
    const preview = expandEvents([ev], { start: startRes.instant, end: '2029-01-01T00:00:00Z' });
    if (preview.length > 2 && rnd() < 0.7) r.exceptions = [preview[1]!.occurrenceDate, preview[preview.length - 1]!.occurrenceDate];
    const from = startMs + Math.floor(rnd() * 200) * DAY - DAY / 2;
    const window = { start: new Date(from).toISOString(), end: new Date(from + (10 + Math.floor(rnd() * 200)) * DAY).toISOString() };

    const got = expandEvents([ev], window);
    // Reference instances: wall-clock start and nominal (wall-clock) end resolved
    // with the RFC 5545 defaults; the first instance keeps its stored instants.
    const ws = Date.parse(window.start);
    const we = Date.parse(window.end);
    const at = (wall: number) => {
      const r2 = resolveLocalDateTime(isoDate(wall), new Date(wall).toISOString().slice(11, 16), zone, EARLIER);
      assert.ok(r2.ok);
      return Date.parse(r2.instant);
    };
    const expected = referenceDays(startDate, r, isoDate(we + 2 * DAY))
      .map((d) => {
        if (d === startDate) return { d, s: startMs, e: startMs + durationMin * MIN };
        const wall = Date.parse(`${d}T${time}:00Z`);
        const s = at(wall);
        let e = at(wall + durationMin * MIN);
        if (e <= s) e = s + durationMin * MIN;
        return { d, s, e };
      })
      .filter((x) => x.s < we && x.e > ws)
      .map((x) => `${x.d}@${new Date(x.s).toISOString()}/${new Date(x.e).toISOString()}`);
    const label = `#${i} ${zone} ${startDate} ${time} ${JSON.stringify(r)} ${window.start}..${window.end}`;
    const gotPairs = got.map((o) => `${o.occurrenceDate}@${new Date(Date.parse(o.start)).toISOString()}/${new Date(Date.parse(o.end)).toISOString()}`);
    assert.deepEqual(gotPairs, expected, label);
    compared += got.length;
  }
  t.diagnostic(`compared ${compared} occurrences`);
  assert.ok(compared > 1000, `only ${compared} occurrences compared`);
});

test('property: detectClashes equals the O(n^2) brute force', () => {
  const rnd = prng(7);
  for (let round = 0; round < 30; round++) {
    const occ: Occurrence[] = [];
    const n = 5 + Math.floor(rnd() * 60);
    for (let i = 0; i < n; i++) {
      const s = Date.UTC(2026, 11, 1) + Math.floor(rnd() * 96) * 15 * MIN;
      const len = Math.floor(rnd() * 16) * 15 * MIN;
      occ.push({
        eventId: `e${i}`,
        calendarId: pickCalendar(rnd).id,
        title: 't',
        kind: 'other',
        allDay: rnd() < 0.1,
        start: new Date(s).toISOString(),
        end: new Date(s + len).toISOString(),
        zone: 'Europe/London',
        occurrenceDate: '2026-12-01',
      });
    }
    for (const ignoreAllDay of [false, true]) {
      const brute: string[] = [];
      const list = occ.filter((o) => !(ignoreAllDay && o.allDay));
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]!;
          const b = list[j]!;
          const ov = Math.min(Date.parse(a.end), Date.parse(b.end)) - Math.max(Date.parse(a.start), Date.parse(b.start));
          if (ov > 0) brute.push(`${[a.eventId, b.eventId].sort().join('+')}:${ov / MIN}`);
        }
      const got = detectClashes(occ, { ignoreAllDay }).map((c) => {
        assert.ok(Date.parse(c.a.start) <= Date.parse(c.b.start));
        return `${[c.a.eventId, c.b.eventId].sort().join('+')}:${c.overlapMinutes}`;
      });
      assert.deepEqual(got.sort(), brute.sort(), `round ${round}`);
    }
  }
});

function pickCalendar(rnd: () => number): Calendar {
  return CALENDARS[Math.floor(rnd() * CALENDARS.length)]!;
}

test('property: availability windows equal a minute-by-minute reference, including DST weeks', () => {
  const rnd = prng(1234);
  const exempt = /remote|home/i;
  for (let round = 0; round < 12; round++) {
    const startDate = ['2026-03-26', '2026-10-22', '2026-12-01'][round % 3]!;
    const firstDay = Date.parse(`${startDate}T00:00:00Z`);
    const rules = {
      wakeStart: `${pad(6 + Math.floor(rnd() * 4))}:${pick(rnd, ['00', '30'])}`,
      wakeEnd: `${pad(20 + Math.floor(rnd() * 4))}:${pick(rnd, ['00', '30'])}`,
      travelMinutes: pick(rnd, [0, 15, 30, 45]),
      restAfterNightMinutes: pick(rnd, [0, 240, 360]),
      minWindowMinutes: pick(rnd, [30, 60, 90]),
      travelExemptPattern: 'remote|home',
    };
    const occurrences: Occurrence[] = [];
    for (let i = 0; i < 25; i++) {
      const cal = pickCalendar(rnd);
      const s = firstDay - DAY + Math.floor(rnd() * 8 * 96) * 15 * MIN;
      const len = (1 + Math.floor(rnd() * 48)) * 15 * MIN;
      const kind = pick(rnd, ['shift', 'work', 'meeting', 'social'] as const);
      const o: Occurrence = {
        eventId: `r${round}-${i}`,
        calendarId: cal.id,
        title: 't',
        kind,
        allDay: rnd() < 0.08,
        start: new Date(s).toISOString(),
        end: new Date(s + len).toISOString(),
        zone: 'Europe/London',
        occurrenceDate: isoDate(s),
      };
      if (rnd() < 0.3) o.location = pick(rnd, ['Home office', 'Ward 7', 'remote']);
      occurrences.push(o);
    }
    const days = calculateAvailability({
      range: { startDate, endDate: isoDate(firstDay + 7 * DAY) },
      zone: 'Europe/London',
      occurrences,
      calendars: CALENDARS,
      coverage: [
        { userId: IDS.jamie, knownUntil: null },
        { userId: IDS.sam, knownUntil: null },
      ],
      rules,
    });
    assert.equal(days.length, 7);

    // Reference busy intervals.
    const busy = occurrences
      .filter((o) => !o.allDay)
      .map((o) => {
        const cal = CALENDARS.find((c) => c.id === o.calendarId)!;
        const workLike = cal.kind === 'work' && (o.kind === 'shift' || o.kind === 'work');
        const travel = workLike && !(o.location && exempt.test(o.location)) ? rules.travelMinutes : 0;
        const s = Date.parse(o.start);
        const e = Date.parse(o.end);
        const overnight = workLike && local(new Date(e - 1).toISOString()).slice(0, 10) > local(o.start).slice(0, 10);
        return { s: s - travel * MIN, e: e + (travel + (overnight ? rules.restAfterNightMinutes : 0)) * MIN };
      });
    for (const d of days) {
      const ws = resolveLocalDateTime(d.date, rules.wakeStart, 'Europe/London', EARLIER);
      const we = resolveLocalDateTime(d.date, rules.wakeEnd, 'Europe/London', EARLIER);
      assert.ok(ws.ok && we.ok);
      const runs: string[] = [];
      let runStart: number | null = null;
      for (let t = Date.parse(ws.instant); t <= Date.parse(we.instant); t += MIN) {
        const free = t < Date.parse(we.instant) && !busy.some((b) => b.s <= t && t < b.e);
        if (free && runStart === null) runStart = t;
        if (!free && runStart !== null) {
          if ((t - runStart) / MIN >= rules.minWindowMinutes) runs.push(`${new Date(runStart).toISOString()}/${new Date(t).toISOString()}`);
          runStart = null;
        }
      }
      const got = d.windows.map((w) => `${new Date(Date.parse(w.start)).toISOString()}/${new Date(Date.parse(w.end)).toISOString()}`);
      assert.deepEqual(got, runs, `round ${round} ${d.date} ${JSON.stringify(rules)}`);
      assert.equal(d.totalFreeMinutes, d.windows.reduce((n, w) => n + w.minutes, 0));
      assert.equal(d.status, d.totalFreeMinutes >= 180 ? 'good' : d.totalFreeMinutes > 0 ? 'limited' : 'none');
    }
  }
});

function pick<T>(rnd: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rnd() * xs.length)]!;
}
