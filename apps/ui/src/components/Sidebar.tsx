import { LuCalendarDays, LuHeartHandshake, LuLayers, LuLock, LuScanLine, LuSearch, LuSettings, LuUsers } from 'react-icons/lu';
import type { ReactNode } from 'react';
import { useStore } from '../state/store';
import type { Route, UserId } from '../domain/types';
import { CALENDAR_ORDER, MEMBERS } from '../data/demo';
import { accessFor, accessLabel } from '../domain/permissions';
import { BrandMark, calVars, OwnerDot, Segmented } from './ui';
import { SyncStatus } from './SyncStatus';

export const NAV: { route: Route; label: string; icon: ReactNode }[] = [
  { route: 'calendar', label: 'Calendar', icon: <LuCalendarDays /> },
  { route: 'together', label: 'Together Time', icon: <LuHeartHandshake /> },
  { route: 'rota', label: 'Scan Rota', icon: <LuScanLine /> },
  { route: 'calendars', label: 'Calendars', icon: <LuLayers /> },
  { route: 'settings', label: 'Settings', icon: <LuSettings /> },
];

export function Sidebar() {
  const { state, dispatch } = useStore();
  return (
    <aside className="sidebar" aria-label="Main navigation">
      <div className="brand">
        <BrandMark className="brand-mark" />
        <div>
          <div className="brand-name">SYNC LIFE</div>
          <div className="brand-sub">Jamie &amp; Sam</div>
        </div>
      </div>

      <div className="search">
        <LuSearch aria-hidden="true" />
        <input
          type="search"
          placeholder="Search events"
          aria-label="Search events"
          value={state.search}
          onChange={(e) => {
            dispatch({ type: 'setSearch', value: e.target.value });
            // Results read best as a list, so searching opens the Agenda view.
            if (e.target.value.trim() && (state.route !== 'calendar' || state.view !== 'agenda')) dispatch({ type: 'setView', view: 'agenda' });
          }}
          data-shortcut="search"
        />
      </div>

      <nav className="nav">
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
        <div className="side-heading" id="side-cals">
          Calendars
        </div>
        {CALENDAR_ORDER.map((id) => {
          const cal = state.calendars[id];
          const access = accessFor(cal, state.currentUser);
          return (
            <label key={id} className="cal-toggle" style={calVars(id)}>
              <input
                type="checkbox"
                className="cal-check"
                checked={cal.visible}
                onChange={() => dispatch({ type: 'toggleCalendar', id })}
                aria-describedby={`side-cal-meta-${id}`}
              />
              <span className="cal-toggle-text">
                <span className="cal-toggle-name">{cal.name}</span>
                <span className="cal-toggle-meta" id={`side-cal-meta-${id}`}>
                  {access === 'viewer' ? <LuLock aria-hidden="true" /> : null}
                  {cal.ownerId ? `${MEMBERS[cal.ownerId].name}’s · ${accessLabel(access)}` : `Shared · ${accessLabel(access)}`}
                </span>
              </span>
              <OwnerDot cal={cal} />
            </label>
          );
        })}
      </section>

      <div className="side-foot">
        <SyncStatus placement="sidebar" />
        <div className="viewer-card">
          <div className="viewer-row">
            <span className="avatar" style={calVars(state.currentUser === 'jamie' ? 'jamie-work' : 'sam-work')} aria-hidden="true">
              {MEMBERS[state.currentUser].initials}
            </span>
            <div>
              <div className="viewer-label">Signed in as (demo)</div>
              <div className="viewer-name">{MEMBERS[state.currentUser].name}</div>
            </div>
            <LuUsers aria-hidden="true" style={{ marginLeft: 'auto', color: 'var(--muted)' }} />
          </div>
          <Segmented<UserId>
            label="Switch demo user"
            value={state.currentUser}
            onChange={(user) => dispatch({ type: 'setUser', user })}
            options={[
              { value: 'jamie', label: 'Jamie' },
              { value: 'sam', label: 'Sam' },
            ]}
          />
        </div>
      </div>
    </aside>
  );
}
