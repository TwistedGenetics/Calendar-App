import { LuCalendarHeart, LuCheck, LuCircleHelp, LuHeart, LuWandSparkles } from 'react-icons/lu';
import type { WorkHours } from '@synclife/contracts';
import { useStore, type State } from '../state/store';
import { addDays, formatDuration, formatShortDate, formatTime, formatTimeRange, startOfDay } from '../domain/dates';
import type { FreeWindow } from '../domain/together';
import type { CalendarId } from '../domain/types';
import { engine } from '../services/engine';
import { eventLabel } from '../model/labels';
import { upcomingEvents } from '../model/upcoming';
import { calVars, eventAriaLabel } from './ui';
import { planTogetherDraft, useSuggestion } from './together';

export { upcomingEvents } from '../model/upcoming';
export { useTogether } from './together';

/** Work hours excluding breaks for one calendar (engine seam: calculateWorkHours). */
export function workHours(state: Pick<State, 'records' | 'household'>, calendarId: CalendarId, from: Date, to: Date): WorkHours {
  const window = { start: from.toISOString(), end: to.toISOString() };
  return engine.calculateWorkHours(engine.expandEvents(Object.values(state.records), window), state.household.calendarIds[calendarId], window);
}

/** "Upcoming (Next 7 Days)". Its heading opens the Agenda view (desktop has no Agenda segment in the mockup). */
export function UpcomingCard({ limit = 6 }: { limit?: number }) {
  const { state, dispatch } = useStore();
  const visible = state.events.filter((e) => state.calendars[e.calendarId].visible);
  const items = upcomingEvents(visible, state.now, 7, limit);
  return (
    <section className="card rail-card" aria-labelledby="up-title">
      <h2 className="rail-title" id="up-title">
        <button type="button" className="rail-title-btn" onClick={() => dispatch({ type: 'setView', view: 'agenda' })} title="Open the Agenda (A)">
          Upcoming <span className="rail-title-sub">(Next 7 Days)</span>
          <span className="sr-only">: open the Agenda view</span>
        </button>
      </h2>
      {items.length === 0 ? <p className="muted rail-empty">Nothing in the next 7 days.</p> : null}
      <ul className="up-list">
        {items.map((e) => {
          const cal = state.calendars[e.calendarId];
          return (
            <li key={e.id}>
              <button
                type="button"
                className="up-item"
                style={calVars(e.calendarId)}
                aria-label={eventAriaLabel(e, cal, state.household.members)}
                onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'event', id: e.id } })}
              >
                <span className="bar" aria-hidden="true" />
                <span className="up-date">{formatShortDate(e.start < state.now ? state.now : e.start).replace(',', '')}</span>
                <span className="up-what">
                  <span className="title">{eventLabel(e, cal, state.household.members).list}</span>
                  <span className="time">{e.allDay ? 'All day' : formatTimeRange(e.start, e.end).replace(/ \(\+\d+\)$/, '')}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The highlighted slot: date, time and duration (mockup "Sun 20 Dec · 14:00 – 18:00 (4 h)"). */
export function TogetherSlot({ w, icon = 'calendar' }: { w: FreeWindow; icon?: 'calendar' | 'heart' }) {
  const { state, dispatch } = useStore();
  return (
    <button
      type="button"
      className="tt-slot"
      aria-label={`${formatShortDate(w.start)}, ${formatTime(w.start)} to ${formatTime(w.end)}, ${formatDuration(w.minutes)}. Plan something then. Free from: ${w.startReason}. Until: ${w.endReason}.`}
      title={`From: ${w.startReason}. Until: ${w.endReason}.`}
      onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: planTogetherDraft(state, w) } })}
    >
      {icon === 'heart' ? <LuHeart aria-hidden="true" className="tt-slot-icon" /> : <LuCalendarHeart aria-hidden="true" className="tt-slot-icon" />}
      <span className="tt-slot-text">
        <strong>{formatShortDate(w.start).replace(',', '')}</strong>
        <span className="tnum">
          {formatTime(w.start)} – {formatTime(w.end)} ({formatDuration(w.minutes)})
        </span>
      </span>
      <LuCheck aria-hidden="true" className="tt-slot-check" />
    </button>
  );
}

/** Why no slot is shown: past the end of a partner's published rota, days are unknown. */
export function UnknownNote({ day, unknownFor }: { day: Date; unknownFor: ('jamie' | 'sam')[] }) {
  const { state } = useStore();
  return (
    <p className="tt-unknown-note">
      <LuCircleHelp aria-hidden="true" />
      <span>
        {unknownFor.map((u) => state.household.members[u].name).join(' & ')}’s rota isn’t known after {formatShortDate(addDays(startOfDay(day), -1))}, so later days show as unknown, not free.
      </span>
    </p>
  );
}

export function TogetherCard() {
  const suggestion = useSuggestion();
  const w = suggestion.window;
  return (
    <section className="card rail-card tt-card" aria-labelledby="tt-title">
      <h2 className="rail-title tt-title" id="tt-title">
        <LuHeart aria-hidden="true" />
        Together Time
      </h2>
      <p className="tt-sub">Next shared availability</p>
      <div aria-live="polite">
        {w ? (
          <TogetherSlot w={w} />
        ) : suggestion.unknownFrom ? (
          <UnknownNote day={suggestion.unknownFrom.day} unknownFor={suggestion.unknownFrom.unknownFor} />
        ) : (
          <p className="muted">No shared free time found in the next eight weeks.</p>
        )}
      </div>
      <button type="button" className="btn btn-tt" onClick={suggestion.next}>
        <LuWandSparkles aria-hidden="true" />
        Find Next Together Time
      </button>
    </section>
  );
}

export function RightRail() {
  return (
    <aside className="rail" aria-label="Overview">
      <UpcomingCard />
      <TogetherCard />
    </aside>
  );
}
