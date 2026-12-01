import { LuCalendarX2, LuMapPin } from 'react-icons/lu';
import { useStore, useVisibleEvents } from '../state/store';
import {
  addDays,
  dateKey,
  diffMinutes,
  formatDayMonth,
  formatDuration,
  formatTimeRange,
  formatWeekdayShort,
  isSameDay,
  startOfDay,
} from '../domain/dates';
import type { CalEvent } from '../domain/types';
import { MEMBERS } from '../data/demo';
import { calVars, eventAriaLabel, OwnerDot } from './ui';
import { eventsForMonthDay } from './MonthView';

export function AgendaView({ days = 21 }: { days?: number }) {
  const { state } = useStore();
  const events = useVisibleEvents();
  const searching = state.search.trim().length > 0;
  const start = searching ? startOfDay(addDays(state.now, -60)) : startOfDay(state.cursor);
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
        <p className="muted" role="status">
          Showing events matching “{state.search}”.
        </p>
      ) : null}
      {groups.map(({ day, items }) => (
        <section key={dateKey(day)} className={`agenda-day ${isSameDay(day, today) ? 'today' : ''}`} role="listitem" aria-label={day.toDateString()}>
          <div className="agenda-date">
            <div className="agenda-dow">{isSameDay(day, today) ? 'Today' : formatWeekdayShort(day)}</div>
            <div className="agenda-dnum">{day.getDate()}</div>
            <div className="agenda-mon">{formatDayMonth(day).split(' ')[1]}</div>
          </div>
          <div className="agenda-list">
            {items.map((e) => (
              <AgendaRow key={e.id} event={e} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function AgendaRow({ event: e }: { event: CalEvent }) {
  const { state, dispatch } = useStore();
  const cal = state.calendars[e.calendarId];
  const minutes = diffMinutes(e.start, e.end);
  const allDayDays = Math.round(minutes / 1440);
  return (
    <button
      type="button"
      className="event-row"
      style={calVars(e.calendarId)}
      aria-label={eventAriaLabel(e, cal)}
      onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'event', id: e.id } })}
    >
      <span className="when">
        {e.allDay ? 'All day' : formatTimeRange(e.start, e.end)}
        <small>{e.allDay ? (allDayDays > 1 ? `${allDayDays} days` : '') : formatDuration(minutes)}</small>
      </span>
      <span className="bar" aria-hidden="true" />
      <span className="what">
        <span className="title" style={{ display: 'block' }}>
          {e.title}
        </span>
        <span className="sub">
          {cal.name}
          {cal.ownerId ? ` · ${MEMBERS[cal.ownerId].name}` : ' · Shared'}
          {e.location ? (
            <>
              {' · '}
              <LuMapPin aria-hidden="true" />
              {e.location}
            </>
          ) : null}
        </span>
      </span>
      <span style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
        {e.shiftCode ? <span className="badge">{e.shiftCode}</span> : null}
        <OwnerDot cal={cal} />
      </span>
    </button>
  );
}
