import { LuCalendarDays, LuCamera, LuClock, LuHeart, LuLock, LuPlus, LuSettings, LuUsers } from 'react-icons/lu';
import type { ReactNode } from 'react';
import { useStore } from '../state/store';
import type { Route } from '../domain/types';
import { CALENDAR_ORDER } from '../data/demo';
import { accessFor, accessLabel } from '../domain/permissions';
import { AppIcon, CalCheckbox, calVars, ownershipText } from './ui';
import { SyncStatus } from './SyncStatus';

/** Main sections, in the mockup's order. */
export const NAV: { route: Route; label: string; icon: ReactNode }[] = [
  { route: 'calendar', label: 'Calendar', icon: <LuCalendarDays /> },
  { route: 'together', label: 'Together Time', icon: <LuHeart /> },
  { route: 'rota', label: 'Rota Import', icon: <LuCamera /> },
  { route: 'availability', label: 'Availability', icon: <LuClock /> },
  { route: 'settings', label: 'Settings', icon: <LuSettings /> },
];

export function Sidebar() {
  const { state, dispatch } = useStore();
  return (
    <aside className="sidebar" aria-label="Main navigation">
      <div className="brand">
        <AppIcon className="brand-mark" />
        <span className="brand-name">SYNC LIFE</span>
      </div>

      <nav className="nav" aria-label="Sections">
        {NAV.map((item) => (
          <button
            key={item.route}
            type="button"
            className="nav-item"
            aria-current={state.route === item.route ? 'page' : undefined}
            onClick={() => dispatch({ type: 'navigate', route: item.route })}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </nav>

      <section className="side-section" aria-labelledby="side-cals">
        <div className="side-heading">
          <h2 id="side-cals">Calendars</h2>
          <button
            type="button"
            className="side-add"
            aria-label="Manage calendars: ownership and colours"
            title="Manage calendars"
            aria-current={state.route === 'calendars' ? 'page' : undefined}
            onClick={() => dispatch({ type: 'navigate', route: 'calendars' })}
          >
            <LuPlus aria-hidden="true" />
          </button>
        </div>
        {CALENDAR_ORDER.map((id) => {
          const cal = state.calendars[id];
          const access = accessFor(cal, state.currentUser);
          return (
            <div key={id} className="cal-row" style={calVars(id)}>
              <label className="cal-toggle">
                <CalCheckbox id={id} checked={cal.visible} onChange={() => dispatch({ type: 'toggleCalendar', id })} describedBy={`side-cal-meta-${id}`} />
                <span className="cal-toggle-text">
                  <span className="cal-toggle-name">{cal.name}</span>
                  <span className="cal-toggle-meta" id={`side-cal-meta-${id}`}>
                    {ownershipText(cal, state.household.members)}
                    <span className="sr-only">. You: {accessLabel(access)}</span>
                  </span>
                </span>
              </label>
              <button
                type="button"
                className="cal-manage"
                aria-label={`${cal.name} settings (${cal.kind === 'work' ? 'only its owner can change events' : 'both of you can edit'})`}
                title={cal.kind === 'work' ? `Only ${cal.ownerId === 'jamie' ? 'Jamie' : 'Sam'} can add, edit or delete events` : 'Both of you can add, edit and delete events'}
                onClick={() => dispatch({ type: 'navigate', route: 'calendars' })}
              >
                {cal.kind === 'work' ? <LuLock aria-hidden="true" /> : <LuUsers aria-hidden="true" />}
              </button>
            </div>
          );
        })}
      </section>

      <div className="side-foot">
        <SyncStatus placement="sidebar" />
      </div>
    </aside>
  );
}
