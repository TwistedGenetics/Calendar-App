// SYNTHETIC DEMONSTRATION DATA ONLY.
// Every event, place and person below is fictional and generated relative to the
// current week so the prototype always looks populated. Never replace this with
// real schedules or rota content (README: public repo, synthetic fixtures only).
import { addDays, atTime, dateKey, startOfDay, startOfWeek } from '../domain/dates';
import type { CalEvent, CalendarDef, CalendarId, Member, TogetherSettings, UserId } from '../domain/types';
import type { Coverage } from '../domain/together';

export const MEMBERS: Record<UserId, Member> = {
  jamie: { id: 'jamie', name: 'Jamie', initials: 'J' },
  sam: { id: 'sam', name: 'Sam', initials: 'S' },
};

/** Calendar identity colours from docs/DESIGN.md. */
export const DEFAULT_CALENDARS: Record<CalendarId, CalendarDef> = {
  'jamie-work': {
    id: 'jamie-work',
    name: 'Jamie Work',
    kind: 'work',
    ownerId: 'jamie',
    colour: '#4389EE',
    defaultColour: '#4389EE',
    visible: true,
  },
  'sam-work': {
    id: 'sam-work',
    name: 'Sam Work',
    kind: 'work',
    ownerId: 'sam',
    colour: '#A16CE5',
    defaultColour: '#A16CE5',
    visible: true,
  },
  family: {
    id: 'family',
    name: 'Family',
    kind: 'family',
    ownerId: null,
    colour: '#32B99B',
    defaultColour: '#32B99B',
    visible: true,
  },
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

/** Sam's published rota ends on Sunday of next week; later days are unknown (not free). */
export const SAM_COVERAGE_DAYS = 13;
export function demoCoverage(today: Date): Coverage {
  return { jamie: null, sam: addDays(demoAnchor(today), SAM_COVERAGE_DAYS) };
}

export function shiftEvent(day: Date, def: ShiftCodeDef, calendarId: CalendarId, authorId: UserId, id: string): CalEvent {
  const start = atTime(day, def.start ?? 0);
  const endDay = def.end !== null && def.start !== null && def.end <= def.start ? addDays(day, 1) : day;
  return {
    id,
    calendarId,
    title: def.title,
    type: 'shift',
    start,
    end: atTime(endDay, def.end ?? 0),
    location: 'Ward 7',
    breakMinutes: def.breakMinutes,
    shiftCode: def.code,
    authorId,
  };
}

function inChristmasClosure(d: Date): boolean {
  const m = d.getMonth();
  const day = d.getDate();
  return (m === 11 && day >= 24) || (m === 0 && day === 1);
}

export function buildDemoEvents(today: Date): CalEvent[] {
  const ws = demoAnchor(today);
  const events: CalEvent[] = [];
  let n = 0;
  const id = (cal: string, d: Date) => `demo-${cal}-${dateKey(d)}-${n++}`;
  const timed = (
    calendarId: CalendarId,
    offset: number,
    startMin: number,
    endMin: number,
    title: string,
    type: CalEvent['type'],
    extra: Partial<CalEvent> = {},
  ) => {
    const day = addDays(ws, offset);
    const end = endMin <= startMin ? atTime(addDays(day, 1), endMin) : atTime(day, endMin);
    events.push({
      id: id(calendarId, day),
      calendarId,
      title,
      type,
      start: atTime(day, startMin),
      end,
      authorId: calendarId === 'sam-work' ? 'sam' : 'jamie',
      ...extra,
    });
  };
  const allDay = (
    calendarId: CalendarId,
    first: Date,
    days: number,
    title: string,
    type: CalEvent['type'],
    extra: Partial<CalEvent> = {},
  ) => {
    const start = startOfDay(first);
    events.push({
      id: id(calendarId, start),
      calendarId,
      title,
      type,
      start,
      end: addDays(start, days),
      allDay: true,
      authorId: calendarId === 'sam-work' ? 'sam' : 'jamie',
      ...extra,
    });
  };

  // Jamie Work: regular hybrid pattern, open-ended (always "known").
  for (let i = -35; i < 70; i++) {
    const day = addDays(ws, i);
    const dow = (day.getDay() + 6) % 7;
    if (dow > 4 || inChristmasClosure(day)) continue;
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
  for (const year of [ws.getFullYear() - 1, ws.getFullYear()]) {
    const start = new Date(year, 11, 24);
    const offset = Math.round((start.getTime() - ws.getTime()) / 86_400_000);
    if (offset > -40 && offset < 70) allDay('jamie-work', start, 9, 'Christmas leave', 'leave');
  }

  // Sam Work: rota shifts from the synthetic cycle, known only up to the coverage date.
  const coverageEnd = addDays(ws, SAM_COVERAGE_DAYS);
  for (let i = -14; addDays(ws, i) <= coverageEnd; i++) {
    const code = SAM_CYCLE[((i % 14) + 14) % 14]!;
    const def = shiftDef(code);
    if (!def || def.kind !== 'shift') continue;
    const day = addDays(ws, i);
    events.push(shiftEvent(day, def, 'sam-work', 'sam', id('sam-work', day)));
  }
  allDay('sam-work', addDays(ws, -10), 1, 'Training day', 'leave', { notes: 'Synthetic mandatory training marker.' });

  // Family: shared plans (both partners can edit).
  for (let w = -5; w < 10; w++) {
    timed('family', w * 7 + 2, 20 * 60, 20 * 60 + 15, 'Bins out', 'household', { location: 'Home' });
  }
  timed('family', 1, 8 * 60, 10 * 60, 'Boiler service', 'household', { location: 'Home', notes: 'Engineer arrives in the 08:00-10:00 slot.' });
  timed('family', 3, 19 * 60 + 30, 22 * 60, 'Dinner: Alex & Priya', 'social', { location: 'Bella Cucina' });
  allDay('family', addDays(ws, 4), 1, 'Priya’s birthday', 'birthday');
  timed('family', 5, 9 * 60, 10 * 60, 'Parkrun', 'social', { location: 'Riverside park' });
  timed('family', 5, 11 * 60, 12 * 60, 'Food shop', 'household', { location: 'Market Hall' });
  timed('family', 6, 13 * 60, 16 * 60 + 30, 'Sunday lunch', 'social', { location: 'Mum & Dad’s, Oak Lane' });
  timed('family', 8, 16 * 60, 16 * 60 + 40, 'Dentist', 'appointment', { location: 'High Street Dental', notes: 'Check-up for Jamie.' });
  timed('family', 10, 20 * 60, 22 * 60 + 30, 'Cinema', 'social', { location: 'Picturehouse' });
  allDay('family', addDays(ws, 12), 2, 'Lake District trip', 'holiday', { location: 'Keswick' });
  timed('family', 16, 8 * 60 + 30, 9 * 60 + 30, 'Car MOT', 'household', { location: 'Station Road Garage' });
  timed('family', 19, 14 * 60, 17 * 60, 'Christmas market', 'social', { location: 'City centre' });
  timed('family', -9, 10 * 60, 12 * 60, 'Garden centre', 'household');
  timed('family', -3, 19 * 60, 21 * 60, 'Quiz night', 'social', { location: 'The Crown' });
  timed('family', -1, 12 * 60, 14 * 60, 'Brunch with Chris', 'social', { location: 'Café Nero' });
  for (const year of [ws.getFullYear() - 1, ws.getFullYear(), ws.getFullYear() + 1]) {
    const xmas = new Date(year, 11, 25);
    const offset = Math.round((xmas.getTime() - ws.getTime()) / 86_400_000);
    if (offset > -40 && offset < 70) {
      allDay('family', xmas, 1, 'Christmas Day', 'holiday');
      allDay('family', addDays(xmas, 1), 1, 'Boxing Day', 'holiday');
      const nye = addDays(xmas, 6);
      events.push({
        id: id('family', nye),
        calendarId: 'family',
        title: 'NYE party',
        type: 'social',
        start: atTime(nye, 20 * 60),
        end: atTime(addDays(nye, 1), 60),
        location: 'Sophie’s flat',
        authorId: 'sam',
      });
    }
  }

  return events.sort((a, b) => a.start.getTime() - b.start.getTime());
}
