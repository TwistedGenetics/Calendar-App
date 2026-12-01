import type { CSSProperties } from 'react';
import { LuCircleHelp, LuHeartHandshake, LuSettings2, LuSparkles } from 'react-icons/lu';
import { useStore } from '../state/store';
import { atTime, dateKey, formatDayMonth, formatDuration, formatShortDate, formatWeekdayShort, isSameDay, minutesToHHMM, startOfDay } from '../domain/dates';
import { upcomingWindows, type DayAvailability } from '../domain/together';
import { MEMBERS } from '../data/demo';
import { useTogether, WindowCard } from '../components/RightRail';
import { calVars } from '../components/ui';
import { newEventDraft } from '../components/EventDialog';

export function TogetherPage({ compact }: { compact?: boolean }) {
  const { state, dispatch } = useStore();
  const range = useTogether(14, startOfDay(state.now));
  const windows = upcomingWindows(range, state.now, 6)
    .slice()
    .sort((a, b) => b.minutes - a.minutes || a.start.getTime() - b.start.getTime())
    .slice(0, 4)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const t = state.together;
  const unknown = range.filter((d) => d.status === 'unknown');

  const plan = (start: Date, end: Date) => {
    const draft = newEventDraft(state, start, start.getHours() * 60 + start.getMinutes());
    draft.endMinutes = end.getHours() * 60 + end.getMinutes();
    draft.title = 'Together time';
    dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft } });
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Together Time</h1>
          <p className="page-sub">
            When you’re both free, after work, shared plans and travel or rest buffers. Suggestions only: nothing is ever booked automatically.
          </p>
        </div>
        <button type="button" className="btn" onClick={() => dispatch({ type: 'navigate', route: 'settings' })}>
          <LuSettings2 aria-hidden="true" />
          Adjust rules
        </button>
      </div>
      <div className="page-pad" style={{ display: 'grid', gap: '1.25rem' }}>
        <div className="tt-settings-chips" aria-label="Current rules">
          <span className="badge accent">
            Awake {minutesToHHMM(t.wakeStart)}–{minutesToHHMM(t.wakeEnd)}
          </span>
          <span className="badge">Travel buffer {t.commuteMinutes} min</span>
          <span className="badge">Rest after nights {Math.round(t.restAfterNightMinutes / 60)} h</span>
          <span className="badge">Shortest window {formatDuration(t.minWindowMinutes)}</span>
        </div>

        <div className="tt-layout">
          <section className="card" aria-labelledby="tl-title">
            <div className="card-head">
              <h2 className="card-title" id="tl-title">
                <LuHeartHandshake aria-hidden="true" />
                Next 14 days
              </h2>
              <div className="legend" aria-hidden={compact ? 'true' : undefined}>
                <span style={calVars('jamie-work')}>
                  <i /> Jamie
                </span>
                <span style={calVars('sam-work')}>
                  <i /> Sam
                </span>
                <span style={calVars('family')}>
                  <i /> Family
                </span>
                <span>
                  <i className="free" /> Free together
                </span>
                <span>
                  <i className="unknown" /> Unknown
                </span>
              </div>
            </div>
            <div className="card-body">
              <Timeline range={range} compact={compact} />
            </div>
          </section>

          <div style={{ display: 'grid', gap: '1rem' }}>
            <section className="card" aria-labelledby="best-title">
              <div className="card-head">
                <h2 className="card-title" id="best-title">
                  <LuSparkles aria-hidden="true" />
                  Best windows
                </h2>
              </div>
              <div className="card-body">
                {windows.length === 0 ? <p className="muted">No shared free time in the next fortnight with the current rules.</p> : null}
                {windows.map((w) => (
                  <WindowCard key={w.start.toISOString()} w={w} now={state.now} onPlan={() => plan(w.start, w.end)} />
                ))}
              </div>
            </section>
            {unknown.length > 0 ? (
              <div className="notice warn" role="note">
                <LuCircleHelp aria-hidden="true" />
                <span>
                  <strong>{[...new Set(unknown.flatMap((d) => d.unknownFor))].map((u) => MEMBERS[u].name).join(' & ')}’s rota isn’t known</strong> from{' '}
                  {formatShortDate(unknown[0]!.day)}. Missing rota coverage counts as unknown, never as free. Scan the next rota to fill the gap.
                </span>
              </div>
            ) : null}
            <div className="notice" role="note">
              <LuSparkles aria-hidden="true" />
              <span>
                Prototype logic on synthetic data. The production Together Time engine (time zones, recurring patterns, clash warnings) is scheduled for Phase 5.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Timeline({ range, compact }: { range: DayAvailability[]; compact?: boolean }) {
  const { state } = useStore();
  const { wakeStart, wakeEnd } = state.together;
  const span = wakeEnd - wakeStart;
  const pct = (d: Date, day: Date) => {
    const m = (d.getTime() - atTime(day, wakeStart).getTime()) / 60_000;
    return Math.max(0, Math.min(100, (m / span) * 100));
  };
  const ticks: number[] = [];
  for (let m = Math.ceil(wakeStart / 120) * 120; m <= wakeEnd; m += compact ? 240 : 120) ticks.push(m);
  const today = startOfDay(state.now);

  return (
    <div className="timeline" role="table" aria-label="Availability for the next 14 days">
      <div className="tl-axis" aria-hidden="true">
        <span />
        <div className="ticks">
          {ticks.map((m) => (
            <span key={m} style={{ left: `${((m - wakeStart) / span) * 100}%` }}>
              {minutesToHHMM(m)}
            </span>
          ))}
        </div>
        <span />
      </div>
      {range.map((d) => {
        const lane = (who: 'jamie' | 'sam' | 'family') =>
          d.busy
            .filter((b) => b.who === who)
            .map((b, i) => {
              const left = pct(b.start, d.day);
              const right = pct(b.end, d.day);
              if (right <= left) return null;
              return <span key={i} className="tl-block" style={{ left: `${left}%`, width: `${right - left}%` }} />;
            });
        return (
          <div className={`tl-row ${isSameDay(d.day, today) ? 'today' : ''}`} role="row" key={dateKey(d.day)}>
            <div className="tl-day" role="rowheader">
              {isSameDay(d.day, today) ? 'Today' : formatWeekdayShort(d.day)}
              <small>{formatDayMonth(d.day)}</small>
            </div>
            <div className="tl-track" role="cell" aria-label={describeDay(d)}>
              {d.status === 'unknown' ? (
                <div className="tl-unknown">Unknown: {d.unknownFor.map((u) => MEMBERS[u].name).join(' & ')}’s rota not published</div>
              ) : (
                <>
                  {d.windows.map((w, i) => (
                    <span key={i} className="tl-free" style={{ left: `${pct(w.start, d.day)}%`, width: `${pct(w.end, d.day) - pct(w.start, d.day)}%` }} />
                  ))}
                  <div className="tl-lane jamie" style={calVars('jamie-work') as CSSProperties}>
                    {lane('jamie')}
                  </div>
                  <div className="tl-lane sam" style={calVars('sam-work')}>
                    {lane('sam')}
                  </div>
                  <div className="tl-lane family" style={calVars('family')}>
                    {lane('family')}
                  </div>
                </>
              )}
            </div>
            <div className="tl-total tnum" role="cell">
              {d.status === 'unknown' ? '–' : compactDuration(d.totalFreeMinutes)}
              <small>{d.status === 'unknown' ? 'unknown' : d.status === 'none' ? 'no overlap' : 'free'}</small>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function compactDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function describeDay(d: DayAvailability): string {
  const label = d.day.toDateString();
  if (d.status === 'unknown') return `${label}: unknown, rota not published`;
  if (d.windows.length === 0) return `${label}: no shared free time`;
  return `${label}: free together ${d.windows
    .map((w) => `${minutesToHHMM(w.start.getHours() * 60 + w.start.getMinutes())} to ${minutesToHHMM(w.end.getHours() * 60 + w.end.getMinutes())}`)
    .join(', ')}`;
}
