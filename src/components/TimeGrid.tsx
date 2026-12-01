import { useLayoutEffect, useMemo, useRef, type CSSProperties, type MouseEvent } from 'react';
import { useStore, useVisibleEvents } from '../state/store';
import { dateKey, formatTimeRange, formatWeekdayShort, intersectsDay, isSameDay, minutesOfDay, startOfDay, weekDays } from '../domain/dates';
import { segmentsForDay, type Segment } from '../domain/layout';
import type { CalEvent, CalendarId } from '../domain/types';
import { CALENDAR_ORDER } from '../data/demo';
import { accessFor, accessLabel } from '../domain/permissions';
import { calVars, eventAriaLabel, OwnerDot } from './ui';
import { EventPill } from './EventPill';
import { newEventDraft } from './EventDialog';

interface Column {
  key: string;
  day: Date;
  calendarId?: CalendarId;
  events: CalEvent[];
}

const HOURS = Array.from({ length: 23 }, (_, i) => i + 1);

function hourStyle(minutes: number): string {
  return `calc(var(--hour-h) * ${(minutes / 60).toFixed(4)})`;
}

export function TimeGrid({ mode }: { mode: 'week' | 'day' }) {
  const { state, dispatch } = useStore();
  const events = useVisibleEvents();
  const scrollRef = useRef<HTMLDivElement>(null);
  const today = startOfDay(state.now);

  const columns: Column[] = useMemo(() => {
    if (mode === 'week') {
      return weekDays(state.cursor).map((day) => ({ key: dateKey(day), day, events }));
    }
    return CALENDAR_ORDER.filter((id) => state.calendars[id].visible).map((id) => ({
      key: id,
      day: state.cursor,
      calendarId: id,
      events: events.filter((e) => e.calendarId === id),
    }));
  }, [mode, state.cursor, events, state.calendars]);

  // Start scrolled to the working day (07:00) so the first view is useful.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const hourPx = parseFloat(getComputedStyle(el).getPropertyValue('--hour-h')) * parseFloat(getComputedStyle(document.documentElement).fontSize);
    el.scrollTop = (Number.isFinite(hourPx) ? hourPx : 48) * 6.75;
  }, [mode, state.cursor]);

  const template = { gridTemplateColumns: `3.75rem repeat(${Math.max(columns.length, 1)}, minmax(0, 1fr))` } as CSSProperties;
  const showNow = columns.some((c) => isSameDay(c.day, today));

  const onColumnClick = (col: Column) => (e: MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const minutes = Math.floor(((e.clientY - rect.top) / rect.height) * 1440 / 30) * 30;
    const draft = newEventDraft(state, col.day, minutes);
    if (col.calendarId && draft.calendarId !== col.calendarId) {
      const cal = state.calendars[col.calendarId];
      if (accessFor(cal, state.currentUser) !== 'viewer') draft.calendarId = col.calendarId;
    }
    dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft } });
  };

  return (
    <div className="timegrid">
      <div className="tg-head" style={template}>
        <div />
        {columns.map((col) =>
          mode === 'week' ? (
            <div key={col.key} className={`tg-colhead ${isSameDay(col.day, today) ? 'today' : ''}`}>
              <button
                type="button"
                onClick={() => {
                  dispatch({ type: 'setCursor', date: col.day });
                  dispatch({ type: 'setView', view: 'day' });
                }}
                aria-label={`Open ${col.day.toDateString()} in day view`}
              >
                <span className="tg-dow">{formatWeekdayShort(col.day)}</span>
                <span className="tg-date">{col.day.getDate()}</span>
              </button>
            </div>
          ) : (
            <div key={col.key} className="tg-lane-head" style={calVars(col.calendarId!)}>
              <OwnerDot cal={state.calendars[col.calendarId!]} size="lg" />
              <span className="name">{state.calendars[col.calendarId!].name}</span>
              <span className="badge" style={{ marginLeft: 'auto' }}>
                {accessLabel(accessFor(state.calendars[col.calendarId!], state.currentUser))}
              </span>
            </div>
          ),
        )}
      </div>

      <div className="tg-allday" style={template}>
        <div className="tg-allday-label">All day</div>
        {columns.map((col) => (
          <div key={col.key} className="tg-allday-cell">
            {intersectsDay(col.events, col.day)
              .filter((e) => e.allDay)
              .map((e) => (
                <EventPill key={e.id} event={e} showTime={false} />
              ))}
          </div>
        ))}
      </div>

      <div className="tg-scroll" ref={scrollRef}>
        <div className="tg-body" style={{ ...template, height: 'calc(var(--hour-h) * 24)' }}>
          <div className="tg-gutter" aria-hidden="true">
            {HOURS.map((h) => (
              <span key={h} className="tg-hour-label" style={{ top: hourStyle(h * 60) }}>
                {String(h).padStart(2, '0')}:00
              </span>
            ))}
          </div>
          {columns.map((col) => (
            <div
              key={col.key}
              className={`tg-col ${mode === 'week' && isSameDay(col.day, today) ? 'today' : ''} ${mode === 'week' && [0, 6].includes(col.day.getDay()) ? 'weekend' : ''}`}
              onClick={onColumnClick(col)}
              role="group"
              aria-label={mode === 'week' ? `${col.day.toDateString()} timeline` : `${state.calendars[col.calendarId!].name} timeline`}
            >
              {segmentsForDay(col.events, col.day).map((seg, i) => (
                <TimedEvent key={`${seg.event.id}-${col.key}`} seg={seg} z={i + 1} />
              ))}
            </div>
          ))}
          {showNow ? (
            <div
              className="now-line"
              style={{
                top: hourStyle(minutesOfDay(state.now)),
                left: mode === 'week' ? `calc(3.75rem + (100% - 3.75rem) / 7 * ${(today.getDay() + 6) % 7})` : '3.75rem',
                right: mode === 'week' ? `calc((100% - 3.75rem) / 7 * ${6 - ((today.getDay() + 6) % 7)})` : 0,
              }}
              aria-hidden="true"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * Overlapping events cascade (each later event is indented and drawn on top)
 * instead of splitting the column width, so every title stays readable even in
 * narrow week columns and mobile lanes.
 */
function TimedEvent({ seg, z }: { seg: Segment; z: number }) {
  const { state, dispatch } = useStore();
  const e = seg.event;
  const cal = state.calendars[e.calendarId];
  const minutes = seg.bottom - seg.top;
  const style = {
    ...calVars(e.calendarId),
    top: `calc(${hourStyle(seg.top)} + 1px)`,
    height: `calc(${hourStyle(Math.max(minutes, 22))} - 2px)`,
    left: `calc(${seg.col} * 0.85rem + 3px)`,
    width: `calc(100% - ${seg.col} * 0.85rem - 6px)`,
    zIndex: z,
  } as CSSProperties;
  const short = minutes < 50;
  return (
    <button
      type="button"
      className={`tg-event ${short ? 'short' : ''}`}
      style={style}
      aria-label={eventAriaLabel(e, cal)}
      onClick={(ev) => {
        ev.stopPropagation();
        dispatch({ type: 'openDialog', dialog: { kind: 'event', id: e.id } });
      }}
    >
      <span className="tg-event-title">
        <span>{seg.continuesBefore ? `↳ ${e.title}` : e.title}</span>
        {!short ? <OwnerDot cal={cal} /> : null}
      </span>
      <span className="tg-event-time">{formatTimeRange(e.start, e.end)}</span>
      {minutes >= 90 && e.location ? <span className="tg-event-loc">{e.location}</span> : null}
    </button>
  );
}
