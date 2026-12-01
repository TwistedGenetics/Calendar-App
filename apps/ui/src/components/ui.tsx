import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { LuHouse } from 'react-icons/lu';
import type { CalendarDef, CalendarId, CalEvent, Member, UserId } from '../domain/types';
import { formatFullDate, formatTimeRange } from '../domain/dates';
import { MEMBERS } from '../data/demo';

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

export function ownerOf(cal: CalendarDef): Member | null {
  return cal.ownerId ? MEMBERS[cal.ownerId] : null;
}

export function OwnerDot({ cal, size }: { cal: CalendarDef; size?: 'lg' }) {
  const owner = ownerOf(cal);
  const label = owner ? `Owned by ${owner.name}` : 'Shared by Jamie and Sam';
  const cls = size === 'lg' ? 'avatar' : 'owner-dot';
  return (
    <span className={cls} style={calVars(cal.id)} title={label} aria-hidden="true">
      {owner ? owner.initials : <LuHouse />}
    </span>
  );
}

export function eventAriaLabel(e: CalEvent, cal: CalendarDef): string {
  const owner = ownerOf(cal);
  const who = owner ? `${cal.name}, ${owner.name}’s calendar` : `${cal.name}, shared calendar`;
  const when = e.allDay ? `${formatFullDate(e.start)}, all day` : `${formatFullDate(e.start)}, ${formatTimeRange(e.start, e.end).replace('–', 'to')}`;
  return `${e.title}. ${when}. ${who}${e.location ? `. ${e.location}` : ''}`;
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  id,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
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

export function BrandMark({ className }: { className?: string }) {
  // Original mark: two interlocking rings (two partners, one shared rhythm).
  return (
    <svg className={className} viewBox="0 0 40 40" aria-hidden="true">
      <defs>
        <linearGradient id="bm-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#16D9CE" />
          <stop offset="1" stopColor="#4389EE" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="38" height="38" rx="11" fill="url(#bm-g)" />
      <circle cx="16" cy="20" r="7.5" fill="none" stroke="#04211F" strokeWidth="3" />
      <circle cx="24" cy="20" r="7.5" fill="none" stroke="#FFFFFF" strokeWidth="3" strokeOpacity="0.92" />
    </svg>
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

export function memberName(id: UserId): string {
  return MEMBERS[id].name;
}
