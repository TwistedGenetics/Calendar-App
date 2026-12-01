// Synthetic existing events for compare/approve tests (fictional).
import type { AllDayEvent, CalendarEvent, TimedEvent } from '@synclife/contracts';
import { fixtureId, IDS } from '@synclife/contracts/fixtures';

const T0 = '2026-11-20T09:00:00Z';
const base = (n: number) => ({
  id: fixtureId(0x5000 + n),
  householdId: IDS.household,
  calendarId: IDS.samWork,
  zone: 'Europe/London',
  revision: 1,
  createdBy: IDS.sam,
  updatedBy: IDS.sam,
  createdAt: T0,
  updatedAt: T0,
});

/** Timed shift. December is GMT, so local time == UTC. */
export function shift(n: number, date: string, start: string, end: string, code: string, extra: Partial<TimedEvent> = {}): TimedEvent {
  const endDate = end <= start ? new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : date;
  return { ...base(n), title: code, kind: 'shift', shiftCode: code, timing: 'timed', start: `${date}T${start}:00Z`, end: `${endDate}T${end}:00Z`, ...extra };
}

export function leave(n: number, startDate: string, endDate: string, extra: Partial<AllDayEvent> = {}): AllDayEvent {
  return { ...base(n), title: 'Annual leave', kind: 'leave', shiftCode: 'AL', timing: 'all-day', startDate, endDate, ...extra };
}

export const byId = (events: CalendarEvent[], id: string) => events.find((e) => e.id === id)!;
