// Test helpers for the engine's private synthetic fixtures (fictional data only).
import type { AllDayEvent, Occurrence, TimedEvent } from '@synclife/contracts';
import { IDS, fixtureId } from '@synclife/contracts/fixtures';

let next = 0x9000;
/** Engine-private fixture IDs live in 0x9000+ so they never collide with shared fixtures. */
export const engineId = (): string => fixtureId(next++);

const meta = { householdId: IDS.household, revision: 1, createdBy: IDS.jamie, updatedBy: IDS.jamie, createdAt: '2026-11-01T09:00:00Z', updatedAt: '2026-11-01T09:00:00Z' };

export function timed(start: string, end: string, extra: Partial<TimedEvent> = {}): TimedEvent {
  return { id: engineId(), calendarId: IDS.family, title: 'Test event', kind: 'other', timing: 'timed', start, end, zone: 'Europe/London', ...meta, ...extra };
}

export function allDay(startDate: string, endDate: string, extra: Partial<AllDayEvent> = {}): AllDayEvent {
  return { id: engineId(), calendarId: IDS.family, title: 'Test day', kind: 'other', timing: 'all-day', startDate, endDate, zone: 'Europe/London', ...meta, ...extra };
}

/** Local wall-clock rendering using the platform tz database directly (independent of the engine). */
export function local(instant: string, zone = 'Europe/London'): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(instant))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export const starts = (os: Occurrence[]): string[] => os.map((o) => o.start);
export const hours = (o: { start: string; end: string }): number => (Date.parse(o.end) - Date.parse(o.start)) / 3_600_000;

/** Small deterministic PRNG (mulberry32) for property-style tests. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
