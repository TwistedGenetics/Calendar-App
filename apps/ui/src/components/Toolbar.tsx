import { LuCamera, LuChevronLeft, LuChevronRight, LuPlus } from 'react-icons/lu';
import { useStore } from '../state/store';
import type { ViewMode } from '../domain/types';
import { formatMonthYear, formatShortDate, formatWeekRange, isSameDay, isSameMonth, startOfWeek } from '../domain/dates';
import { Segmented } from './ui';
import { newEventDraft } from './EventDialog';
import { NotificationsButton, SearchControl } from './HeaderTools';

/** Views offered in Settings > Default view (Agenda opens from "Upcoming", `A` or search). */
export const VIEW_OPTIONS: { value: ViewMode; label: string }[] = [
  { value: 'month', label: 'Month' },
  { value: 'week', label: 'Week' },
  { value: 'day', label: 'Day' },
  { value: 'agenda', label: 'Agenda' },
];

/** The mockup's header switcher: Month | Week | Day. */
const SWITCHER: { value: ViewMode; label: string }[] = VIEW_OPTIONS.filter((o) => o.value !== 'agenda');

export function periodTitle(view: ViewMode, cursor: Date): string {
  switch (view) {
    case 'month':
      return formatMonthYear(cursor);
    case 'week':
      return formatWeekRange(cursor);
    case 'day':
      return `${formatShortDate(cursor).replace(',', '')} ${cursor.getFullYear()}`;
    case 'agenda':
      return 'Agenda';
  }
}

function showsToday(view: ViewMode, cursor: Date, now: Date): boolean {
  if (view === 'month') return isSameMonth(cursor, now);
  if (view === 'week') return isSameDay(startOfWeek(cursor), startOfWeek(now));
  return isSameDay(cursor, now);
}

export function Toolbar() {
  const { state, dispatch } = useStore();
  const unit = state.view === 'agenda' ? 'fortnight' : state.view;
  return (
    <header className="toolbar" aria-label="Calendar controls">
      <div className="tb-period">
        <button type="button" className="tb-round" aria-label={`Previous ${unit}`} onClick={() => dispatch({ type: 'step', dir: -1 })}>
          <LuChevronLeft aria-hidden="true" />
        </button>
        <h1 className="period-title" aria-live="polite">
          {periodTitle(state.view, state.cursor)}
        </h1>
        <button type="button" className="tb-round" aria-label={`Next ${unit}`} onClick={() => dispatch({ type: 'step', dir: 1 })}>
          <LuChevronRight aria-hidden="true" />
        </button>
        {/* Only offered once you have moved away from today, so the default header matches the mockup. */}
        {!showsToday(state.view, state.cursor, state.now) ? (
          <button type="button" className="btn btn-sm btn-ghost tb-today" onClick={() => dispatch({ type: 'today' })} title="Today (T)">
            Today
          </button>
        ) : null}
      </div>
      <div className="tb-center">
        <Segmented<ViewMode>
          className="view-switch"
          label="Calendar view"
          value={state.view}
          onChange={(view) => dispatch({ type: 'setView', view })}
          options={SWITCHER}
        />
      </div>
      <div className="tb-actions">
        <SearchControl />
        <NotificationsButton />
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: newEventDraft(state, state.cursor) } })}
        >
          <LuPlus aria-hidden="true" />
          New Event
        </button>
        <button type="button" className="btn btn-outline" onClick={() => dispatch({ type: 'navigate', route: 'rota' })}>
          <LuCamera aria-hidden="true" />
          Scan Rota
        </button>
      </div>
    </header>
  );
}
