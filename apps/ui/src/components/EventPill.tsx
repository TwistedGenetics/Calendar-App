import type { CalEvent } from '../domain/types';
import { useStore } from '../state/store';
import { eventLabel } from '../model/labels';
import { calVars, eventAriaLabel } from './ui';

/**
 * A filled event block in the calendar's colour with white text, as in the
 * mockup: "Jamie – Day" over "08:00 – 16:00", "Family" over "Cinema 19:00", or a
 * single line ("Sam – OFF"). `compact` draws one line (Week/Day all-day row).
 */
export function EventPill({ event, compact, continues, continued }: { event: CalEvent; compact?: boolean; continues?: boolean; continued?: boolean }) {
  const { state, dispatch } = useStore();
  const cal = state.calendars[event.calendarId];
  const label = eventLabel(event, cal, state.household.members);
  const two = !compact && label.line2 !== null;
  const cls = ['pill', two ? 'two-line' : '', continues ? 'continues' : '', continued ? 'continued' : ''].join(' ');
  return (
    <button
      type="button"
      className={cls}
      style={calVars(event.calendarId)}
      aria-label={eventAriaLabel(event, cal, state.household.members)}
      onClick={(ev) => {
        ev.stopPropagation();
        dispatch({ type: 'openDialog', dialog: { kind: 'event', id: event.id } });
      }}
    >
      <span className="pill-title">{compact && cal.kind === 'family' ? label.list : label.line1}</span>
      {two ? <span className="pill-sub">{label.line2}</span> : null}
    </button>
  );
}
