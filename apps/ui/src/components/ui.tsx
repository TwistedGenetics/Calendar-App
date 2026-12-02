import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { LuHouse } from 'react-icons/lu';
import type { CalendarDef, CalendarId, CalEvent, Member, UserId } from '../domain/types';
import { formatFullDate, formatTimeRange } from '../domain/dates';
import { useStore } from '../state/store';
import { eventLabel } from '../model/labels';

/** CSS custom properties that bind a component to a calendar's live colour. */
export function calVars(id: CalendarId): CSSProperties {
  return {
    '--c': `var(--cal-${id})`,
    '--c-fill': `var(--cal-${id}-fill)`,
    '--c-on': `var(--cal-${id}-on)`,
    '--c-check': `var(--cal-${id}-check)`,
    '--c-fg': `var(--cal-${id}-fg)`,
    '--c-card': `var(--cal-${id}-card)`,
  } as CSSProperties;
}

/** Household members by presentation slot, from the signed-in session. */
export type Members = Record<UserId, Member>;

export function ownerOf(cal: CalendarDef, members: Members): Member | null {
  return cal.ownerId ? members[cal.ownerId] : null;
}

export function OwnerDot({ cal, size }: { cal: CalendarDef; size?: 'lg' }) {
  const { state } = useStore();
  const members = state.household.members;
  const owner = ownerOf(cal, members);
  const label = owner ? `Owned by ${owner.name}` : `Shared by ${members.jamie.name} and ${members.sam.name}`;
  const cls = size === 'lg' ? 'avatar' : 'owner-dot';
  return (
    <span className={cls} style={calVars(cal.id)} title={label} aria-hidden="true">
      {owner ? owner.initials : <LuHouse />}
    </span>
  );
}

/** "Owned by Jamie" / "Shared (Jamie & Sam)" (mockup sidebar subtitles). */
export function ownershipText(cal: CalendarDef, members: Members): string {
  const owner = ownerOf(cal, members);
  return owner ? `Owned by ${owner.name}` : `Shared (${members.jamie.name} & ${members.sam.name})`;
}

export function eventAriaLabel(e: CalEvent, cal: CalendarDef, members: Members): string {
  const owner = ownerOf(cal, members);
  const who = owner ? `${cal.name}, ${owner.name}’s calendar` : `${cal.name}, shared calendar`;
  const range = formatTimeRange(e.start, e.end).replace('–', 'to').replace(/ \(\+1\)$/, ' the next day');
  const when = e.allDay ? `${formatFullDate(e.start)}, all day` : `${formatFullDate(e.start)}, ${range}`;
  return `${eventLabel(e, cal, members).list}. ${when}. ${who}${e.location ? `. ${e.location}` : ''}`;
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  id,
  describedBy,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  id?: string;
  /** id of a hint that describes the switch */
  describedBy?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

export interface SegOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  ariaLabel?: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div className={`segmented ${className ?? ''}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          aria-label={o.ariaLabel}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * SYNC LIFE app icon, after the mockup: a cyan calendar with binder rings framing
 * a household of three. Original artwork (no third-party assets).
 */
export function AppIcon({ className, title }: { className?: string; title?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden={title ? undefined : 'true'} role={title ? 'img' : undefined} aria-label={title}>
      <defs>
        <linearGradient id={`${id}-g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3BE7F5" />
          <stop offset="1" stopColor="#1689E6" />
        </linearGradient>
      </defs>
      <rect x="4.5" y="9" width="39" height="34.5" rx="8.5" fill="#0B2333" stroke={`url(#${id}-g)`} strokeWidth="3.4" />
      <rect x="12.2" y="3.6" width="4.6" height="10" rx="2.3" fill={`url(#${id}-g)`} />
      <rect x="21.7" y="3.6" width="4.6" height="10" rx="2.3" fill={`url(#${id}-g)`} />
      <rect x="31.2" y="3.6" width="4.6" height="10" rx="2.3" fill={`url(#${id}-g)`} />
      <g fill="#FFFFFF">
        <circle cx="24" cy="22.6" r="4.3" />
        <path d="M15.9 36.4c0-4.6 3.6-8.1 8.1-8.1s8.1 3.5 8.1 8.1v1H15.9z" />
        <circle cx="14.6" cy="25.4" r="3.2" opacity="0.92" />
        <path d="M8.8 37.4c0-3.6 2.6-6.4 5.8-6.4 1.3 0 2.4.4 3.3 1.1-1.4 1.5-2.2 3.4-2.2 5.3z" opacity="0.92" />
        <circle cx="33.4" cy="25.4" r="3.2" opacity="0.92" />
        <path d="M39.2 37.4c0-3.6-2.6-6.4-5.8-6.4-1.3 0-2.4.4-3.3 1.1 1.4 1.5 2.2 3.4 2.2 5.3z" opacity="0.92" />
      </g>
    </svg>
  );
}

/** Square checkbox filled with the calendar colour (mockup sidebar and mobile calendar list). */
export function CalCheckbox({ id, checked, onChange, label, describedBy }: { id: CalendarId; checked: boolean; onChange: () => void; label?: string; describedBy?: string }) {
  return (
    <input
      type="checkbox"
      className="cal-check"
      style={calVars(id)}
      checked={checked}
      onChange={onChange}
      aria-label={label}
      aria-describedby={describedBy}
    />
  );
}

export function useMediaQuery(query: string): boolean {
  const get = () => (typeof matchMedia === 'function' ? matchMedia(query).matches : false);
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    const mq = matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

