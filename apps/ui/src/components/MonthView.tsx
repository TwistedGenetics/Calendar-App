import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { useStore, useVisibleEvents } from '../state/store';
import {
  addDays,
  addMonths,
  dateKey,
  formatFullDate,
  formatMonthYear,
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
  const maxPills = weeks.length > 5 ? 3 : 4;
  const today = startOfDay(state.now);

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
      <div className="month-head" aria-hidden="true">
        {WEEKDAYS.map((d) => (
          <div key={d}>{d}</div>
        ))}
      </div>
      <div className="month-grid" role="grid" aria-label={formatMonthYear(state.cursor)} ref={gridRef} onKeyDown={onKeyDown}>
        {weeks.map((week) => (
          <div className="month-row" role="row" key={dateKey(week[0]!)}>
            {week.map((day, i) => {
              const dayEvents = eventsForMonthDay(events, day);
              const shown = dayEvents.slice(0, dayEvents.length > maxPills ? maxPills - 1 : maxPills);
              const hidden = dayEvents.length - shown.length;
              const selected = isSameDay(day, state.cursor);
              const cls = [
                'day-cell',
                isSameMonth(day, state.cursor) ? '' : 'outside',
                isSameDay(day, today) ? 'today' : '',
                selected ? 'selected' : '',
                i >= 5 ? 'weekend' : '',
              ].join(' ');
              return (
                <div
                  key={dateKey(day)}
                  role="gridcell"
                  className={cls}
                  data-date={dateKey(day)}
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  aria-label={`${formatFullDate(day)}${isSameDay(day, today) ? ', today' : ''}, ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`}
                  onClick={() => dispatch({ type: 'setCursor', date: day })}
                  onDoubleClick={() =>
                    dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: newEventDraft(state, day) } })
                  }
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
                    <EventPill
                      key={ev.id}
                      event={ev}
                      continued={!!ev.allDay && !isSameDay(ev.start, day) && i !== 0}
                      continues={!!ev.allDay && ev.end > addDays(day, 1) && i !== 6}
                    />
                  ))}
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
