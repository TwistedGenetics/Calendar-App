import type { CalEvent } from '../domain/types';
import { formatTime } from '../domain/dates';
import { useStore } from '../state/store';
import { LuHouse } from 'react-icons/lu';
import { calVars, eventAriaLabel, ownerOf } from './ui';

export function EventPill({ event, showTime = true, continues, continued }: { event: CalEvent; showTime?: boolean; continues?: boolean; continued?: boolean }) {
  const { state, dispatch } = useStore();
  const cal = state.calendars[event.calendarId];
  const owner = ownerOf(cal);
  const cls = ['pill', event.allDay ? 'all-day' : '', continues ? 'continues' : '', continued ? 'continued' : ''].join(' ');
  return (
    <button
      type="button"
      className={cls}
      style={calVars(event.calendarId)}
      aria-label={eventAriaLabel(event, cal)}
      onClick={(ev) => {
        ev.stopPropagation();
        dispatch({ type: 'openDialog', dialog: { kind: 'event', id: event.id } });
      }}
    >
      <span className="pill-flag" aria-hidden="true" title={owner ? `${owner.name}’s` : 'Shared'}>
        {owner ? owner.initials : <LuHouse />}
      </span>
      {showTime && !event.allDay && !continued ? <span className="pill-time">{formatTime(event.start)}</span> : null}
      <span className="pill-title">{continued && !event.allDay ? `↳ ${event.title}` : event.title}</span>
    </button>
  );
}
