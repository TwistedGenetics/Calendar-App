import { LuCalendar, LuChevronLeft, LuChevronRight, LuPlus, LuScanLine } from 'react-icons/lu';
import { useStore } from '../state/store';
import type { ViewMode } from '../domain/types';
import { formatFullDateYear, formatMonthYear, formatWeekRange } from '../domain/dates';
import { Segmented } from './ui';
import { newEventDraft } from './EventDialog';

export const VIEW_OPTIONS: { value: ViewMode; label: string }[] = [
  { value: 'month', label: 'Month' },
  { value: 'week', label: 'Week' },
  { value: 'day', label: 'Day' },
  { value: 'agenda', label: 'Agenda' },
];

export function periodTitle(view: ViewMode, cursor: Date): string {
  switch (view) {
    case 'month':
      return formatMonthYear(cursor);
    case 'week':
      return formatWeekRange(cursor);
    case 'day':
      return formatFullDateYear(cursor);
    case 'agenda':
      return `From ${formatFullDateYear(cursor)}`;
  }
}

export function Toolbar() {
  const { state, dispatch } = useStore();
  const unit = state.view === 'agenda' ? 'fortnight' : state.view;
  return (
    <div className="toolbar" role="toolbar" aria-label="Calendar controls">
      <div className="toolbar-row">
        <h1 className="period-title" aria-live="polite">
          {periodTitle(state.view, state.cursor)}
        </h1>
        <div className="toolbar-spacer" />
        <button type="button" className="btn" onClick={() => dispatch({ type: 'navigate', route: 'rota' })}>
          <LuScanLine aria-hidden="true" />
          Scan Rota
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: newEventDraft(state, state.cursor) } })}
        >
          <LuPlus aria-hidden="true" />
          New Event
        </button>
      </div>
      <div className="toolbar-row">
        <div className="toolbar-nav">
          <button type="button" className="icon-btn" aria-label={`Previous ${unit}`} onClick={() => dispatch({ type: 'step', dir: -1 })}>
            <LuChevronLeft />
          </button>
          <button type="button" className="icon-btn" aria-label={`Next ${unit}`} onClick={() => dispatch({ type: 'step', dir: 1 })}>
            <LuChevronRight />
          </button>
          <button type="button" className="btn" onClick={() => dispatch({ type: 'today' })}>
            <LuCalendar aria-hidden="true" />
            Today
          </button>
        </div>
        <div className="toolbar-spacer" />
        <Segmented<ViewMode> label="Calendar view" value={state.view} onChange={(view) => dispatch({ type: 'setView', view })} options={VIEW_OPTIONS} />
      </div>
    </div>
  );
}
