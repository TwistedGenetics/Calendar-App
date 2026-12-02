// Benchmark metrics: per-field precision/recall and exact date/time accuracy of a
// DraftBatch against ground truth for the user's row. Pure functions.
import type { DraftBatch, DraftShift } from '@synclife/contracts';
import type { ExpectedShift } from '../fixtures/rotas';

export const FIELDS = ['date', 'kind', 'code', 'start', 'end'] as const;
export type Field = (typeof FIELDS)[number];

export interface FieldScore {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
}

export interface Scores {
  truthEntries: number;
  predictedEntries: number;
  fields: Record<Field, FieldScore>;
  /** Truth entries whose prediction matches date, kind, code, start, end and endsNextDay exactly. */
  exactEntries: number;
  exactEntryRate: number;
  /** Truth shifts (with times) whose date, start, end and endsNextDay are all exactly right. */
  exactDateTime: number;
  shiftsWithTimes: number;
  exactDateTimeRate: number | null;
  /** Exact AND no unresolved fields: importable without edits. */
  importableAsIs: number;
  /** Non-null predicted values that are wrong (the dangerous kind of error). */
  wrongValues: number;
  /** Predicted entries flagged unresolved (need the user's answer). */
  unresolvedEntries: number;
  /** Details of every wrong non-null value. */
  wrong: { date: string | null; field: Field; predicted: string; truth: string | null }[];
}

const ratio = (a: number, b: number): number | null => (b === 0 ? null : a / b);

function predictedValue(s: DraftShift, f: Field): string | null {
  if (f === 'kind') return s.kind === 'unknown' ? null : s.kind;
  return s[f].value as string | null;
}

/** Pairs predictions with truth by date (within a date, in order). Undated predictions stay unpaired. */
export function pair(batch: DraftBatch, truth: ExpectedShift[]): { t: ExpectedShift | null; p: DraftShift | null }[] {
  const byDate = new Map<string, DraftShift[]>();
  for (const s of batch.shifts) {
    if (s.date.value !== null) byDate.set(s.date.value, [...(byDate.get(s.date.value) ?? []), s]);
  }
  const pairs: { t: ExpectedShift | null; p: DraftShift | null }[] = [];
  const truthByDate = new Map<string, ExpectedShift[]>();
  for (const t of truth) truthByDate.set(t.date, [...(truthByDate.get(t.date) ?? []), t]);
  for (const [date, ts] of truthByDate) {
    const ps = [...(byDate.get(date) ?? [])].sort((a, b) => (a.start.value ?? '').localeCompare(b.start.value ?? ''));
    const sortedT = [...ts].sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));
    const n = Math.max(ps.length, sortedT.length);
    for (let i = 0; i < n; i++) pairs.push({ t: sortedT[i] ?? null, p: ps[i] ?? null });
    byDate.delete(date);
  }
  for (const ps of byDate.values()) for (const p of ps) pairs.push({ t: null, p });
  // Drafts whose date is unknown (unresolved) are aligned with a truth entry nothing else
  // matched, chosen between the dates of the nearest dated drafts before and after them in
  // reading order, so their other fields are still scored; the null date counts as a miss.
  const unmatchedTruth = pairs.filter((x) => x.t && !x.p);
  batch.shifts.forEach((p, i) => {
    if (p.date.value !== null) return;
    const before = batch.shifts.slice(0, i).reverse().find((s) => s.date.value !== null)?.date.value ?? '0000-00-00';
    const after = batch.shifts.slice(i + 1).find((s) => s.date.value !== null)?.date.value ?? '9999-99-99';
    const k = unmatchedTruth.findIndex((x) => x.t!.date > before && x.t!.date < after);
    if (k >= 0) {
      unmatchedTruth[k]!.p = p;
      unmatchedTruth.splice(k, 1);
    } else pairs.push({ t: null, p });
  });
  return pairs;
}

export function score(batch: DraftBatch, truth: ExpectedShift[]): Scores {
  const pairs = pair(batch, truth);
  const fields = Object.fromEntries(FIELDS.map((f) => [f, { tp: 0, fp: 0, fn: 0, precision: null, recall: null }])) as Record<Field, FieldScore>;
  let exactEntries = 0;
  let exactDateTime = 0;
  let importableAsIs = 0;
  let wrongValues = 0;
  const wrong: Scores['wrong'] = [];
  for (const { t, p } of pairs) {
    for (const f of FIELDS) {
      const pv = p ? predictedValue(p, f) : null;
      const tv = t ? (t[f] as string | null) : null;
      if (pv !== null && tv !== null && pv === tv) fields[f].tp++;
      else {
        if (pv !== null) {
          fields[f].fp++;
          wrongValues++;
          wrong.push({ date: t?.date ?? p?.date.value ?? null, field: f, predicted: pv, truth: tv });
        }
        if (tv !== null) fields[f].fn++;
      }
    }
    if (t && p) {
      const same = FIELDS.every((f) => predictedValue(p, f) === (t[f] ?? null)) && p.endsNextDay === (t.endsNextDay ?? false);
      if (same) {
        exactEntries++;
        if (!p.unresolved.length) importableAsIs++;
      }
      if (t.start && t.end && p.date.value === t.date && p.start.value === t.start && p.end.value === t.end && p.endsNextDay === (t.endsNextDay ?? false)) exactDateTime++;
    }
  }
  for (const f of FIELDS) {
    const s = fields[f];
    s.precision = ratio(s.tp, s.tp + s.fp);
    s.recall = ratio(s.tp, s.tp + s.fn);
  }
  const shiftsWithTimes = truth.filter((t) => t.start && t.end).length;
  return {
    truthEntries: truth.length,
    predictedEntries: batch.shifts.length,
    fields,
    exactEntries,
    exactEntryRate: exactEntries / Math.max(1, truth.length),
    exactDateTime,
    shiftsWithTimes,
    exactDateTimeRate: ratio(exactDateTime, shiftsWithTimes),
    importableAsIs,
    wrongValues,
    unresolvedEntries: batch.shifts.filter((s) => s.unresolved.length).length,
    wrong,
  };
}
