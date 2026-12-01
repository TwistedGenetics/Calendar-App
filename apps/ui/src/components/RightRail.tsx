import { useMemo, type CSSProperties } from 'react';
import { LuArrowRight, LuCalendarRange, LuCircleHelp, LuHeartHandshake, LuInfo } from 'react-icons/lu';
import type { WorkHours } from '@synclife/contracts';
import { useStore, type State } from '../state/store';
import {
  addDays,
  formatDuration,
  formatShortDate,
  formatTime,
  formatTimeRange,
  relativeDayLabel,
  startOfDay,
  startOfWeek,
} from '../domain/dates';
import { computeRange, upcomingWindows, type DayAvailability, type FreeWindow } from '../domain/together';
import type { CalEvent, CalendarId } from '../domain/types';
import { MEMBERS } from '../data/demo';
import { engine } from '../services/engine';
import { calVars, eventAriaLabel, OwnerDot } from './ui';

/** Together Time for `days` days from `from` (engine seam: calculateAvailability). */
export function useTogether(days: number, from?: Date): DayAvailability[] {
  const { state } = useStore();
  const start = from ?? state.now;
  return useMemo(
    () => computeRange(start, days, { records: state.records, calendars: state.contractCalendars, index: state.household }, state.together, state.coverage),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [start.getTime(), days, state.records, state.contractCalendars, state.household, state.together, state.coverage],
  );
}

export function upcomingEvents(events: CalEvent[], now: Date, days: number, limit: number): CalEvent[] {
  const horizon = addDays(startOfDay(now), days);
  return events.filter((e) => e.end > now && e.start < horizon).slice(0, limit);
}

/** Work hours excluding breaks for one calendar (engine seam: calculateWorkHours). */
export function workHours(state: Pick<State, 'records' | 'household'>, calendarId: CalendarId, from: Date, to: Date): WorkHours {
  const window = { start: from.toISOString(), end: to.toISOString() };
  return engine.calculateWorkHours(engine.expandEvents(Object.values(state.records), window), state.household.calendarIds[calendarId], window);
}

export function UpcomingCard({ limit = 6 }: { limit?: number }) {
  const { state, dispatch } = useStore();
  const visible = state.events.filter((e) => state.calendars[e.calendarId].visible);
  const items = upcomingEvents(visible, state.now, 7, limit);
  const weekStart = startOfWeek(state.now);
  const weekEnd = addDays(weekStart, 7);
  const jamieMin = workHours(state, 'jamie-work', weekStart, weekEnd).workedMinutes;
  const samShifts = workHours(state, 'sam-work', weekStart, weekEnd).count;
  const restOfWeek = useTogether(Math.max(1, Math.round((weekEnd.getTime() - startOfDay(state.now).getTime()) / 86_400_000)));
  const freeMin = upcomingWindows(restOfWeek, state.now, 50).reduce((s, w) => s + w.minutes, 0);

  const groups = new Map<string, CalEvent[]>();
  for (const e of items) {
    const label = e.start < state.now ? 'Now' : relativeDayLabel(e.start, state.now);
    groups.set(label, [...(groups.get(label) ?? []), e]);
  }

  return (
    <section className="card" aria-labelledby="up-title">
      <div className="card-head">
        <h2 className="card-title" id="up-title">
          <LuCalendarRange aria-hidden="true" />
          Upcoming
        </h2>
        <button type="button" className="link-btn" onClick={() => dispatch({ type: 'setView', view: 'agenda' })}>
          Agenda <LuArrowRight aria-hidden="true" />
        </button>
      </div>
      <div className="card-body">
        <div className="up-label">This week</div>
        <div className="stat-row" aria-label="This week">
          <div className="stat" style={calVars('jamie-work')}>
            <div className="stat-value tnum">
              <i aria-hidden="true" />
              {Math.round(jamieMin / 60)}h
            </div>
            <div className="stat-label">Jamie working</div>
          </div>
          <div className="stat" style={calVars('sam-work')}>
            <div className="stat-value tnum">
              <i aria-hidden="true" />
              {samShifts}
            </div>
            <div className="stat-label">Sam’s shifts</div>
          </div>
          <div className="stat" style={{ '--c': 'var(--accent)' } as CSSProperties}>
            <div className="stat-value tnum">
              <i aria-hidden="true" />
              {Math.round(freeMin / 60)}h
            </div>
            <div className="stat-label">Free together</div>
          </div>
        </div>
        {items.length === 0 ? <p className="muted">Nothing in the next 7 days.</p> : null}
        {[...groups.entries()].map(([label, evs]) => (
          <div className="up-group" key={label}>
            <div className="up-label">{label}</div>
            {evs.map((e) => (
              <button
                key={e.id}
                type="button"
                className="up-item"
                style={calVars(e.calendarId)}
                aria-label={eventAriaLabel(e, state.calendars[e.calendarId])}
                onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'event', id: e.id } })}
              >
                <span className="bar" aria-hidden="true" />
                <span style={{ minWidth: 0 }}>
                  <span className="title" style={{ display: 'block' }}>
                    {e.title}
                  </span>
                  <span className="time">{e.allDay ? 'All day' : formatTimeRange(e.start, e.end)}</span>
                </span>
                <OwnerDot cal={state.calendars[e.calendarId]} />
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

export function WindowCard({ w, now, onPlan }: { w: FreeWindow; now: Date; onPlan?: () => void }) {
  return (
    <div className="tt-window">
      <div className="tt-window-head">
        <span className="tt-when">{relativeDayLabel(w.start, now)}</span>
        <span className="tt-dur">{formatDuration(w.minutes)}</span>
      </div>
      <span className="tt-time">
        {formatTime(w.start)} – {formatTime(w.end)}
      </span>
      <span className="tt-why">
        <LuInfo aria-hidden="true" />
        <span>
          From: {w.startReason}. Until: {w.endReason}.
        </span>
      </span>
      {onPlan ? (
        <button type="button" className="link-btn" style={{ justifySelf: 'start' }} onClick={onPlan}>
          Plan something <LuArrowRight aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function TogetherCard() {
  const { state, dispatch } = useStore();
  const range = useTogether(14);
  const windows = upcomingWindows(range, state.now, 3);
  const unknownFrom = range.find((d) => d.status === 'unknown');
  return (
    <section className="card" aria-labelledby="tt-title">
      <div className="card-head">
        <h2 className="card-title" id="tt-title">
          <LuHeartHandshake aria-hidden="true" />
          Together Time
        </h2>
        <button type="button" className="link-btn" onClick={() => dispatch({ type: 'navigate', route: 'together' })}>
          All <LuArrowRight aria-hidden="true" />
        </button>
      </div>
      <div className="card-body">
        {windows.length === 0 ? <p className="muted">No shared free time found in the next fortnight.</p> : null}
        {windows.map((w) => (
          <WindowCard key={w.start.toISOString()} w={w} now={state.now} />
        ))}
        {unknownFrom ? (
          <div className="notice" style={{ marginTop: '0.75rem' }}>
            <LuCircleHelp aria-hidden="true" />
            <span>
              <strong>{unknownFrom.unknownFor.map((u) => MEMBERS[u].name).join(' & ')}’s rota</strong> isn’t known after{' '}
              {formatShortDate(addDays(unknownFrom.day, -1))}. Those days show as unknown, not free.
            </span>
          </div>
        ) : null}
      </div>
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
