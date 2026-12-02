import { useEffect, useState, type CSSProperties } from 'react';
import { LuCalendar, LuCheck, LuDownload, LuEye, LuLock, LuPalette, LuRotateCcw, LuShieldCheck, LuUserX, LuUsers } from 'react-icons/lu';
import { calendarIcs, downloadText, icsAvailable } from '../services/calendarExport';
import { useStore } from '../state/store';
import type { CalendarDef, UserId } from '../domain/types';
import { accessFor, accessLabel, canManageCalendar } from '../domain/permissions';
import { calendarPalette, contrastRatio, isValidHex, onColour } from '../domain/colour';
import { CALENDAR_ORDER } from '../data/demo';
import { CALENDAR_SWATCHES, THEMES } from '../theme/tokens';
import { calVars, OwnerDot, Switch } from '../components/ui';
import { useResolvedTheme } from '../theme/useTheme';

export function CalendarsPage() {
  const { state } = useStore();
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Calendars</h1>
          <p className="page-sub">
            Three calendars, clear ownership. Each partner owns their work calendar; both of you can read all three; Family is shared and both can edit it.
          </p>
        </div>
      </div>
      <div className="page-pad" style={{ display: 'grid', gap: '1.25rem' }}>
        <div className="cal-cards">
          {CALENDAR_ORDER.map((id) => (
            <CalendarCard key={id} cal={state.calendars[id]} />
          ))}
        </div>
        <HouseholdCard />
      </div>
    </div>
  );
}

function CalendarCard({ cal }: { cal: CalendarDef }) {
  const { state, dispatch, commands } = useStore();
  const theme = useResolvedTheme();
  const t = THEMES[theme];
  const me = state.currentUser;
  const myAccess = accessFor(cal, me);
  const canManage = canManageCalendar(cal, me);
  const owner = cal.ownerId ? state.household.members[cal.ownerId] : null;
  const [hex, setHex] = useState(cal.colour);
  const [name, setName] = useState(cal.name);
  useEffect(() => setHex(cal.colour), [cal.colour]);
  useEffect(() => setName(cal.name), [cal.name]);

  // The exact colours the calendar is drawn with in this theme (all contrast-tested).
  const palette = calendarPalette(cal.colour, t);
  const fillContrast = contrastRatio(palette.onFill, palette.fill);
  const cardContrast = contrastRatio(t.cardText, palette.card);
  const fgContrast = contrastRatio(palette.text, t.panel);
  const pass = fillContrast >= 4.5 && cardContrast >= 4.5 && fgContrast >= 4.5;

  const setColour = (c: string) => dispatch({ type: 'setCalendarColour', id: cal.id, colour: c });

  return (
    <section className="card cal-card" style={calVars(cal.id)} aria-labelledby={`cal-${cal.id}-name`}>
      <div className="cal-card-head">
        <OwnerDot cal={cal} size="lg" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 className="cal-card-name" id={`cal-${cal.id}-name`}>
            {cal.name}
          </h2>
          <div className="muted" style={{ fontSize: '0.9375rem' }}>
            {owner ? `Work calendar · owned by ${owner.name}` : 'Shared household calendar'}
          </div>
        </div>
        <span className={`badge ${myAccess === 'viewer' ? 'warn' : 'ok'}`}>
          {myAccess === 'viewer' ? <LuLock aria-hidden="true" /> : <LuShieldCheck aria-hidden="true" />}
          You: {accessLabel(myAccess)}
        </span>
      </div>

      <div className="access-list" aria-label="Who can do what">
        {(['jamie', 'sam'] as UserId[]).map((u) => {
          const a = accessFor(cal, u);
          return (
            <div key={u} className="access-row">
              <span className="avatar" style={calVars(u === 'jamie' ? 'jamie-work' : 'sam-work')} aria-hidden="true">
                {state.household.members[u].initials}
              </span>
              <span className="who">
                {state.household.members[u].name}
                {u === me ? ' (you)' : ''}
              </span>
              <span className="muted" style={{ fontSize: '0.9375rem' }}>
                {a === 'owner' ? 'Add, edit, delete, import' : a === 'editor' ? 'Add, edit, delete' : 'View only'}
              </span>
              <span className={`badge ${a === 'viewer' ? '' : 'accent'}`}>{accessLabel(a)}</span>
            </div>
          );
        })}
        <div className="access-row">
          <span className="avatar" style={{ '--c-fill': 'var(--sunken)', '--c-on': 'var(--muted)', boxShadow: 'inset 0 0 0 1px var(--border-strong)' } as CSSProperties} aria-hidden="true">
            <LuUserX />
          </span>
          <span className="who">Anyone else</span>
          <span className="badge">No access</span>
        </div>
      </div>

      {cal.kind === 'work' ? (
        <div className="notice" role="note">
          <LuLock aria-hidden="true" />
          <span>
            Work calendars can’t be transferred or shared further. Only {owner?.name} can add, change, delete or import shifts here.
          </span>
        </div>
      ) : null}

      <div className="set-row" style={{ padding: '0.25rem 0', border: 0 }}>
        <LuEye aria-hidden="true" style={{ color: 'var(--muted)' }} />
        <div className="set-text">
          <div className="set-label">Show in my views</div>
        </div>
        <Switch checked={cal.visible} onChange={() => dispatch({ type: 'toggleCalendar', id: cal.id })} label={`Show ${cal.name}`} />
      </div>

      <label className="field">
        <span>Name</span>
        <input
          className="input"
          value={name}
          disabled={!canManage}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onBlur={async () => {
            // Shared data: renamed through the repository (owner-only for work calendars); restored if refused.
            if (!(await commands.renameCalendar(cal.id, name))) setName(cal.name);
          }}
          aria-describedby={canManage ? undefined : `cal-${cal.id}-rename-hint`}
        />
        {!canManage ? (
          <span className="hint" id={`cal-${cal.id}-rename-hint`}>
            Only {owner?.name} can rename this calendar.
          </span>
        ) : null}
      </label>

      <div className="field">
        <span className="field-label" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <LuPalette aria-hidden="true" /> Colour
        </span>
        <div className="swatches" role="group" aria-label={`Colour for ${cal.name}`}>
          {CALENDAR_SWATCHES.map((s) => (
            <button
              key={s}
              type="button"
              className="swatch"
              style={{ '--s': s, '--s-on': onColour(s) } as CSSProperties}
              aria-pressed={cal.colour.toUpperCase() === s}
              aria-label={`Use ${s}`}
              onClick={() => setColour(s)}
            >
              {cal.colour.toUpperCase() === s ? <LuCheck aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
        <div className="colour-custom">
          <input type="color" value={cal.colour} onChange={(e) => setColour(e.target.value)} aria-label={`Custom colour for ${cal.name}`} />
          <input
            className="input"
            value={hex}
            onChange={(e) => {
              setHex(e.target.value);
              if (isValidHex(e.target.value)) setColour(e.target.value);
            }}
            aria-label="Hex colour"
            aria-invalid={!isValidHex(hex)}
          />
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setColour(cal.defaultColour)} disabled={cal.colour === cal.defaultColour}>
            <LuRotateCcw aria-hidden="true" />
            Default
          </button>
        </div>
        <div className="preview-pills" aria-label="Preview">
          <span className="pill two-line" aria-hidden="true">
            <span className="pill-title">{owner ? `${owner.name} – Day` : cal.name}</span>
            <span className="pill-sub">{owner ? '08:00 – 16:00' : 'Cinema 19:00'}</span>
          </span>
          <span className="event-row preview-card" aria-hidden="true">
            <span className="tile">
              <LuCalendar />
            </span>
            <span className="what">
              <span className="title">{owner ? `${owner.name} – Day Shift` : `${cal.name} – Cinema`}</span>
              <span className="sub">{owner ? '08:00 – 16:00' : '19:00 – 22:00'}</span>
            </span>
            <span />
          </span>
        </div>
        <span className={pass ? 'hint' : 'error-text'} role="status">
          {pass ? '✓ ' : '⚠ '}Text contrast on this theme: filled events {fillContrast.toFixed(1)}:1, agenda cards {cardContrast.toFixed(1)}:1
          {pass ? ' (meets WCAG AA).' : '. Below AA 4.5:1, choose another shade.'}
          <span className="sr-only"> Event fill {palette.fill}. Calendar name colour {palette.text}, {fgContrast.toFixed(1)}:1.</span>
        </span>
        {icsAvailable() ? (
          <button
            type="button"
            className="btn btn-sm cal-export"
            onClick={() => {
              const contract = state.contractCalendars.find((c) => c.id === cal.contractId);
              const r = contract ? calendarIcs(contract, Object.values(state.records), state.now) : null;
              if (r?.ok) {
                downloadText(r.value.fileName, r.value.text);
                dispatch({ type: 'toast', message: `Exported ${cal.name} as ${r.value.fileName}` });
              } else dispatch({ type: 'toast', message: r && !r.ok ? r.error.message : 'The calendar couldn’t be exported.', tone: 'error' });
            }}
          >
            <LuDownload aria-hidden="true" />
            Export calendar (.ics)
          </button>
        ) : null}
      </div>
    </section>
  );
}

function HouseholdCard() {
  const { state } = useStore();
  return (
    <section className="card" aria-labelledby="household-title" style={{ maxWidth: '44rem' }}>
      <div className="card-head">
        <h2 className="card-title" id="household-title">
          <LuUsers aria-hidden="true" />
          Household
        </h2>
        <span className="badge ok">2 of 2 members</span>
      </div>
      <div className="card-body" style={{ display: 'grid', gap: '0.75rem' }}>
        {(['jamie', 'sam'] as UserId[]).map((u) => (
          <div key={u} className="access-row">
            <span className="avatar" style={calVars(u === 'jamie' ? 'jamie-work' : 'sam-work')} aria-hidden="true">
              {state.household.members[u].initials}
            </span>
            <span className="who">
              {state.household.members[u].name}
              {u === state.currentUser ? ' (you)' : ''}
            </span>
            <span className="muted" style={{ fontSize: '0.9375rem' }}>
              Owns {state.household.members[u].name} Work · edits Family
            </span>
          </div>
        ))}
        <div className="notice" role="note">
          <LuShieldCheck aria-hidden="true" />
          <span>
            A household is exactly two people. Pairing uses a single-use, expiring invite, and access is enforced on the server, not just in this screen. Sign-in, invites and revoking access arrive in Phase 3; this prototype has no accounts.
          </span>
        </div>
      </div>
    </section>
  );
}
