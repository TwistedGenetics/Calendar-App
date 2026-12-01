import { useMemo, type ReactNode } from 'react';
import { LuCalendarDays, LuChevronLeft, LuChevronRight, LuHeartHandshake, LuLayers, LuPlus, LuScanLine, LuSettings } from 'react-icons/lu';
import { useStore, useVisibleEvents } from '../state/store';
import type { CalendarId, Route, ViewMode } from '../domain/types';
import {
  dateKey,
  formatFullDate,
  formatShortDate,
  formatTimeRange,
  formatWeekRange,
  formatWeekdayLong,
  isSameDay,
  isSameMonth,
  monthGrid,
  startOfDay,
  weekDays,
} from '../domain/dates';
import { CALENDAR_ORDER } from '../data/demo';
import { calVars, eventAriaLabel, OwnerDot, Segmented } from './ui';
import { periodTitle } from './Toolbar';
import { SyncStatus } from './SyncStatus';
import { eventsForMonthDay, WEEKDAYS } from './MonthView';
import { TimeGrid } from './TimeGrid';
import { AgendaView } from './AgendaView';
import { newEventDraft } from './EventDialog';
import { useTogether } from './RightRail';
import { TogetherPage } from '../pages/TogetherPage';
import { RotaPage } from '../pages/RotaPage';
import { CalendarsPage } from '../pages/CalendarsPage';
import { SettingsPage } from '../pages/SettingsPage';
import type { CalEvent } from '../domain/types';

const MOBILE_VIEWS: { value: ViewMode; label: string }[] = [
  { value: 'month', label: 'Month' },
  { value: 'agenda', label: 'Agenda' },
  { value: 'week', label: 'Week' },
  { value: 'day', label: 'Day' },
];

const TABS: { route: Route; label: string; icon: ReactNode }[] = [
  { route: 'calendar', label: 'Calendar', icon: <LuCalendarDays /> },
  { route: 'together', label: 'Together', icon: <LuHeartHandshake /> },
  { route: 'rota', label: 'Scan', icon: <LuScanLine /> },
  { route: 'calendars', label: 'Calendars', icon: <LuLayers /> },
  { route: 'settings', label: 'Settings', icon: <LuSettings /> },
];

export function MobileShell() {
  const { state, dispatch } = useStore();
  return (
    <div className="app" data-layout="mobile" aria-busy={state.loading}>
      {state.route === 'calendar' ? <MobileCalendarHeader /> : <div style={{ height: 'calc(env(safe-area-inset-top, 0px) + 0.75rem)' }} />}
      <SyncStatus placement="mobile" />
      <main className="m-main" id="main">
        {state.route === 'calendar' ? <MobileCalendarBody /> : null}
        {state.route === 'together' ? <TogetherPage compact /> : null}
        {state.route === 'rota' ? <RotaPage mobile /> : null}
        {state.route === 'calendars' ? <CalendarsPage /> : null}
        {state.route === 'settings' ? <SettingsPage mobile /> : null}
      </main>
      <nav className="bottom-nav" aria-label="Main navigation">
        {TABS.map((t) => (
          <button
            key={t.route}
            type="button"
            className="bn-item"
            aria-current={state.route === t.route ? 'page' : undefined}
            onClick={() => dispatch({ type: 'navigate', route: t.route })}
          >
            {t.route === 'rota' ? <span className="bn-scan">{t.icon}</span> : t.icon}
            {t.label}
          </button>
        ))}
      </nav>
    </div>
  );
}

function mobileTitle(view: ViewMode, cursor: Date): string {
  if (view === 'day') return formatShortDate(cursor);
  if (view === 'week') return formatWeekRange(cursor).replace(/ \d{4}$/, '');
  return periodTitle('month', cursor);
}

function MobileCalendarHeader() {
  const { state, dispatch } = useStore();
  return (
    <header className="m-header">
      <div className="m-head-row">
        <h1 className="m-title" aria-live="polite">
          {mobileTitle(state.view, state.cursor)}
        </h1>
        <button type="button" className="btn btn-sm" onClick={() => dispatch({ type: 'today' })} style={{ minHeight: '2.5rem' }}>
          Today
        </button>
        <button
          type="button"
          className="icon-btn m-add"
          aria-label="New event"
          onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: newEventDraft(state, state.cursor) } })}
        >
          <LuPlus />
        </button>
      </div>
      <div className="m-head-row">
        <button type="button" className="icon-btn" aria-label="Previous" onClick={() => dispatch({ type: 'step', dir: -1 })}>
          <LuChevronLeft />
        </button>
        <Segmented<ViewMode> className="m-views" label="Calendar view" value={state.view} onChange={(view) => dispatch({ type: 'setView', view })} options={MOBILE_VIEWS} />
        <button type="button" className="icon-btn" aria-label="Next" onClick={() => dispatch({ type: 'step', dir: 1 })}>
          <LuChevronRight />
        </button>
      </div>
    </header>
  );
}

function MobileCalendarBody() {
  const { state } = useStore();
  switch (state.view) {
    case 'month':
      return <MobileMonth />;
    case 'week':
      return <MobileWeek />;
    case 'day':
      return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', paddingTop: '0.25rem' }}>
          <TimeGrid mode="day" />
        </div>
      );
    case 'agenda':
      return <AgendaView days={21} />;
  }
}

function MobileEventCard({ event: e }: { event: CalEvent }) {
  const { state, dispatch } = useStore();
  const cal = state.calendars[e.calendarId];
  return (
    <button
      type="button"
      className="m-event"
      style={calVars(e.calendarId)}
      aria-label={eventAriaLabel(e, cal)}
      onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'event', id: e.id } })}
    >
      <span className="bar" aria-hidden="true" />
      <span style={{ minWidth: 0 }}>
        <span className="title" style={{ display: 'block' }}>
          {e.title}
        </span>
        <span className="sub">
          {e.allDay ? 'All day' : formatTimeRange(e.start, e.end)} · {cal.name}
        </span>
      </span>
      <OwnerDot cal={cal} />
    </button>
  );
}

function MobileMonth() {
  const { state, dispatch } = useStore();
  const events = useVisibleEvents();
  const weeks = useMemo(() => monthGrid(state.cursor), [state.cursor]);
  const today = startOfDay(state.now);
  const selected = state.cursor;
  const dayEvents = eventsForMonthDay(events, selected);
  const [availability] = useTogether(1, selected);
  return (
    <>
      <div className="m-month">
        <div className="m-month-head" aria-hidden="true">
          {WEEKDAYS.map((d) => (
            <div key={d}>{d.slice(0, 1)}</div>
          ))}
        </div>
        <div className="m-month-grid" role="grid" aria-label={periodTitle('month', state.cursor)}>
          {weeks.flat().map((day) => {
            const evs = eventsForMonthDay(events, day);
            const cals = CALENDAR_ORDER.filter((id) => evs.some((e) => e.calendarId === id)) as CalendarId[];
            const cls = ['m-day', isSameMonth(day, state.cursor) ? '' : 'outside', isSameDay(day, today) ? 'today' : '', isSameDay(day, selected) ? 'selected' : ''].join(' ');
            return (
              <button
                key={dateKey(day)}
                type="button"
                role="gridcell"
                className={cls}
                aria-selected={isSameDay(day, selected)}
                aria-label={`${formatFullDate(day)}, ${evs.length} event${evs.length === 1 ? '' : 's'}`}
                onClick={() => dispatch({ type: 'setCursor', date: day })}
              >
                <span className="m-day-num">{day.getDate()}</span>
                <span className="m-dots" aria-hidden="true">
                  {cals.map((id) => (
                    <span key={id} style={calVars(id)} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="m-dayhead">
        <h2>{isSameDay(selected, today) ? `Today · ${formatFullDate(selected).split(' ').slice(1).join(' ')}` : formatFullDate(selected)}</h2>
        <span className="muted" style={{ fontSize: '0.875rem' }}>
          {dayEvents.length} event{dayEvents.length === 1 ? '' : 's'}
        </span>
      </div>
      {availability && availability.status !== 'unknown' && availability.windows.length > 0 ? (
        <div style={{ padding: '0 1rem 0.6rem', display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {availability.windows.map((w) => (
            <span key={w.start.toISOString()} className="badge accent">
              <LuHeartHandshake aria-hidden="true" />
              Free together {formatTimeRange(w.start, w.end)}
            </span>
          ))}
        </div>
      ) : null}
      <div className="m-list">
        {dayEvents.length === 0 ? <p className="muted">Nothing planned.</p> : null}
        {dayEvents.map((e) => (
          <MobileEventCard key={e.id} event={e} />
        ))}
      </div>
    </>
  );
}

function MobileWeek() {
  const { state } = useStore();
  const events = useVisibleEvents();
  const today = startOfDay(state.now);
  return (
    <div className="m-week">
      {weekDays(state.cursor).map((day) => {
        const evs = eventsForMonthDay(events, day);
        return (
          <section key={dateKey(day)} className={`m-week-day ${isSameDay(day, today) ? 'today' : ''}`} aria-label={formatFullDate(day)}>
            <h3>
              {isSameDay(day, today) ? 'Today · ' : ''}
              {formatWeekdayLong(day)} {day.getDate()}
            </h3>
            <div className="m-list" style={{ padding: 0 }}>
              {evs.length === 0 ? <p className="muted">Nothing planned.</p> : evs.map((e) => <MobileEventCard key={e.id} event={e} />)}
            </div>
          </section>
        );
      })}
    </div>
  );
}

