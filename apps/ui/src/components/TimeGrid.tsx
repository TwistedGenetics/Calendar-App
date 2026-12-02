import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { useStore, useVisibleEvents } from '../state/store';
import {
  dateKey,
  formatFullDate,
  formatWeekdayShort,
  intersectsDay,
  isSameDay,
  minutesOfDay,
  minutesToHHMM,
  startOfDay,
  weekDays,
} from '../domain/dates';
import { segmentsForDay, type Segment } from '../domain/layout';
import type { CalEvent, CalendarId } from '../domain/types';
import { CALENDAR_ORDER } from '../data/demo';
import { compactTimeRange, eventLabel } from '../model/labels';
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

  const openEditorAt = (col: Column, minutes: number) => {
    const draft = newEventDraft(state, col.day, minutes);
    if (col.calendarId && draft.calendarId !== col.calendarId) {
      const cal = state.calendars[col.calendarId];
      if (accessFor(cal, state.currentUser) !== 'viewer') draft.calendarId = col.calendarId;
    }
    dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft } });
  };

  const onColumnClick = (col: Column) => (e: MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    openEditorAt(col, Math.floor(((e.clientY - rect.top) / rect.height) * 1440 / 30) * 30);
  };

  // ISS-013 keyboard access. One roving "slot" button per grid (the first tab stop):
  // arrows move it by 30 minutes or one column, Page Up/Down by 2 hours, Home/End to
  // the ends of the day, Enter adds an event there. It is invisible until focused.
  const todayCol = mode === 'week' ? columns.findIndex((c) => isSameDay(c.day, today)) : 0;
  const [slot, setSlot] = useState({ col: Math.max(todayCol, 0), minutes: 9 * 60 });
  const slotCol = Math.min(slot.col, Math.max(columns.length - 1, 0));
  const slotRef = useRef<HTMLButtonElement>(null);
  const slotColumn = columns[slotCol];
  const slotWhere = slotColumn
    ? mode === 'week'
      ? formatFullDate(slotColumn.day)
      : `${state.calendars[slotColumn.calendarId!].name}, ${formatFullDate(slotColumn.day)}`
    : '';
  const slotLabel = `${slotWhere}, ${minutesToHHMM(slot.minutes)} to ${minutesToHHMM(slot.minutes + 30)}. Press Enter to add an event here.`;
  const onSlotKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const moves: Record<string, (s: typeof slot) => typeof slot> = {
      ArrowUp: (s) => ({ ...s, minutes: s.minutes - 30 }),
      ArrowDown: (s) => ({ ...s, minutes: s.minutes + 30 }),
      ArrowLeft: (s) => ({ ...s, col: s.col - 1 }),
      ArrowRight: (s) => ({ ...s, col: s.col + 1 }),
      PageUp: (s) => ({ ...s, minutes: s.minutes - 120 }),
      PageDown: (s) => ({ ...s, minutes: s.minutes + 120 }),
      Home: (s) => ({ ...s, minutes: 0 }),
      End: (s) => ({ ...s, minutes: 1410 }),
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    setSlot((s) => {
      const next = move({ ...s, col: slotCol });
      return { col: clamp(next.col, 0, columns.length - 1), minutes: clamp(next.minutes, 0, 1410) };
    });
  };
  useLayoutEffect(() => {
    if (document.activeElement === slotRef.current) slotRef.current?.scrollIntoView({ block: 'nearest' });
  }, [slot]);

  // Arrow keys between events: up/down within a day or lane, left/right to the nearest event next door.
  const onEventKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (!target.classList.contains('tg-event')) return;
    const cols = [...e.currentTarget.querySelectorAll<HTMLElement>('.tg-col')];
    const colEl = target.closest<HTMLElement>('.tg-col');
    if (!colEl) return;
    const inCol = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.tg-event')];
    const list = inCol(colEl);
    const i = list.indexOf(target);
    let next: HTMLElement | undefined;
    if (e.key === 'ArrowDown') next = list[i + 1];
    else if (e.key === 'ArrowUp') next = list[i - 1];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list[list.length - 1];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      for (let c = cols.indexOf(colEl) + dir; c >= 0 && c < cols.length && !next; c += dir) {
        const candidates = inCol(cols[c]!);
        if (candidates.length === 0) continue;
        next = candidates.reduce((best, el) => (Math.abs(el.offsetTop - target.offsetTop) < Math.abs(best.offsetTop - target.offsetTop) ? el : best));
      }
    } else return;
    e.preventDefault();
    if (next) {
      next.focus();
      next.scrollIntoView({ block: 'nearest' });
    }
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
                <EventPill key={e.id} event={e} compact />
              ))}
          </div>
        ))}
      </div>

      <div className="tg-scroll" ref={scrollRef}>
        <div className="tg-body" style={{ ...template, height: 'calc(var(--hour-h) * 24)' }} onKeyDown={onEventKey}>
          <div className="tg-gutter" aria-hidden="true">
            {HOURS.map((h) => (
              <span key={h} className="tg-hour-label" style={{ top: hourStyle(h * 60) }}>
                {String(h).padStart(2, '0')}:00
              </span>
            ))}
          </div>
          {slotColumn ? (
            <button
              ref={slotRef}
              type="button"
              className="tg-slot"
              aria-label={slotLabel}
              aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown Home End Enter"
              style={{
                top: hourStyle(slot.minutes),
                height: hourStyle(30),
                left: `calc(3.75rem + (100% - 3.75rem) / ${columns.length} * ${slotCol})`,
                width: `calc((100% - 3.75rem) / ${columns.length})`,
              }}
              onKeyDown={onSlotKey}
              onClick={() => openEditorAt(slotColumn, slot.minutes)}
            >
              <span aria-hidden="true">{minutesToHHMM(slot.minutes)}</span>
            </button>
          ) : null}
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
  const label = eventLabel(e, cal, state.household.members);
  // Family events read "Cinema" here (the column already says which day); work events keep the owner's name.
  const title = cal.kind === 'family' ? e.title : label.line1;
  return (
    <button
      type="button"
      className={`tg-event ${short ? 'short' : ''}`}
      style={style}
      aria-label={eventAriaLabel(e, cal, state.household.members)}
      onClick={(ev) => {
        ev.stopPropagation();
        dispatch({ type: 'openDialog', dialog: { kind: 'event', id: e.id } });
      }}
    >
      <span className="tg-event-title">{seg.continuesBefore ? `↳ ${title}` : title}</span>
      <span className="tg-event-time">{compactTimeRange(e.start, e.end)}</span>
      {minutes >= 90 && e.location ? <span className="tg-event-loc">{e.location}</span> : null}
    </button>
  );
}
