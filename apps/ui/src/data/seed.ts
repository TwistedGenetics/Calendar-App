// SYNTHETIC DEMONSTRATION DATA ONLY - the Phase 1 demo schedule as contract
// CalendarEvents (UUIDs, UTC instants, zone Europe/London), generated relative to
// the current week so the prototype always looks populated. Every event, place and
// person is fictional. Same events, times and order as Phase 1, so the approved
// screenshots are unchanged.
import { HOUSEHOLD, IDS } from '@synclife/contracts/fixtures';
import type { AllDayEvent, CalendarEvent, EventKind, Instant, LocalDate, TimedEvent } from '@synclife/contracts';
import { addLocalDays, localDaysBetween, minutesToTime, resolveWallClock, weekdayMon0, LENIENT_DST } from '../domain/zoned';
import { DEMO_ZONE, demoAnchorDate, SAM_COVERAGE_DAYS, SAM_CYCLE, shiftDef } from './demo';
import type { MockWorld } from '../adapters/mockRepository';
import { fixtureWorld } from './world';

/** Deterministic seed IDs: RFC 4122 shaped, variant "a" so they never collide with the shared fixtures' variant "8". */
export const seedId = (n: number): string => `00000000-0000-4000-a000-${n.toString(16).padStart(12, '0')}`;

type CalSlot = 'jamie-work' | 'sam-work' | 'family';
const CAL: Record<CalSlot, string> = { 'jamie-work': IDS.jamieWork, 'sam-work': IDS.samWork, family: IDS.family };

type Extra = Partial<Pick<CalendarEvent, 'location' | 'notes' | 'breakMinutes' | 'shiftCode' | 'createdBy'>>;

function at(date: LocalDate, minutes: number): Instant {
  const r = resolveWallClock(date, minutesToTime(minutes), DEMO_ZONE, LENIENT_DST);
  if (!r.ok) throw new Error(`seed: cannot resolve ${date} ${minutes}`);
  return r.instant;
}

function christmasClosure(date: LocalDate): boolean {
  const [, m, d] = date.split('-').map(Number);
  return (m === 12 && d! >= 24) || (m === 1 && d === 1);
}

/** Synthetic events for the household around the week containing `now`. */
export function buildSeedEvents(now: Date): CalendarEvent[] {
  const ws = demoAnchorDate(now);
  const year = Number(ws.slice(0, 4));
  const createdAt = at(addLocalDays(ws, -42), 9 * 60);
  const events: CalendarEvent[] = [];
  let n = 0;
  const meta = (by: string) => ({ householdId: HOUSEHOLD.id, revision: 1, createdBy: by, updatedBy: by, createdAt, updatedAt: createdAt });
  const author = (slot: CalSlot) => (slot === 'sam-work' ? IDS.sam : IDS.jamie);
  const clean = (extra: Extra) => Object.fromEntries(Object.entries(extra).filter(([k, v]) => v !== undefined && k !== 'createdBy'));

  const timed = (slot: CalSlot, offset: number, startMin: number, endMin: number, title: string, kind: EventKind, extra: Extra = {}) => {
    const day = addLocalDays(ws, offset);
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
  const allDay = (slot: CalSlot, first: LocalDate, days: number, title: string, kind: EventKind, extra: Extra = {}) => {
    const e: AllDayEvent = {
      id: seedId(++n),
      calendarId: CAL[slot],
      title,
      kind,
      timing: 'all-day',
      startDate: first,
      endDate: addLocalDays(first, days),
      zone: DEMO_ZONE,
      ...clean(extra),
      ...meta(extra.createdBy ?? author(slot)),
    };
    events.push(e);
  };

  // Jamie Work: regular hybrid pattern, open-ended (always "known").
  for (let i = -35; i < 70; i++) {
    const day = addLocalDays(ws, i);
    const dow = weekdayMon0(day);
    if (dow > 4 || christmasClosure(day)) continue;
    if (dow === 1 || dow === 3) {
      timed('jamie-work', i, 8 * 60 + 30, 16 * 60 + 30, 'Remote', 'work', { location: 'Home (remote)', breakMinutes: 30 });
    } else {
      timed('jamie-work', i, 9 * 60, 17 * 60 + 30, 'Office', 'work', { location: 'Canal Street office', breakMinutes: 30 });
    }
  }
  timed('jamie-work', 1, 10 * 60, 11 * 60 + 30, 'Quarterly planning', 'meeting', { location: 'Video call' });
  timed('jamie-work', 3, 13 * 60, 15 * 60 + 30, 'Client workshop', 'meeting', { location: 'Northgate studio' });
  timed('jamie-work', 9, 14 * 60, 15 * 60, '1:1 review', 'meeting', { location: 'Room 2' });
  timed('jamie-work', -6, 15 * 60, 16 * 60, 'Team retro', 'meeting', { location: 'Room 2' });

  // Christmas closure as an all-day leave marker on Jamie Work (synthetic).
  for (const y of [year - 1, year]) {
    const start = `${y}-12-24`;
    const offset = localDaysBetween(ws, start);
    if (offset > -40 && offset < 70) allDay('jamie-work', start, 9, 'Christmas leave', 'leave');
  }

  // Sam Work: rota shifts from the synthetic cycle, known only up to the coverage date.
  for (let i = -14; i <= SAM_COVERAGE_DAYS; i++) {
    const def = shiftDef(SAM_CYCLE[((i % 14) + 14) % 14]!);
    if (!def || def.kind !== 'shift' || def.start === null || def.end === null) continue;
    timed('sam-work', i, def.start, def.end, def.title, 'shift', { location: 'Ward 7', breakMinutes: def.breakMinutes, shiftCode: def.code });
  }
  allDay('sam-work', addLocalDays(ws, -10), 1, 'Training day', 'leave', { notes: 'Synthetic mandatory training marker.' });

  // Family: shared plans (both partners can edit).
  for (let w = -5; w < 10; w++) timed('family', w * 7 + 2, 20 * 60, 20 * 60 + 15, 'Bins out', 'household', { location: 'Home' });
  timed('family', 1, 8 * 60, 10 * 60, 'Boiler service', 'household', { location: 'Home', notes: 'Engineer arrives in the 08:00-10:00 slot.' });
  timed('family', 3, 19 * 60 + 30, 22 * 60, 'Dinner: Alex & Priya', 'social', { location: 'Bella Cucina' });
  allDay('family', addLocalDays(ws, 4), 1, 'Priya’s birthday', 'birthday');
  timed('family', 5, 9 * 60, 10 * 60, 'Parkrun', 'social', { location: 'Riverside park' });
  timed('family', 5, 11 * 60, 12 * 60, 'Food shop', 'household', { location: 'Market Hall' });
  timed('family', 6, 13 * 60, 16 * 60 + 30, 'Sunday lunch', 'social', { location: 'Mum & Dad’s, Oak Lane' });
  timed('family', 8, 16 * 60, 16 * 60 + 40, 'Dentist', 'appointment', { location: 'High Street Dental', notes: 'Check-up for Jamie.' });
  timed('family', 10, 20 * 60, 22 * 60 + 30, 'Cinema', 'social', { location: 'Picturehouse' });
  allDay('family', addLocalDays(ws, 12), 2, 'Lake District trip', 'holiday', { location: 'Keswick' });
  timed('family', 16, 8 * 60 + 30, 9 * 60 + 30, 'Car MOT', 'household', { location: 'Station Road Garage' });
  timed('family', 19, 14 * 60, 17 * 60, 'Christmas market', 'social', { location: 'City centre' });
  timed('family', -9, 10 * 60, 12 * 60, 'Garden centre', 'household');
  timed('family', -3, 19 * 60, 21 * 60, 'Quiz night', 'social', { location: 'The Crown' });
  timed('family', -1, 12 * 60, 14 * 60, 'Brunch with Chris', 'social', { location: 'Café Nero' });
  for (const y of [year - 1, year, year + 1]) {
    const xmas = `${y}-12-25`;
    const offset = localDaysBetween(ws, xmas);
    if (offset > -40 && offset < 70) {
      allDay('family', xmas, 1, 'Christmas Day', 'holiday');
      allDay('family', addLocalDays(xmas, 1), 1, 'Boxing Day', 'holiday');
      timed('family', offset + 6, 20 * 60, 60, 'NYE party', 'social', { location: 'Sophie’s flat', createdBy: IDS.sam });
    }
  }
  return events;
}

/** The synthetic world the UI's mock repository serves: fixture household plus the demo schedule. */
export function createDemoWorld(now: Date): MockWorld {
  return fixtureWorld(buildSeedEvents(now));
}
