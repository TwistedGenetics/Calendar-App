// Availability strips (mockup: mobile "Together Time"): a week selector, one
// seven-segment strip per partner, the legend Both available / One busy / Both
// busy, and the suggested Together Time with "Find Next Slot". Each segment is
// coloured by the day's combined state and labelled with that partner's rota entry,
// so colour is never the only cue. Unknown days (rota not published) are hatched.
import { useEffect, useState } from 'react';
import { LuChevronLeft, LuChevronRight, LuWandSparkles } from 'react-icons/lu';
import { useStore } from '../state/store';
import { addDays, formatDayMonth, formatFullDate, formatShortDate, formatTimeRange, formatWeekdayShort, isSameDay, startOfDay, startOfWeek } from '../domain/dates';
import type { Member, UserId } from '../domain/types';
import { shiftDef } from '../data/demo';
import { calVars } from './ui';
import { DAY_STATE_LABEL, useSuggestion, useWeekStrips, weekLabel, type StripDay } from './together';
import { TogetherSlot, UnknownNote } from './RightRail';

const PARTNERS: UserId[] = ['jamie', 'sam'];

/** Week shown by the strips; follows the suggestion when "Find Next Slot" moves it to another week. */
export function useStripWeek(): [Date, (d: Date) => void] {
  const { state } = useStore();
  const suggestion = useSuggestion();
  const [week, setWeek] = useState(() => startOfWeek(suggestion.window?.start ?? state.now));
  const at = suggestion.window?.start.getTime();
  useEffect(() => {
    if (at === undefined) return;
    const w = startOfWeek(new Date(at));
    setWeek((cur) => (isSameDay(cur, w) ? cur : w));
  }, [at]);
  const change = (d: Date) => {
    setWeek(d);
    suggestion.from(d);
  };
  return [week, change];
}

export function WeekSelector({ week, onChange }: { week: Date; onChange: (d: Date) => void }) {
  const { state } = useStore();
  const end = addDays(week, 6);
  return (
    <div className="week-select" role="group" aria-label="Week">
      <button type="button" className="tb-round" aria-label="Previous week" onClick={() => onChange(addDays(week, -7))}>
        <LuChevronLeft aria-hidden="true" />
      </button>
      <div className="week-select-text" aria-live="polite">
        <strong>{weekLabel(week, state.now)}</strong>
        <span className="tnum">
          {formatShortDate(week).replace(',', '')} – {formatShortDate(end).replace(',', '')}
        </span>
      </div>
      <button type="button" className="tb-round" aria-label="Next week" onClick={() => onChange(addDays(week, 7))}>
        <LuChevronRight aria-hidden="true" />
      </button>
    </div>
  );
}

function segmentText(d: StripDay, user: UserId, long: boolean): string {
  if (d.unknown[user]) return '?';
  const def = shiftDef(d.codes[user]);
  if (!def) return '';
  if (def.kind === 'off') return long ? 'Off' : '–';
  if (def.kind === 'leave') return long ? 'Leave' : 'AL';
  return long ? def.short : def.code;
}

function describe(d: StripDay, user: UserId, members: Record<UserId, Member>): string {
  const name = members[user].name;
  const def = shiftDef(d.codes[user]);
  const own = d.unknown[user] ? `${name}’s rota not published` : def?.kind === 'shift' ? `${name} on ${def.title}` : d.busy[user] ? `${name} busy` : `${name} free`;
  return `${formatFullDate(d.day)}: ${own}. ${DAY_STATE_LABEL[d.state]}.`;
}

export function PartnerStrips({ days, long }: { days: StripDay[]; long?: boolean }) {
  const { state } = useStore();
  const members = state.household.members;
  const today = startOfDay(state.now);
  return (
    <div className="strips">
      <div className="strip-row strip-days" aria-hidden="true">
        <span />
        <div className="strip">
          {days.map((d) => (
            <span key={d.day.toISOString()} className={isSameDay(d.day, today) ? 'is-today' : ''}>
              {long ? `${formatWeekdayShort(d.day)} ${d.day.getDate()}` : formatWeekdayShort(d.day).slice(0, 1)}
            </span>
          ))}
        </div>
      </div>
      {PARTNERS.map((user) => (
        <div key={user} className="strip-row">
          <span className="strip-who">
            <span className="avatar" style={calVars(`${user}-work`)} aria-hidden="true">
              {members[user].initials}
            </span>
            <span className="strip-name">{members[user].name}</span>
          </span>
          <ul className="strip" aria-label={`${members[user].name}, week of ${formatDayMonth(days[0]!.day)}`}>
            {days.map((d) => (
              <li key={d.day.toISOString()} className={`seg seg-${d.state} ${d.busy[user] ? 'is-busy' : ''}`} title={describe(d, user, members)}>
                <span aria-hidden="true">{segmentText(d, user, !!long)}</span>
                <span className="sr-only">{describe(d, user, members)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** The mockup's three states; "Unknown" is added only when the week has days past a published rota. */
export function AvailabilityLegend({ unknown }: { unknown?: boolean }) {
  return (
    <ul className="legend-row" aria-label="Legend">
      <li>
        <i className="seg-both" aria-hidden="true" /> Both available
      </li>
      <li>
        <i className="seg-one" aria-hidden="true" /> One busy
      </li>
      <li>
        <i className="seg-none" aria-hidden="true" /> Both busy
      </li>
      {unknown ? (
        <li>
          <i className="seg-unknown" aria-hidden="true" /> Unknown
        </li>
      ) : null}
    </ul>
  );
}

export function SuggestedTogether({ heading = 'Suggested Together Time', buttonClass = 'btn btn-primary btn-lg btn-block' }: { heading?: string; buttonClass?: string }) {
  const suggestion = useSuggestion();
  return (
    <section className="suggested" aria-labelledby="suggested-title">
      <h2 id="suggested-title" className="suggested-title">
        {heading}
      </h2>
      <div aria-live="polite">
        {suggestion.window ? (
          <TogetherSlot w={suggestion.window} icon="heart" />
        ) : suggestion.unknownFrom ? (
          <UnknownNote day={suggestion.unknownFrom.day} unknownFor={suggestion.unknownFrom.unknownFor} />
        ) : (
          <p className="muted">No shared free time found.</p>
        )}
      </div>
      <button type="button" className={buttonClass} onClick={suggestion.next}>
        <LuWandSparkles aria-hidden="true" />
        Find Next Slot
      </button>
    </section>
  );
}

/** Day-by-day detail under the strips (desktop): who works, and when you are both free. */
export function DayDetails({ days }: { days: StripDay[] }) {
  const { state } = useStore();
  const members = state.household.members;
  return (
    <ul className="day-details">
      {days.map((d) => {
        const a = d.availability;
        return (
          <li key={d.day.toISOString()} className={`day-detail seg-${d.state}-row`}>
            <span className={`day-detail-dot seg-${d.state}`} aria-hidden="true" />
            <span className="day-detail-date">{formatShortDate(d.day).replace(',', '')}</span>
            <span className="day-detail-state">{DAY_STATE_LABEL[d.state]}</span>
            <span className="day-detail-free">
              {d.state === 'unknown'
                ? `${a.unknownFor.map((u) => members[u].name).join(' & ')}’s rota not published`
                : a.windows.length
                  ? `Free together ${a.windows.map((w) => formatTimeRange(w.start, w.end)).join(', ')}`
                  : 'No shared free time'}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function AvailabilityStrips({ long }: { long?: boolean }) {
  const [week, setWeek] = useStripWeek();
  const days = useWeekStrips(week);
  return (
    <>
      <WeekSelector week={week} onChange={setWeek} />
      <PartnerStrips days={days} long={long} />
      <AvailabilityLegend unknown={days.some((d) => d.state === 'unknown')} />
    </>
  );
}
