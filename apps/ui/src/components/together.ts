// Together Time presentation hooks shared by the month grid, the right rail, the
// Together Time page and the Availability screens. All windows come from the
// engine (services/engine.ts -> calculateAvailability, via domain/together.ts);
// suggestions are never booked automatically.
import { useMemo } from 'react';
import { useStore, type EditorDraft, type State } from '../state/store';
import { addDays, dateKey, startOfDay } from '../domain/dates';
import { computeRange, upcomingWindows, type DayAvailability, type FreeWindow } from '../domain/together';
import type { UserId } from '../domain/types';
import { newEventDraft } from './EventDialog';

/** Days ahead the suggestion cursor searches (beyond Sam's published rota the days are unknown). */
export const SUGGESTION_HORIZON_DAYS = 56;

/** Together Time for `days` days from `from` (engine seam: calculateAvailability). */
export function useTogether(days: number, from?: Date): DayAvailability[] {
  const { state } = useStore();
  const start = from ?? state.now;
  return useMemo(
    () => computeRange(start, days, { records: state.records, calendars: state.contractCalendars, index: state.household }, state.together, state.coverage),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [start.getTime(), days, state.records, state.contractCalendars, state.household, state.together, state.coverage],
  );
}

export interface Suggestion {
  /** The suggested window, or null when none is known after the cursor. */
  window: FreeWindow | null;
  /** First day whose availability is unknown (a partner's rota is not published), if any. */
  unknownFrom: DayAvailability | null;
  /** Moves the cursor past the current window ("Find Next Together Time"); wraps to now at the end. */
  next: () => void;
  /** Starts suggestions from a date (e.g. the week shown on the Availability screen). */
  from: (at: Date) => void;
}

export function useSuggestion(): Suggestion {
  const { state, dispatch } = useStore();
  const range = useTogether(SUGGESTION_HORIZON_DAYS, startOfDay(state.now));
  const windows = useMemo(() => upcomingWindows(range, state.now, 500), [range, state.now]);
  const cursor = state.suggestionFrom && state.suggestionFrom > state.now ? state.suggestionFrom : state.now;
  const window = windows.find((w) => w.end > cursor && w.start >= cursor) ?? windows.find((w) => w.end > cursor) ?? null;
  const unknownFrom = range.find((d) => d.status === 'unknown') ?? null;
  return {
    window,
    unknownFrom,
    next: () => {
      const after = window ? windows.find((w) => w.start >= window.end) : null;
      dispatch({ type: 'setSuggestionFrom', at: after ? window!.end : null });
    },
    from: (at: Date) => dispatch({ type: 'setSuggestionFrom', at: at > state.now ? at : null }),
  };
}

/** A Family event draft for a suggested window ("Plan something"). The user confirms it in the editor. */
export function planTogetherDraft(state: State, w: FreeWindow): EditorDraft {
  const draft = newEventDraft(state, w.start, w.start.getHours() * 60 + w.start.getMinutes());
  draft.endMinutes = w.end.getHours() * 60 + w.end.getMinutes();
  draft.title = 'Together Time';
  return draft;
}

export type DayState = 'both' | 'one' | 'none' | 'unknown';

export interface StripDay {
  day: Date;
  state: DayState;
  busy: Record<UserId, boolean>;
  unknown: Record<UserId, boolean>;
  /** Each partner's rota entry starting that day (shift code, OFF or leave), for the strip labels. */
  codes: Record<UserId, string | null>;
  availability: DayAvailability;
}

/**
 * The seven days of the week containing `weekStart` for the availability strips:
 * a partner is busy when the engine lists one of their work blocks (with travel
 * and rest buffers) inside waking hours that day.
 */
export function useWeekStrips(weekStart: Date): StripDay[] {
  const { state } = useStore();
  const range = useTogether(7, weekStart);
  return useMemo(() => {
    const codeFor = (user: UserId, day: Date): string | null => {
      const cal = `${user}-work` as const;
      const e = state.events.find((ev) => ev.calendarId === cal && ev.shiftCode && dateKey(ev.start) === dateKey(day));
      return e?.shiftCode ?? null;
    };
    return range.map((d) => {
      const busy = { jamie: d.busy.some((b) => b.who === 'jamie'), sam: d.busy.some((b) => b.who === 'sam') };
      const unknown = { jamie: d.unknownFor.includes('jamie'), sam: d.unknownFor.includes('sam') };
      const st: DayState = d.status === 'unknown' ? 'unknown' : busy.jamie && busy.sam ? 'none' : busy.jamie || busy.sam ? 'one' : 'both';
      return { day: d.day, state: st, busy, unknown, codes: { jamie: codeFor('jamie', d.day), sam: codeFor('sam', d.day) }, availability: d };
    });
  }, [range, state.events]);
}

export const DAY_STATE_LABEL: Record<DayState, string> = {
  both: 'Both available',
  one: 'One busy',
  none: 'Both busy',
  unknown: 'Unknown',
};

export function weekLabel(weekStart: Date, now: Date): string {
  const thisWeek = startOfDay(addDays(now, -((now.getDay() + 6) % 7)));
  const diff = Math.round((weekStart.getTime() - thisWeek.getTime()) / (7 * 86_400_000));
  if (diff === 0) return 'This Week';
  if (diff === 1) return 'Next Week';
  if (diff === -1) return 'Last Week';
  return diff > 0 ? `In ${diff} weeks` : `${-diff} weeks ago`;
}
