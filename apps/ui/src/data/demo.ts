// SYNTHETIC DEMONSTRATION DATA ONLY.
// Every event, place and person is fictional. The household, members and calendars
// are the shared contract fixtures (@synclife/contracts/fixtures); the events are
// generated relative to the current week by data/seed.ts so the prototype always
// looks populated. Never replace this with real schedules or rota content
// (README: public repo, synthetic fixtures only).
import { CALENDARS, IDS, MEMBERS as FIXTURE_MEMBERS } from '@synclife/contracts/fixtures';
import type { LocalDate } from '@synclife/contracts';
import { startOfWeek } from '../domain/dates';
import { addLocalDays, localDateOf, mondayOf } from '../domain/zoned';
import type { CalendarDef, CalendarId, Member, TogetherSettings, UserId } from '../domain/types';
import type { Coverage } from '../domain/together';

/** Zone the synthetic household plans in (contract default). */
export const DEMO_ZONE = 'Europe/London';

/** Demo sign-in: which contract user each "Viewing as" choice authenticates as. */
export const DEMO_USER_IDS: Record<UserId, string> = { jamie: IDS.jamie, sam: IDS.sam };
/** A user outside the household, for authorisation tests. */
export const DEMO_OUTSIDER_ID = IDS.outsider;

function member(slot: UserId, index: 0 | 1): Member {
  const m = FIXTURE_MEMBERS[index];
  return { id: slot, name: m.displayName, initials: m.initials };
}

/** Display names and initials of the synthetic household (contract fixture members, in order). */
export const MEMBERS: Record<UserId, Member> = {
  jamie: member('jamie', 0),
  sam: member('sam', 1),
};

function calendarDef(slot: CalendarId, contractId: string): CalendarDef {
  const c = CALENDARS.find((cal) => cal.id === contractId)!;
  return {
    id: slot,
    contractId: c.id,
    revision: c.revision,
    name: c.name,
    kind: c.kind,
    ownerId: c.kind === 'work' ? (c.ownerId === IDS.jamie ? 'jamie' : 'sam') : null,
    colour: c.color,
    defaultColour: c.color,
    visible: true,
  };
}

/**
 * Calendar identity colours from docs/DESIGN.md (via the contract fixtures). Shown
 * until the repository adapter's calendars arrive, which then replace them.
 */
export const DEFAULT_CALENDARS: Record<CalendarId, CalendarDef> = {
  'jamie-work': calendarDef('jamie-work', IDS.jamieWork),
  'sam-work': calendarDef('sam-work', IDS.samWork),
  family: calendarDef('family', IDS.family),
};

export const CALENDAR_ORDER: CalendarId[] = ['jamie-work', 'sam-work', 'family'];

export const DEFAULT_TOGETHER: TogetherSettings = {
  wakeStart: 8 * 60,
  wakeEnd: 22 * 60 + 30,
  commuteMinutes: 30,
  restAfterNightMinutes: 6 * 60,
  minWindowMinutes: 60,
};

export interface ShiftCodeDef {
  code: string;
  title: string;
  start: number | null;
  end: number | null;
  breakMinutes: number;
  kind: 'shift' | 'off' | 'leave';
}

/** Synthetic employer template (user-editable in a later phase). */
export const SHIFT_TEMPLATE: { name: string; codes: ShiftCodeDef[] } = {
  name: 'Demo rota template (E / L / N / LD / OFF / AL)',
  codes: [
    { code: 'E', title: 'Early', start: 7 * 60, end: 15 * 60, breakMinutes: 30, kind: 'shift' },
    { code: 'L', title: 'Late', start: 13 * 60 + 30, end: 21 * 60 + 30, breakMinutes: 30, kind: 'shift' },
    { code: 'N', title: 'Night', start: 21 * 60, end: 7 * 60 + 30, breakMinutes: 45, kind: 'shift' },
    { code: 'LD', title: 'Long day', start: 7 * 60 + 30, end: 20 * 60, breakMinutes: 60, kind: 'shift' },
    { code: 'OFF', title: 'Rest day', start: null, end: null, breakMinutes: 0, kind: 'off' },
    { code: 'AL', title: 'Annual leave', start: null, end: null, breakMinutes: 0, kind: 'leave' },
  ],
};

export function shiftDef(code: string | null): ShiftCodeDef | undefined {
  return SHIFT_TEMPLATE.codes.find((c) => c.code === code);
}

/** 14-day synthetic cycle for Sam's rota, anchored on a Monday. */
export const SAM_CYCLE = ['E', 'E', 'L', 'L', 'OFF', 'OFF', 'N', 'N', 'N', 'OFF', 'OFF', 'LD', 'LD', 'OFF'] as const;

export function demoAnchor(today: Date): Date {
  return startOfWeek(today);
}

/** Monday of the current week in the household zone. */
export function demoAnchorDate(now: Date): LocalDate {
  return mondayOf(localDateOf(now, DEMO_ZONE));
}

/** Sam's published rota ends on Sunday of next week; later days are unknown (not free). */
export const SAM_COVERAGE_DAYS = 13;
export function demoCoverage(now: Date): Coverage {
  return { jamie: null, sam: addLocalDays(demoAnchorDate(now), SAM_COVERAGE_DAYS) };
}
