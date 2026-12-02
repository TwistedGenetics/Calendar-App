import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { LuCheck } from 'react-icons/lu';
import { useStore, useVisibleEvents } from '../state/store';
import {
  addDays,
  addMonths,
  dateKey,
  formatFullDate,
  formatMonthYear,
  formatTime,
  intersectsDay,
  isSameDay,
  isSameMonth,
  monthGrid,
  startOfDay,
  startOfWeek,
} from '../domain/dates';
import type { CalEvent } from '../domain/types';
import { CALENDAR_ORDER } from '../data/demo';
import { EventPill } from './EventPill';
import { newEventDraft } from './EventDialog';
import { planTogetherDraft, useSuggestion } from './together';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Events to show on a day in month-style lists: all-day spans every day; timed events show on their start day. */
export function eventsForMonthDay(events: CalEvent[], day: Date): CalEvent[] {
  return intersectsDay(events, day)
    .filter((e) => e.allDay || isSameDay(e.start, day))
    .sort(
      (a, b) =>
        Number(!!b.allDay) - Number(!!a.allDay) ||
        a.start.getTime() - b.start.getTime() ||
        CALENDAR_ORDER.indexOf(a.calendarId) - CALENDAR_ORDER.indexOf(b.calendarId),
    );
}

export function MonthView() {
  const { state, dispatch } = useStore();
  const events = useVisibleEvents();
  const weeks = useMemo(() => monthGrid(state.cursor), [state.cursor]);
  const gridRef = useRef<HTMLDivElement>(null);
  // Up to three items per day (events plus the suggested Together Time); more collapse into "+N more".
  const maxBlocks = 3;
  const today = startOfDay(state.now);
  const suggestion = useSuggestion();
  const tt = suggestion.window;

  // Keep keyboard focus on the selected cell when it moves.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid || !grid.contains(document.activeElement)) return;
    const cell = grid.querySelector<HTMLElement>(`[data-date="${dateKey(state.cursor)}"]`);
    if (cell && document.activeElement !== cell && document.activeElement?.getAttribute('role') === 'gridcell') cell.focus();
  }, [state.cursor]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).getAttribute('role') !== 'gridcell') return;
    const c = state.cursor;
    const moves: Record<string, () => Date> = {
      ArrowLeft: () => addDays(c, -1),
      ArrowRight: () => addDays(c, 1),
      ArrowUp: () => addDays(c, -7),
      ArrowDown: () => addDays(c, 7),
      Home: () => startOfWeek(c),
      End: () => addDays(startOfWeek(c), 6),
      PageUp: () => addMonths(c, -1),
      PageDown: () => addMonths(c, 1),
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      dispatch({ type: 'setCursor', date: move() });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      dispatch({ type: 'setView', view: 'day' });
    }
  };

  return (
    <div className="month">
      <div className="month-grid" role="grid" aria-label={formatMonthYear(state.cursor)} ref={gridRef} onKeyDown={onKeyDown}>
        <div className="month-head" role="row">
          {WEEKDAYS.map((d) => (
            <div key={d} role="columnheader">
              {d}
            </div>
          ))}
        </div>
        {weeks.map((week) => (
          <div className="month-row" role="row" key={dateKey(week[0]!)}>
            {week.map((day) => {
              const inMonth = isSameMonth(day, state.cursor);
              // Days of the neighbouring months are muted and show no events, as in the mockup.
              const dayEvents = inMonth ? eventsForMonthDay(events, day) : [];
              const ttHere = inMonth && tt && isSameDay(tt.start, day) ? tt : null;
              const room = maxBlocks - (ttHere ? 1 : 0);
              const shown = dayEvents.slice(0, dayEvents.length > room ? Math.max(room - 1, 1) : room);
              const hidden = dayEvents.length - shown.length;
              const selected = isSameDay(day, state.cursor);
              const isToday = isSameDay(day, today);
              const cls = ['day-cell', inMonth ? '' : 'outside', isToday ? 'today' : '', selected ? 'selected' : ''].join(' ');
              return (
                <div
                  key={dateKey(day)}
                  role="gridcell"
                  className={cls}
                  data-date={dateKey(day)}
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  aria-label={`${formatFullDate(day)}${isToday ? ', today' : ''}${inMonth ? '' : ', other month'}, ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`}
                  onClick={() => dispatch({ type: 'setCursor', date: day })}
                  onDoubleClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: newEventDraft(state, day) } })}
                >
                  <div className="day-top">
                    <button
                      type="button"
                      className="day-num"
                      tabIndex={-1}
                      aria-label={`Open ${formatFullDate(day)} in day view`}
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({ type: 'setCursor', date: day });
                        dispatch({ type: 'setView', view: 'day' });
                      }}
                    >
                      {day.getDate()}
                    </button>
                  </div>
                  {shown.map((ev) => (
                    <EventPill key={ev.id} event={ev} />
                  ))}
                  {ttHere ? (
                    <button
                      type="button"
                      className="pill two-line tt-block"
                      aria-label={`Suggested Together Time, ${formatFullDate(ttHere.start)}, ${formatTime(ttHere.start)} to ${formatTime(ttHere.end)}. Plan something then.`}
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: planTogetherDraft(state, ttHere) } });
                      }}
                    >
                      <span className="pill-title">Together Time</span>
                      <span className="pill-sub">
                        <LuCheck aria-hidden="true" />
                        {formatTime(ttHere.start)} – {formatTime(ttHere.end)}
                      </span>
                    </button>
                  ) : null}
                  {hidden > 0 ? (
                    <button
                      type="button"
                      className="more-btn"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({ type: 'setCursor', date: day });
                        dispatch({ type: 'setView', view: 'day' });
                      }}
                    >
                      +{hidden} more
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
