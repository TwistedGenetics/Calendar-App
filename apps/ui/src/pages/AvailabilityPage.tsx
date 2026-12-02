import { useStore } from '../state/store';
import { minutesToHHMM } from '../domain/dates';
import { useWeekStrips } from '../components/together';
import { AvailabilityLegend, DayDetails, PartnerStrips, SuggestedTogether, useStripWeek, WeekSelector } from '../components/Availability';

/** Desktop Availability: the mobile Together Time strips, with day-by-day detail. */
export function AvailabilityPage() {
  const { state, dispatch } = useStore();
  const [week, setWeek] = useStripWeek();
  const days = useWeekStrips(week);
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Availability</h1>
          <p className="page-sub">Week by week: when you’re working, and when you’re both free. Days after a published rota ends are unknown, never free.</p>
        </div>
        <button type="button" className="btn btn-outline" onClick={() => dispatch({ type: 'navigate', route: 'together' })}>
          Together Time details
        </button>
      </div>
      <div className="page-pad avail-layout">
        <section className="card avail-card" aria-label="Week availability">
          <WeekSelector week={week} onChange={setWeek} />
          <PartnerStrips days={days} long />
          <AvailabilityLegend unknown={days.some((d) => d.state === 'unknown')} />
          <DayDetails days={days} />
        </section>
        <div className="card avail-side">
          <SuggestedTogether />
          <p className="hint">
            Suggestions only: nothing is booked. Waking hours {minutesToHHMM(state.together.wakeStart)}–{minutesToHHMM(state.together.wakeEnd)},{' '}
            {state.together.commuteMinutes} min travel either side of shifts and {Math.round(state.together.restAfterNightMinutes / 60)} h rest after nights
            (Settings).
          </p>
        </div>
      </div>
    </div>
  );
}
