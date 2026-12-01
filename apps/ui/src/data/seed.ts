// SYNTHETIC DEMONSTRATION DATA ONLY - the demo schedule as contract CalendarEvents
// (UUIDs, UTC instants, zone Europe/London), generated around the current week so
// the prototype always looks populated. December 2026 matches the owner's mockup
// exactly (data/pattern.ts); other dates follow a repeating rota pattern. Every
// event, place and person is fictional.
import { HOUSEHOLD, IDS } from '@synclife/contracts/fixtures';
import type { AllDayEvent, CalendarEvent, EventKind, Instant, LocalDate, TimedEvent } from '@synclife/contracts';
import { addLocalDays, localDaysBetween, minutesToTime, resolveWallClock, LENIENT_DST } from '../domain/zoned';
import type { UserId } from '../domain/types';
import { DEMO_ZONE, demoAnchorDate, SAM_COVERAGE_DAYS, shiftDef, WORK_LOCATION } from './demo';
import { familyPlansFor, shiftCodeFor } from './pattern';
import type { MockWorld } from '../adapters/mockRepository';
import { fixtureWorld } from './world';

/** Deterministic seed IDs: RFC 4122 shaped, variant "a" so they never collide with the shared fixtures' variant "8". */
export const seedId = (n: number): string => `00000000-0000-4000-a000-${n.toString(16).padStart(12, '0')}`;

type CalSlot = 'jamie-work' | 'sam-work' | 'family';
const CAL: Record<CalSlot, string> = { 'jamie-work': IDS.jamieWork, 'sam-work': IDS.samWork, family: IDS.family };
const WORK: Record<UserId, CalSlot> = { jamie: 'jamie-work', sam: 'sam-work' };

type Extra = Partial<Pick<CalendarEvent, 'location' | 'notes' | 'breakMinutes' | 'shiftCode' | 'createdBy'>>;

/** Days before and after this week's Monday that the demo covers. */
export const SEED_DAYS_BEFORE = 35;
export const SEED_DAYS_AFTER = 70;

function at(date: LocalDate, minutes: number): Instant {
  const r = resolveWallClock(date, minutesToTime(minutes), DEMO_ZONE, LENIENT_DST);
  if (!r.ok) throw new Error(`seed: cannot resolve ${date} ${minutes}`);
  return r.instant;
}

/** Synthetic events for the household around the week containing `now`. */
export function buildSeedEvents(now: Date): CalendarEvent[] {
  const ws = demoAnchorDate(now);
  const samKnownUntil = addLocalDays(ws, SAM_COVERAGE_DAYS);
  const createdAt = at(addLocalDays(ws, -42), 9 * 60);
  const events: CalendarEvent[] = [];
  let n = 0;
  const meta = (by: string) => ({ householdId: HOUSEHOLD.id, revision: 1, createdBy: by, updatedBy: by, createdAt, updatedAt: createdAt });
  const author = (slot: CalSlot) => (slot === 'sam-work' ? IDS.sam : IDS.jamie);
  const clean = (extra: Extra) => Object.fromEntries(Object.entries(extra).filter(([k, v]) => v !== undefined && k !== 'createdBy'));

  const timed = (slot: CalSlot, day: LocalDate, startMin: number, endMin: number, title: string, kind: EventKind, extra: Extra = {}) => {
    const endDay = endMin <= startMin ? addLocalDays(day, 1) : day;
    const e: TimedEvent = {
      id: seedId(++n),
      calendarId: CAL[slot],
      title,
      kind,
      timing: 'timed',
      start: at(day, startMin),
      end: at(endDay, endMin),
      zone: DEMO_ZONE,
      ...clean(extra),
      ...meta(extra.createdBy ?? author(slot)),
    };
    events.push(e);
  };
  const allDay = (slot: CalSlot, first: LocalDate, title: string, kind: EventKind, extra: Extra = {}) => {
    const e: AllDayEvent = {
      id: seedId(++n),
      calendarId: CAL[slot],
      title,
      kind,
      timing: 'all-day',
      startDate: first,
      endDate: addLocalDays(first, 1),
      zone: DEMO_ZONE,
      ...clean(extra),
      ...meta(extra.createdBy ?? author(slot)),
    };
    events.push(e);
  };

  for (let i = -SEED_DAYS_BEFORE; i < SEED_DAYS_AFTER; i++) {
    const day = addLocalDays(ws, i);
    for (const person of ['jamie', 'sam'] as const) {
      // Sam's published rota ends at the coverage date: later days are unknown.
      if (person === 'sam' && localDaysBetween(samKnownUntil, day) > 0) continue;
      const def = shiftDef(shiftCodeFor(person, day));
      if (!def) continue;
      if (def.kind === 'shift' && def.start !== null && def.end !== null) {
        timed(WORK[person], day, def.start, def.end, def.title, 'shift', { location: WORK_LOCATION[person], breakMinutes: def.breakMinutes, shiftCode: def.code });
      } else {
        // A rota rest day the employer published explicitly ("Sam – OFF").
        allDay(WORK[person], day, def.title, def.kind === 'leave' ? 'leave' : 'other', { shiftCode: def.code });
      }
    }
    for (const plan of familyPlansFor(day)) {
      const extra: Extra = { location: plan.location, notes: plan.notes };
      if (plan.start !== undefined && plan.end !== undefined) timed('family', day, plan.start, plan.end, plan.title, plan.kind, extra);
      else allDay('family', day, plan.title, plan.kind, extra);
    }
  }
  return events;
}

/** The synthetic world the UI's mock repository serves: fixture household plus the demo schedule. */
export function createDemoWorld(now: Date): MockWorld {
  return fixtureWorld(buildSeedEvents(now));
}
