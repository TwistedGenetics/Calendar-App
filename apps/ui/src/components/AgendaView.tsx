import type { ReactNode } from 'react';
import { LuBedDouble, LuBriefcaseBusiness, LuCalendar, LuCalendarX2, LuCake, LuHouse, LuPartyPopper, LuPlane, LuStethoscope, LuTicket } from 'react-icons/lu';
import { useStore, useVisibleEvents } from '../state/store';
import { addDays, dateKey, formatFullDate, formatShortDate, formatTimeRange, isSameDay, startOfDay } from '../domain/dates';
import type { CalEvent } from '../domain/types';
import { eventLabel } from '../model/labels';
import { calVars, eventAriaLabel } from './ui';
import { eventsForMonthDay } from './MonthView';

/** Icon tile for an event (mockup agenda cards): what kind of thing it is, never the only cue. */
export function eventIcon(e: CalEvent): ReactNode {
  if (e.shiftCode === 'OFF') return <LuBedDouble aria-hidden="true" />;
  switch (e.type) {
    case 'shift':
    case 'work':
    case 'meeting':
      return <LuBriefcaseBusiness aria-hidden="true" />;
    case 'leave':
      return <LuPlane aria-hidden="true" />;
    case 'social':
      return <LuTicket aria-hidden="true" />;
    case 'holiday':
      return <LuPartyPopper aria-hidden="true" />;
    case 'birthday':
      return <LuCake aria-hidden="true" />;
    case 'household':
      return <LuHouse aria-hidden="true" />;
    case 'appointment':
      return <LuStethoscope aria-hidden="true" />;
    default:
      return <LuCalendar aria-hidden="true" />;
  }
}

export function AgendaView({ days = 21, from }: { days?: number; from?: Date }) {
  const { state } = useStore();
  const events = useVisibleEvents();
  const searching = state.search.trim().length > 0;
  const start = searching ? startOfDay(addDays(state.now, -60)) : startOfDay(from ?? state.cursor);
  const span = searching ? 150 : days;
  const today = startOfDay(state.now);

  const groups: { day: Date; items: CalEvent[] }[] = [];
  for (let i = 0; i < span; i++) {
    const day = addDays(start, i);
    const items = eventsForMonthDay(events, day).filter((e) => !e.allDay || isSameDay(e.start, day) || isSameDay(day, start));
    if (items.length) groups.push({ day, items });
  }

  if (groups.length === 0) {
    return (
      <div className="agenda">
        <div className="empty card">
          <LuCalendarX2 aria-hidden="true" />
          <p>{searching ? `No events match “${state.search}”.` : 'Nothing planned in this period.'}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="agenda" role="list" aria-label={searching ? `Search results for ${state.search}` : 'Agenda'}>
      {searching ? (
        <p className="agenda-status" role="status">
          Showing events matching “{state.search}”.
        </p>
      ) : null}
      {groups.map(({ day, items }) => {
        const isToday = isSameDay(day, today);
        return (
          <section key={dateKey(day)} className={`agenda-day ${isToday ? 'today' : ''}`} role="listitem" aria-label={formatFullDate(day)}>
            <h2 className="agenda-heading">
              {isToday ? (
                <>
                  Today <span aria-hidden="true">•</span> <span className="agenda-today">{formatShortDate(day).replace(',', '')}</span>
                </>
              ) : (
                formatShortDate(day).replace(',', '')
              )}
            </h2>
            <div className="agenda-list">
              {items.map((e) => (
                <AgendaRow key={e.id} event={e} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function AgendaRow({ event: e }: { event: CalEvent }) {
  const { state, dispatch } = useStore();
  const cal = state.calendars[e.calendarId];
  const label = eventLabel(e, cal, state.household.members);
  return (
    <button
      type="button"
      className="event-row"
      style={calVars(e.calendarId)}
      aria-label={eventAriaLabel(e, cal, state.household.members)}
      onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'event', id: e.id } })}
    >
      <span className="tile">{eventIcon(e)}</span>
      <span className="what">
        <span className="title">{label.list}</span>
        <span className="sub">{e.allDay ? 'All day' : formatTimeRange(e.start, e.end).replace(/ \(\+\d+\)$/, '')}</span>
      </span>
      <span className="extra">{e.location ? e.location : null}</span>
    </button>
  );
}
