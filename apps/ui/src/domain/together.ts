// Together Time PRESENTATION. The calculation is the engine's job
// (services/engine.ts -> calculateAvailability, contract types, structured
// WindowReason codes); this module builds the engine input from repository data
// and turns the result into the view model and the wording the dashboard shows.
// Days without rota coverage are UNKNOWN, never assumed free. Suggestions only;
// nothing is ever booked automatically.
import type { AvailabilityInput, Calendar, CalendarEvent, DayAvailability as EngineDay, FreeWindow as EngineWindow, LocalDate, WindowReason } from '@synclife/contracts';
import { dateKey, diffMinutes, formatTime, parseDateKey, startOfDay } from './dates';
import type { UserId } from './types';
import { addLocalDays, deviceZone, startOfLocalDay, toInstant } from './zoned';
import { engine as defaultEngine, type UiEngine } from '../services/engine';
import { coverageToContract, rulesFromSettings } from '../model/mapping';
import type { HouseholdIndex } from '../model/household';
import type { TogetherSettings } from './types';
import { engineExtras, isWindow, tryEngine, type EngineExtras } from '../services/engineExtras';

export interface BusyBlock {
  start: Date;
  end: Date;
  who: UserId | 'family';
}

export interface FreeWindow {
  start: Date;
  end: Date;
  minutes: number;
  startReason: string;
  endReason: string;
  /** Structured reasons from the engine (the strings above are derived from these). */
  startCode: WindowReason | null;
  endCode: WindowReason | null;
}

export type DayStatus = 'good' | 'limited' | 'none' | 'unknown';

export interface DayAvailability {
  day: Date;
  status: DayStatus;
  windows: FreeWindow[];
  busy: BusyBlock[];
  unknownFor: UserId[];
  totalFreeMinutes: number;
}

/** Last local day each partner's work schedule is known for (null = open-ended pattern). */
export type Coverage = Record<UserId, LocalDate | null>;

/** Repository data the calculation needs. */
export interface TogetherSource {
  records: Record<string, CalendarEvent>;
  calendars: Calendar[];
  index: HouseholdIndex;
}

export function availabilityInput(
  from: Date,
  days: number,
  source: TogetherSource,
  settings: TogetherSettings,
  coverage: Coverage,
  engine: UiEngine = defaultEngine,
  zone = deviceZone(),
): AvailabilityInput {
  const startDate = dateKey(startOfDay(from));
  const endDate = addLocalDays(startDate, days);
  const window = { start: startOfLocalDay(addLocalDays(startDate, -1), zone), end: startOfLocalDay(addLocalDays(endDate, 1), zone) };
  return {
    range: { startDate, endDate },
    zone,
    occurrences: engine.expandEvents(Object.values(source.records), window),
    calendars: source.calendars,
    coverage: coverageToContract(coverage, source.index),
    rules: rulesFromSettings(settings),
  };
}

const MS_MINUTE = 60_000;

/** The exact Phase 1 wording, rebuilt from a structured reason. */
export function describeReason(reason: WindowReason, w: EngineWindow, source: TogetherSource): string {
  switch (reason.code) {
    case 'wake-start':
      return `Waking hours start ${reason.at}`;
    case 'wake-end':
      return `Waking hours end ${reason.at}`;
    case 'event-starts':
    case 'event-ends': {
      const record = source.records[reason.eventId];
      const title = record?.title ?? 'event';
      const slot = reason.userId ? source.index.userSlots[reason.userId] : undefined;
      const name = slot ? source.index.members[slot].name : 'Partner';
      const travel = reason.travelMinutes;
      // engine-004 (ISS-049, contract v0.3): the engine gives `eventTime` (and `absenceEventId` when leave
      // made the boundary) only where the boundary is NOT the occurrence's own start or end, such as an
      // office day cut short by leave. Otherwise the boundary is the occurrence's own time: the stored
      // time of a one-off timed event; for a series occurrence (whose own times the reason does not
      // carry), the window, which ends `travel` before it starts or begins `travel + rest` after it ends.
      const extra = reason as { eventTime?: string; absenceEventId?: string };
      const absence = extra.absenceEventId ? source.records[extra.absenceEventId] : undefined;
      const own = (which: 'start' | 'end', fromWindow: number): Date =>
        record && record.timing === 'timed' && !record.recurrence ? new Date(record[which]) : new Date(fromWindow);
      if (reason.code === 'event-starts') {
        const at = extra.eventTime ? new Date(extra.eventTime) : own('start', Date.parse(w.end) + travel * MS_MINUTE);
        if (reason.userId === null) return `Family plan “${title}” at ${formatTime(at)}`;
        return `${name}’s ${title} starts ${formatTime(at)}${absence ? ` after ${absence.title}` : ''}${travel ? ` (−${travel} min travel)` : ''}`;
      }
      const rest = reason.restMinutes;
      const at = extra.eventTime ? new Date(extra.eventTime) : own('end', Date.parse(w.start) - (travel + rest) * MS_MINUTE);
      if (reason.userId === null) return `After family plan “${title}” (${formatTime(at)})`;
      if (absence) return `${name}’s ${title} ends ${formatTime(at)} for ${absence.title}${travel ? ` (+${travel} min travel)` : ''}`;
      const after = rest
        ? ` (+${travel ? `${travel} min travel, ` : ''}${Math.round(rest / 60)} h rest after nights)`
        : travel
          ? ` (+${travel} min travel)`
          : '';
      return `${name}’s ${title} ends ${formatTime(at)}${after}`;
    }
  }
}

export function toViewDay(d: EngineDay, source: TogetherSource): DayAvailability {
  const { index } = source;
  return {
    day: parseDateKey(d.date)!,
    status: d.status,
    windows: d.windows.map((w) => ({
      start: new Date(w.start),
      end: new Date(w.end),
      minutes: w.minutes,
      startReason: describeReason(w.startReason, w, source),
      endReason: describeReason(w.endReason, w, source),
      startCode: w.startReason,
      endCode: w.endReason,
    })),
    busy: d.busy.flatMap((b) => {
      const who = b.userId === null ? 'family' : index.userSlots[b.userId];
      return who ? [{ start: new Date(b.start), end: new Date(b.end), who }] : [];
    }),
    unknownFor: d.unknownFor.flatMap((u) => (index.userSlots[u] ? [index.userSlots[u]!] : [])),
    totalFreeMinutes: d.totalFreeMinutes,
  };
}

export function computeRange(
  from: Date,
  days: number,
  source: TogetherSource,
  settings: TogetherSettings,
  coverage: Coverage,
  engine: UiEngine = defaultEngine,
): DayAvailability[] {
  return engine.calculateAvailability(availabilityInput(from, days, source, settings, coverage, engine)).map((d) => toViewDay(d, source));
}

/** Free windows that have not finished yet, in time order. */
export function upcomingWindows(range: DayAvailability[], now: Date, limit: number): FreeWindow[] {
  return range
    .flatMap((d) => d.windows)
    .filter((w) => w.end > now)
    .map((w) => (w.start < now ? { ...w, start: now, minutes: diffMinutes(now, w.end), startReason: 'Free from now', startCode: null } : w))
    .filter((w) => w.minutes >= 30)
    .slice(0, limit);
}

/** Converts one engine window to the view model (same wording as a day's windows). */
export function toViewWindow(w: EngineWindow, source: TogetherSource): FreeWindow {
  return {
    start: new Date(w.start),
    end: new Date(w.end),
    minutes: w.minutes,
    startReason: describeReason(w.startReason, w, source),
    endReason: describeReason(w.endReason, w, source),
    startCode: w.startReason,
    endCode: w.endReason,
  };
}

/** Clips a window that has already started to "now" (as upcomingWindows does). */
function fromNow(w: FreeWindow, now: Date): FreeWindow | null {
  if (w.end <= now) return null;
  const clipped = w.start < now ? { ...w, start: now, minutes: diffMinutes(now, w.end), startReason: 'Free from now', startCode: null } : w;
  return clipped.minutes >= 30 ? clipped : null;
}

/**
 * The next Together Time window starting at or after `after` (or still running then).
 * Uses the engine's findNextTogetherWindow when it exists (services/engineExtras.ts);
 * otherwise the windows of calculateAvailability over the same range.
 */
export function nextWindow(
  input: AvailabilityInput,
  range: DayAvailability[],
  source: TogetherSource,
  now: Date,
  after: Date,
  extras: EngineExtras = engineExtras(),
): FreeWindow | null {
  if (extras.findNextTogetherWindow) {
    const found = tryEngine(() => extras.findNextTogetherWindow!(input, toInstant(after)));
    if (found === null) return null;
    if (isWindow(found)) {
      const view = fromNow(toViewWindow(found, source), now);
      if (view && view.end > after) return view;
    }
  }
  const windows = upcomingWindows(range, now, 500);
  return windows.find((w) => w.end > after && w.start >= after) ?? windows.find((w) => w.end > after) ?? null;
}

/** The longest windows in the range, in time order (engine rankTogetherWindows when present). */
export function bestWindows(input: AvailabilityInput, range: DayAvailability[], source: TogetherSource, now: Date, limit: number, extras: EngineExtras = engineExtras()): FreeWindow[] {
  if (extras.rankTogetherWindows) {
    const ranked = tryEngine(() => extras.rankTogetherWindows!(input, { limit: limit + 2 }));
    if (Array.isArray(ranked) && ranked.every(isWindow)) {
      return ranked
        .map((w) => fromNow(toViewWindow(w, source), now))
        .filter((w): w is FreeWindow => w !== null)
        .slice(0, limit)
        .sort((a, b) => a.start.getTime() - b.start.getTime());
    }
  }
  return upcomingWindows(range, now, 20)
    .slice()
    .sort((a, b) => b.minutes - a.minutes || a.start.getTime() - b.start.getTime())
    .slice(0, limit)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}
