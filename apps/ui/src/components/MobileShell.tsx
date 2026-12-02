// Mobile (iPhone / Android) shell following the owner's mockup: a first-launch
// welcome screen; a top bar with a calendar icon (opens navigation), the month
// title and "+"; Month | Agenda | Availability; and full-screen sub-screens with a
// back arrow. The mockup has no bottom tab bar (a recorded deviation from
// DESIGN.md for the owner to confirm).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  LuCalendarDays,
  LuCamera,
  LuChevronLeft,
  LuChevronRight,
  LuEllipsis,
  LuHeart,
  LuLayers,
  LuLock,
  LuPlus,
  LuSettings,
  LuUsers,
  LuX,
} from 'react-icons/lu';
import { useStore, useVisibleEvents } from '../state/store';
import type { CalendarId, Route } from '../domain/types';
import { dateKey, formatFullDate, formatShortDate, isSameDay, isSameMonth, monthGrid, startOfDay } from '../domain/dates';
import { CALENDAR_ORDER } from '../data/demo';
import { AppIcon, CalCheckbox, calVars } from './ui';
import { periodTitle } from './Toolbar';
import { SyncStatus } from './SyncStatus';
import { eventsForMonthDay, WEEKDAYS } from './MonthView';
import { AgendaRow, AgendaView } from './AgendaView';
import { newEventDraft } from './EventDialog';
import { MobileTopBar } from './MobileBar';
import { AvailabilityStrips, SuggestedTogether } from './Availability';
import { RotaPage } from '../pages/RotaPage';
import { CalendarsPage } from '../pages/CalendarsPage';
import { SettingsPage } from '../pages/SettingsPage';

type Tab = 'month' | 'agenda' | 'availability';

const MENU: { route: Route; label: string; icon: ReactNode }[] = [
  { route: 'calendar', label: 'Calendar', icon: <LuCalendarDays aria-hidden="true" /> },
  { route: 'together', label: 'Together Time', icon: <LuHeart aria-hidden="true" /> },
  { route: 'rota', label: 'Rota Import', icon: <LuCamera aria-hidden="true" /> },
  { route: 'calendars', label: 'Calendars', icon: <LuLayers aria-hidden="true" /> },
  { route: 'settings', label: 'Settings', icon: <LuSettings aria-hidden="true" /> },
];

export function MobileShell() {
  const { state, dispatch } = useStore();
  const back = () => dispatch({ type: 'navigate', route: 'calendar' });
  if (!state.welcomed) return <Welcome />;
  const tab: Tab | null = state.route === 'availability' ? 'availability' : state.route === 'calendar' ? (state.view === 'agenda' ? 'agenda' : 'month') : null;
  return (
    <div className="app" data-layout="mobile" aria-busy={state.loading}>
      {tab ? <MobileCalendar tab={tab} /> : null}
      {state.route === 'together' ? (
        <div className="m-screen">
          <MobileTopBar title="Together Time" onBack={back} backLabel="Back to calendar" />
          <SyncStatus placement="mobile" />
          <main className="m-screen-body m-pad" id="main">
            <MobileAvailability />
          </main>
        </div>
      ) : null}
      {state.route === 'rota' ? (
        <main className="m-main" id="main">
          <RotaPage mobile />
        </main>
      ) : null}
      {state.route === 'calendars' || state.route === 'settings' ? (
        <div className="m-screen">
          <MobileTopBar title={state.route === 'calendars' ? 'Calendars' : 'Settings'} onBack={back} backLabel="Back to calendar" />
          <SyncStatus placement="mobile" />
          <main className="m-screen-body m-page" id="main">
            {state.route === 'calendars' ? <CalendarsPage /> : <SettingsPage mobile />}
          </main>
        </div>
      ) : null}
    </div>
  );
}

/** First launch (mockup screen 1). Get Started opens the demo; the link opens sign-in. */
function Welcome() {
  const { dispatch } = useStore();
  return (
    <div className="app welcome" data-layout="mobile" aria-busy="false">
      <main className="welcome-body" id="main">
        <AppIcon className="welcome-icon" />
        <h1 className="welcome-title">SYNC LIFE</h1>
        <p className="welcome-sub">The Shared Household Calendar</p>
        <ul className="welcome-list">
          <li>
            <span className="welcome-tile">
              <LuCalendarDays aria-hidden="true" />
            </span>
            Work (your own)
          </li>
          <li>
            <span className="welcome-tile">
              <LuUsers aria-hidden="true" />
            </span>
            Family (shared)
          </li>
          <li>
            <span className="welcome-tile">
              <LuHeart aria-hidden="true" />
            </span>
            Together Time
          </li>
        </ul>
        <button type="button" className="btn btn-primary btn-lg btn-block welcome-start" onClick={() => dispatch({ type: 'welcome' })}>
          Get Started
        </button>
        <button type="button" className="welcome-link" onClick={() => dispatch({ type: 'showAuth', screen: 'choose' })}>
          Sign in or Create Account
        </button>
      </main>
    </div>
  );
}

function MenuSheet({ onClose }: { onClose: () => void }) {
  const { state, dispatch } = useStore();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A modal sheet (WCAG 2.4.3): focus moves in, Tab stays inside, and closing gives focus back to the opener.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key !== 'Tab' || !ref.current) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const inside = ref.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [onClose]);
  return (
    <div className="m-menu-scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="m-menu" role="dialog" aria-modal="true" aria-label="Menu" ref={ref}>
        <div className="m-menu-head">
          <AppIcon className="m-menu-icon" />
          <span>SYNC LIFE</span>
          <button type="button" className="m-icon" aria-label="Close menu" onClick={onClose}>
            <LuX aria-hidden="true" />
          </button>
        </div>
        <nav aria-label="Main navigation">
          {MENU.map((m) => (
            <button
              key={m.route}
              type="button"
              className="m-menu-item"
              aria-current={state.route === m.route ? 'page' : undefined}
              onClick={() => {
                dispatch({ type: 'navigate', route: m.route });
                onClose();
              }}
            >
              {m.icon}
              {m.label}
            </button>
          ))}
        </nav>
        <p className="m-menu-who">
          {state.account.demoHousehold ? (
            <>Viewing as {state.household.members[state.currentUser].name} (demo). Switch in Settings › Prototype.</>
          ) : (
            <>Signed in as {state.account.info?.displayName ?? state.household.members[state.currentUser].name}.</>
          )}
        </p>
      </div>
    </div>
  );
}

function MobileCalendar({ tab }: { tab: Tab }) {
  const { state, dispatch } = useStore();
  const [menu, setMenu] = useState(false);
  const setTab = (t: Tab) => {
    if (t === 'availability') dispatch({ type: 'navigate', route: 'availability' });
    else dispatch({ type: 'setView', view: t });
  };
  return (
    <>
      <header className="m-head">
        <div className="m-topbar">
          <button type="button" className="m-icon m-cal-icon" aria-label="Menu" aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu(true)}>
            <LuCalendarDays aria-hidden="true" />
          </button>
          <div className="m-title-wrap">
            <button type="button" className="m-step" aria-label="Previous month" onClick={() => dispatch({ type: 'step', dir: -1 })}>
              <LuChevronLeft aria-hidden="true" />
            </button>
            <h1 className="m-topbar-title" aria-live="polite">
              {periodTitle('month', state.cursor)}
            </h1>
            <button type="button" className="m-step" aria-label="Next month" onClick={() => dispatch({ type: 'step', dir: 1 })}>
              <LuChevronRight aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            className="m-icon"
            aria-label="New event"
            onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: newEventDraft(state, state.cursor) } })}
          >
            <LuPlus aria-hidden="true" />
          </button>
        </div>
        <div className="segmented m-tabs" role="group" aria-label="Calendar view">
          {(['month', 'agenda', 'availability'] as Tab[]).map((t) => (
            <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>
              {t === 'month' ? 'Month' : t === 'agenda' ? 'Agenda' : 'Availability'}
            </button>
          ))}
        </div>
      </header>
      <SyncStatus placement="mobile" />
      <main className="m-main" id="main">
        {tab === 'month' ? <MobileMonth /> : null}
        {tab === 'agenda' ? (
          <div className="m-pad">
            <AgendaView days={21} from={state.now} />
          </div>
        ) : null}
        {tab === 'availability' ? (
          <div className="m-pad">
            <MobileAvailability />
          </div>
        ) : null}
      </main>
      {menu ? <MenuSheet onClose={() => setMenu(false)} /> : null}
    </>
  );
}

/** Mockup screen 6: week selector, strips, legend, Suggested Together Time, Find Next Slot. */
function MobileAvailability() {
  return (
    <div className="m-avail">
      <AvailabilityStrips />
      <SuggestedTogether />
    </div>
  );
}

function MobileMonth() {
  const { state, dispatch } = useStore();
  const events = useVisibleEvents();
  const weeks = useMemo(() => monthGrid(state.cursor), [state.cursor]);
  const today = startOfDay(state.now);
  const selected = state.cursor;
  const dayEvents = eventsForMonthDay(events, selected);
  return (
    <>
      <div className="m-month">
        <div className="m-month-head" aria-hidden="true">
          {WEEKDAYS.map((d) => (
            <div key={d}>
              <span className="wd-long">{d}</span>
              <span className="wd-short">{d[0]}</span>
            </div>
          ))}
        </div>
        <div className="m-month-grid" role="grid" aria-label={periodTitle('month', state.cursor)}>
          {weeks.map((week) => (
            <div key={dateKey(week[0]!)} role="row" className="m-month-row">
              {week.map((day) => {
                if (!isSameMonth(day, state.cursor)) return <span key={dateKey(day)} role="gridcell" className="m-day empty" aria-hidden="true" />;
                const evs = eventsForMonthDay(events, day);
                const cals = CALENDAR_ORDER.filter((id) => evs.some((e) => e.calendarId === id)) as CalendarId[];
                const cls = ['m-day', isSameDay(day, today) ? 'today' : '', isSameDay(day, selected) ? 'selected' : ''].join(' ');
                return (
                  <button
                    key={dateKey(day)}
                    type="button"
                    role="gridcell"
                    className={cls}
                    aria-selected={isSameDay(day, selected)}
                    aria-label={`${formatFullDate(day)}${isSameDay(day, today) ? ', today' : ''}, ${evs.length} event${evs.length === 1 ? '' : 's'}`}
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
          ))}
        </div>
      </div>
      <MobileCalendarList />
      <section className="m-dayhead" aria-labelledby="m-day-title">
        <h2 id="m-day-title">
          {isSameDay(selected, today) ? (
            <>
              Today <span aria-hidden="true">•</span> <span className="agenda-today">{formatShortDate(selected).replace(',', '')}</span>
            </>
          ) : (
            formatShortDate(selected).replace(',', '')
          )}
        </h2>
        <div className="agenda-list">
          {dayEvents.length === 0 ? <p className="muted">Nothing planned.</p> : null}
          {dayEvents.map((e) => (
            <AgendaRow key={e.id} event={e} />
          ))}
        </div>
      </section>
    </>
  );
}

/** Calendar list under the month grid (mockup): checkbox, name, lock or people, "⋯". */
function MobileCalendarList() {
  const { state, dispatch } = useStore();
  return (
    <ul className="m-cal-list" aria-label="Calendars">
      {CALENDAR_ORDER.map((id) => {
        const cal = state.calendars[id];
        const whose = cal.kind === 'family' ? 'shared' : cal.ownerId === state.currentUser ? 'mine' : `${state.household.members[cal.ownerId!].name}’s`;
        return (
          <li key={id} className="m-cal-row" style={calVars(id)}>
            <label className="m-cal-toggle">
              <CalCheckbox id={id} checked={cal.visible} onChange={() => dispatch({ type: 'toggleCalendar', id })} />
              <span className="m-cal-name">
                {cal.name} <span className="m-cal-whose">({whose})</span>
              </span>
            </label>
            <span className="m-cal-kind" title={cal.kind === 'work' ? 'Only its owner can change events' : 'Both of you can edit'}>
              {cal.kind === 'work' ? <LuLock aria-hidden="true" /> : <LuUsers aria-hidden="true" />}
              <span className="sr-only">{cal.kind === 'work' ? 'Only its owner can change events' : 'Both of you can edit'}</span>
            </span>
            <button type="button" className="m-icon m-cal-more" aria-label={`${cal.name} settings`} onClick={() => dispatch({ type: 'navigate', route: 'calendars' })}>
              <LuEllipsis aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
