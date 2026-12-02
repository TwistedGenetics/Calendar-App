// SYNTHETIC benchmark formats. One structured schedule per format is rendered as a
// table; ground truth comes from the structured schedule (never from the parser).
// All names and schedules are fictional.
import type { LocalDate } from '@synclife/contracts';
import { SAM_TEMPLATE, type ExpectedShift } from '../fixtures/rotas';
import type { HtmlStyle, TableSpec } from '../fixtures/builder';

export interface Entry {
  code: string;
  /** Printed times (override template); several = split shift. */
  times?: [string, string][];
}

export interface BenchFormat {
  name: string;
  description: string;
  spec: TableSpec;
  style: HtmlStyle;
  truth: ExpectedShift[];
  otherStaff: string[];
}

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const STAFF = ['ALEX P.', 'PRIYA K.', 'JORDAN T.', 'CASEY M.', 'RILEY B.'];

function days(start: LocalDate, n: number): LocalDate[] {
  return Array.from({ length: n }, (_, i) => new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
}
const dd = (d: LocalDate) => d.slice(8, 10);
const mm = (d: LocalDate) => d.slice(5, 7);
const dayNum = (d: LocalDate) => String(Number(dd(d)));

/** Deterministic schedule for the user and other staff. */
const PATTERN: Entry[] = [
  { code: 'E' }, { code: 'E' }, { code: 'L' }, { code: 'OFF' }, { code: 'N' }, { code: 'N' }, { code: 'OFF' },
  { code: 'LD' }, { code: 'E', times: [['08:00', '16:00']] }, { code: 'AL' }, { code: 'AL' }, { code: 'OFF' }, { code: 'L', times: [['12:00', '20:00']] }, { code: 'L' },
  { code: 'OFF' }, { code: 'N', times: [['20:00', '08:00']] }, { code: 'N' }, { code: 'OFF' }, { code: 'E' }, { code: 'LD' }, { code: 'SL' },
];
const OTHER: string[] = ['E', 'L', 'N', 'OFF', 'LD', 'E', 'OFF', 'L', 'AL', 'N'];

function truthFor(dates: LocalDate[], entries: Entry[]): ExpectedShift[] {
  return dates.flatMap((date, i): ExpectedShift[] => {
    const e = entries[i]!;
    const def = SAM_TEMPLATE.codes.find((c) => c.code === e.code)!;
    if (def.kind !== 'shift') return [{ date, kind: def.kind, code: e.code, start: null, end: null }];
    const ranges = e.times ?? [[def.start!, def.end!]];
    return ranges.map(([start, end]) => ({ date, kind: 'shift' as const, code: e.code, start, end, endsNextDay: end <= start }));
  });
}

const cellText = (e: Entry, compactTimes = false) => {
  if (!e.times) return e.code;
  const t = (x: string) => (compactTimes ? x.replace(':', '') : x);
  return `${e.code} ${e.times.map(([a, b]) => `${t(a)}-${t(b)}`).join(' / ')}`;
};

const others = (n: number, seed: number) => STAFF.map((label, s) => ({ label, cells: Array.from({ length: n }, (_, i) => OTHER[(i * 3 + s * 7 + seed) % OTHER.length]!) }));

/** A: two-week grid, month in the title, weekday line + day numbers, codes (overrides inline). */
function gridFormat(): BenchFormat {
  const dates = days('2026-12-07', 14);
  const entries = PATTERN.slice(0, 14);
  const rows = others(14, 1);
  rows.splice(2, 0, { label: 'SAM R.', cells: entries.map((e) => cellText(e)) });
  return {
    name: 'A-grid-two-week',
    description: 'Two-week grid (7-20 Dec 2026), "December 2026" title, separate weekday and day-number header lines, codes with two inline time overrides, 6 staff rows, Arial 15px, grey borders.',
    spec: { title: ['Ward 7 Nursing Rota - December 2026'], blocks: [{ weekdays: [...WEEK, ...WEEK], header: dates.map(dayNum), headerLabel: 'Name', rows }] },
    style: { fontSize: 15 },
    truth: truthFor(dates, entries),
    otherStaff: STAFF,
  };
}

/** B: three weekly blocks across the year end, "Mon 28/12" headers, captions only on weeks 1 and 3. */
function weeklyFormat(): BenchFormat {
  const dates = days('2026-12-28', 21);
  const entries = PATTERN.slice(0, 21);
  return {
    name: 'B-weekly-blocks-rollover',
    description: 'Three weekly blocks (28 Dec 2026 - 17 Jan 2027) with "Mon 28/12" headers, week-commencing captions on weeks 1 and 3, codes with three inline overrides (one overnight), 6 staff rows per week, Verdana 14px.',
    spec: {
      title: ['Community Team Rota'],
      blocks: [0, 1, 2].map((w) => {
        const wk = dates.slice(w * 7, w * 7 + 7);
        const rows = others(7, w + 3);
        rows.splice(1, 0, { label: 'Sam Roberts', cells: entries.slice(w * 7, w * 7 + 7).map((e) => cellText(e)) });
        return {
          ...(w !== 1 ? { caption: `Week commencing ${dayNum(wk[0]!)} ${MONTHS[Number(mm(wk[0]!)) - 1]} ${wk[0]!.slice(0, 4)}` } : {}),
          header: wk.map((d, i) => `${WEEK[i]} ${dd(d)}/${mm(d)}`),
          headerLabel: 'Staff',
          rows,
        };
      }),
    },
    style: { fontFamily: 'Verdana, DejaVu Sans, sans-serif', fontSize: 14 },
    truth: truthFor(dates, entries),
    otherStaff: STAFF,
  };
}

/** C: dense two-week table, "14-Dec" headers, compact 4-digit times on every shift, zebra rows, smaller font. */
function denseFormat(): BenchFormat {
  const dates = days('2026-12-14', 14);
  const entries = PATTERN.slice(7, 21).map((e) => {
    const def = SAM_TEMPLATE.codes.find((c) => c.code === e.code)!;
    return def.kind === 'shift' && !e.times ? { ...e, times: [[def.start!, def.end!]] as [string, string][] } : e;
  });
  const rows = others(14, 5);
  rows.splice(4, 0, { label: 'SAM R.', cells: entries.map((e) => cellText(e, true)) });
  return {
    name: 'C-dense-compact-times',
    description: 'Dense two-week table (14-27 Dec 2026), "14-Dec" style headers, a "14/12/2026 - 27/12/2026" title, every shift printed with compact times ("E 0700-1500"), zebra rows, Arial 12px.',
    spec: { title: ['Rota 14/12/2026 - 27/12/2026'], blocks: [{ header: dates.map((d) => `${dayNum(d)}-${MONTHS[Number(mm(d)) - 1]}`), headerLabel: 'Name', rows }] },
    style: { fontSize: 12, zebra: true },
    truth: truthFor(dates, entries),
    otherStaff: STAFF,
  };
}

/** D: personal four-week grid (one row per week, 'w/c' labels), the user's name in the title, a key in the footer. */
function personalFormat(): BenchFormat {
  const dates = days('2026-12-21', 28);
  const entries = [...PATTERN, ...PATTERN.slice(0, 7)];
  return {
    name: 'D-personal-weeks-key',
    description: 'Personal four-week grid (21 Dec 2026 - 17 Jan 2027): Mon..Sun columns, one row per week labelled "w/c 21/12/2026", "Rota for Sam Roberts" title, shift key in the footer, inline overrides, no other staff, Georgia 15px.',
    spec: {
      title: ['Rota for Sam Roberts', 'Ward 7 (synthetic)'],
      blocks: [
        {
          header: WEEK,
          headerLabel: 'Week',
          rows: [0, 1, 2, 3].map((w) => ({ label: `w/c ${dd(dates[w * 7]!)}/${mm(dates[w * 7]!)}/${dates[w * 7]!.slice(0, 4)}`, cells: entries.slice(w * 7, w * 7 + 7).map((e) => cellText(e)) })),
        },
      ],
      footer: ['Key: E Early 07:00-15:00, L Late 13:00-21:00, N Night 21:00-07:30, LD Long day 07:00-19:30, AL Annual leave, SL Study leave, OFF Rest day'],
    },
    style: { fontFamily: 'Georgia, DejaVu Serif, serif', fontSize: 15, labelWidth: 170 },
    truth: truthFor(dates, entries),
    otherStaff: [],
  };
}

export const BENCH_FORMATS: BenchFormat[] = [gridFormat(), weeklyFormat(), denseFormat(), personalFormat()];
