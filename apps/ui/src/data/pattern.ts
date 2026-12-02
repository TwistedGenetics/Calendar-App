// SYNTHETIC DEMONSTRATION DATA ONLY: the household's rota pattern and shared plans.
//
// December 2026 (the five-week month grid from Mon 30 Nov to Sun 3 Jan) reproduces
// EXACTLY the events in the owner's mockup (docs/design/README.md, "Synthetic data
// shown in the mockup"). Every other date follows a repeating four-week pattern so
// the prototype looks populated whatever the current date. Labels and shifts in
// the mockup are fictional; nothing here is a real schedule.
import type { EventKind, LocalDate } from '@synclife/contracts';
import { localDaysBetween } from '../domain/zoned';
import type { UserId } from '../domain/types';

export interface FamilyPlan {
  title: string;
  kind: EventKind;
  /** Minutes after midnight; omitted for all-day plans. */
  start?: number;
  end?: number;
  location?: string;
  notes?: string;
}

const H = 60;

/** Mon 30 Nov 2026 to Sun 3 Jan 2027: what the mockup's month grid shows (plus two hidden January nights). */
export const MOCKUP_RANGE = { first: '2026-11-30', last: '2027-01-03' } as const;

const MOCKUP_SHIFTS: Record<UserId, Record<LocalDate, string>> = {
  jamie: {
    '2026-12-01': 'D',
    '2026-12-04': 'D',
    '2026-12-09': 'N',
    '2026-12-11': 'N',
    '2026-12-15': 'OFF',
    '2026-12-18': 'D',
    '2026-12-23': 'D',
    '2026-12-28': 'D',
  },
  sam: {
    '2026-12-03': 'L',
    '2026-12-08': 'D',
    '2026-12-14': 'OFF',
    '2026-12-17': 'D',
    '2026-12-22': 'L',
    '2026-12-29': 'D',
    // Outside the month (not drawn in the December grid): the last published week
    // ends with two nights, which Sam's sample rota then changes and confirms.
    '2027-01-02': 'N',
    '2027-01-03': 'N',
  },
};

const MOCKUP_FAMILY: Record<LocalDate, FamilyPlan[]> = {
  '2026-12-06': [{ title: 'Cinema', kind: 'social', start: 19 * H, end: 22 * H, location: 'Picturehouse' }],
  '2026-12-12': [{ title: 'BBQ', kind: 'social', start: 13 * H, end: 17 * H, location: 'Home', notes: 'Winter BBQ with the neighbours.' }],
  '2026-12-24': [{ title: 'Xmas Eve', kind: 'holiday' }],
  '2026-12-25': [{ title: 'Christmas Day', kind: 'holiday' }],
  '2026-12-31': [{ title: 'NYE @ Home', kind: 'social' }],
};

/** Repeating pattern for every other date: 28 days from this Monday. */
const CYCLE_ANCHOR: LocalDate = '2027-01-04';
const CYCLES: Record<UserId, readonly (string | null)[]> = {
  // prettier-ignore
  jamie: [
    'D', 'D', null, null, 'L', 'L', null,
    null, 'N', 'N', null, null, null, 'D',
    'D', null, null, 'D', 'D', null, null,
    'L', 'L', null, 'N', 'N', null, null,
  ],
  // prettier-ignore
  sam: [
    null, null, 'L', 'L', null, 'D', 'D',
    'D', 'D', null, null, 'N', 'N', null,
    null, 'L', 'L', null, null, null, null,
    'D', null, 'D', null, null, 'L', 'L',
  ],
};

const CYCLE_FAMILY: Record<number, FamilyPlan[]> = {
  6: [{ title: 'Sunday lunch', kind: 'social', start: 13 * H, end: 15 * H + 30, location: 'Mum & Dad’s' }],
  12: [{ title: 'Food shop', kind: 'household', start: 10 * H, end: 11 * H, location: 'Market Hall' }],
  19: [{ title: 'Cinema', kind: 'social', start: 19 * H, end: 22 * H, location: 'Picturehouse' }],
  24: [{ title: 'Dinner with friends', kind: 'social', start: 19 * H + 30, end: 22 * H, location: 'Bella Cucina' }],
};

const inMockup = (date: LocalDate) => date >= MOCKUP_RANGE.first && date <= MOCKUP_RANGE.last;
const cycleIndex = (date: LocalDate) => ((localDaysBetween(CYCLE_ANCHOR, date) % 28) + 28) % 28;

/** Shift code a partner works on a date (D, L, N, OFF) or null for no rota entry. */
export function shiftCodeFor(person: UserId, date: LocalDate): string | null {
  if (inMockup(date)) return MOCKUP_SHIFTS[person][date] ?? null;
  return CYCLES[person][cycleIndex(date)] ?? null;
}

/** Shared family plans on a date. */
export function familyPlansFor(date: LocalDate): FamilyPlan[] {
  if (inMockup(date)) return MOCKUP_FAMILY[date] ?? [];
  const md = date.slice(5);
  if (md === '12-25') return [{ title: 'Christmas Day', kind: 'holiday' }];
  if (md === '12-24') return [{ title: 'Xmas Eve', kind: 'holiday' }];
  return CYCLE_FAMILY[cycleIndex(date)] ?? [];
}
