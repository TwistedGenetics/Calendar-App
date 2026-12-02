import { useEffect, useState, type ReactNode } from 'react';
import {
  LuBell,
  LuCalendarCog,
  LuFlaskConical,
  LuHeartHandshake,
  LuKeyboard,
  LuMonitor,
  LuMoon,
  LuPalette,
  LuShieldCheck,
  LuSun,
  LuUserRound,
} from 'react-icons/lu';
import { useStore } from '../state/store';
import type { TextSize, ThemePref, UserId, ViewMode } from '../domain/types';
import { minutesToHHMM, parseHHMM } from '../domain/dates';
import { Segmented, Switch } from '../components/ui';
import { VIEW_OPTIONS } from '../components/Toolbar';
import { THEME_LABEL } from '../theme/preference';

function Row({ label, desc, children, htmlFor }: { label: string; desc?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="set-row">
      <div className="set-text">
        {htmlFor ? (
          <label className="set-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <div className="set-label">{label}</div>
        )}
        {desc ? <div className="set-desc">{desc}</div> : null}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

function Group({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section className="card set-group" aria-label={title}>
      <h2>
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

function TimeField({ id, value, onCommit }: { id: string; value: number; onCommit: (m: number) => void }) {
  const [text, setText] = useState(minutesToHHMM(value));
  useEffect(() => setText(minutesToHHMM(value)), [value]);
  const parsed = parseHHMM(text);
  return (
    <input
      id={id}
      className="input tnum"
      inputMode="numeric"
      value={text}
      aria-invalid={parsed === null}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => (parsed === null ? setText(minutesToHHMM(value)) : onCommit(parsed))}
    />
  );
}

export function SettingsPage({ mobile }: { mobile?: boolean }) {
  const { state, dispatch, commands } = useStore();
  const t = state.together;
  const p = state.privacy;
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-sub">Preferences on this device. Nothing here is synced in the prototype.</p>
        </div>
      </div>
      <div className="page-pad">
        <div className="settings">
          <Group title="Appearance" icon={<LuPalette aria-hidden="true" />}>
            <Row label="Theme" desc="Follow your system, or choose Day or Night.">
              <Segmented<ThemePref>
                label="Theme"
                className="theme-choice"
                value={state.theme}
                onChange={(theme) => dispatch({ type: 'setTheme', theme })}
                options={[
                  { value: 'system', label: THEME_LABEL.system, icon: <LuMonitor aria-hidden="true" /> },
                  { value: 'day', label: THEME_LABEL.day, icon: <LuSun aria-hidden="true" /> },
                  { value: 'night', label: THEME_LABEL.night, icon: <LuMoon aria-hidden="true" /> },
                ]}
              />
            </Row>
            <Row label="Text size" desc="Makes all text and controls larger.">
              <Segmented<TextSize>
                label="Text size"
                value={state.textSize}
                onChange={(size) => dispatch({ type: 'setTextSize', size })}
                options={[
                  { value: 'standard', label: <span style={{ fontSize: '0.85em' }}>A</span>, ariaLabel: 'Standard' },
                  { value: 'large', label: <span style={{ fontSize: '1.1em' }}>A</span>, ariaLabel: 'Large' },
                  { value: 'xlarge', label: <span style={{ fontSize: '1.4em' }}>A</span>, ariaLabel: 'Extra large' },
                ]}
              />
            </Row>
            <Row label="Calendar colours" desc="Change each calendar’s colour on the Calendars screen. Names and owner initials always appear alongside colour.">
              <button type="button" className="btn btn-sm" onClick={() => dispatch({ type: 'navigate', route: 'calendars' })}>
                Open
              </button>
            </Row>
          </Group>

          <Group title="Calendar" icon={<LuCalendarCog aria-hidden="true" />}>
            <Row label="Default view" htmlFor="set-default-view">
              <select
                id="set-default-view"
                className="input select wide"
                value={state.defaultView}
                onChange={(e) => dispatch({ type: 'setDefaultView', view: e.target.value as ViewMode })}
              >
                {VIEW_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Week starts on" desc="UK convention.">
              <span className="badge">Monday</span>
            </Row>
            <Row label="Time format">
              <span className="badge">24-hour</span>
            </Row>
            <Row label="Time zone" desc="Daylight-saving changes are handled in Phase 2.">
              <span className="badge">Europe/London</span>
            </Row>
          </Group>

          <Group title="Together Time" icon={<LuHeartHandshake aria-hidden="true" />}>
            <Row label="Awake from" htmlFor="set-wake-start" desc="Free time is only suggested inside your waking hours.">
              <TimeField id="set-wake-start" value={t.wakeStart} onCommit={(m) => m < t.wakeEnd && dispatch({ type: 'setTogether', patch: { wakeStart: m } })} />
            </Row>
            <Row label="Awake until" htmlFor="set-wake-end">
              <TimeField id="set-wake-end" value={t.wakeEnd} onCommit={(m) => m > t.wakeStart && dispatch({ type: 'setTogether', patch: { wakeEnd: m } })} />
            </Row>
            <Row label="Travel buffer" htmlFor="set-commute" desc="Added before and after on-site work.">
              <select id="set-commute" className="input select" value={t.commuteMinutes} onChange={(e) => dispatch({ type: 'setTogether', patch: { commuteMinutes: Number(e.target.value) } })}>
                {[0, 15, 30, 45, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} min
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Rest after night shifts" htmlFor="set-rest">
              <select id="set-rest" className="input select" value={t.restAfterNightMinutes} onChange={(e) => dispatch({ type: 'setTogether', patch: { restAfterNightMinutes: Number(e.target.value) } })}>
                {[0, 240, 360, 480].map((m) => (
                  <option key={m} value={m}>
                    {m / 60} h
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Shortest window" htmlFor="set-min">
              <select id="set-min" className="input select" value={t.minWindowMinutes} onChange={(e) => dispatch({ type: 'setTogether', patch: { minWindowMinutes: Number(e.target.value) } })}>
                {[30, 60, 90, 120].map((m) => (
                  <option key={m} value={m}>
                    {m} min
                  </option>
                ))}
              </select>
            </Row>
          </Group>

          <Group title="Rota import and privacy" icon={<LuShieldCheck aria-hidden="true" />}>
            <Row label="Process rotas on this device" desc="Cloud recognition stays off. It would need your informed opt-in and an approved provider in a later phase.">
              <Switch checked onChange={() => undefined} label="Process rotas on this device" disabled />
            </Row>
            <Row label="Delete original images after review" desc="Recommended. Turn off only if you want to keep them securely on this device.">
              <Switch checked={p.deleteRotaImages} onChange={(v) => dispatch({ type: 'setPrivacy', patch: { deleteRotaImages: v } })} label="Delete original images after review" />
            </Row>
            <Row label="Hide details in notification previews" desc="Lock-screen notifications show “Calendar updated” instead of event details.">
              <Switch checked={p.hidePushDetails} onChange={(v) => dispatch({ type: 'setPrivacy', patch: { hidePushDetails: v } })} label="Hide details in notification previews" />
            </Row>
          </Group>

          <Group title="Notifications" icon={<LuBell aria-hidden="true" />}>
            <Row label="Shift change alerts" desc="Opt in to hear when your partner’s shifts change.">
              <Switch checked={p.shiftChangeAlerts} onChange={(v) => dispatch({ type: 'setPrivacy', patch: { shiftChangeAlerts: v } })} label="Shift change alerts" />
            </Row>
            <Row label="Clash warnings" desc="Warn when a new family event overlaps either work calendar.">
              <Switch checked={p.clashWarnings} onChange={(v) => dispatch({ type: 'setPrivacy', patch: { clashWarnings: v } })} label="Clash warnings" />
            </Row>
          </Group>

          <AccountGroup />

          {!mobile ? (
            <Group title="Keyboard shortcuts" icon={<LuKeyboard aria-hidden="true" />}>
              <Row label="Today · Next · Previous">
                <span className="badge">T</span>
                <span className="badge">J</span>
                <span className="badge">K</span>
              </Row>
              <Row label="Month · Week · Day · Agenda">
                <span className="badge">M</span>
                <span className="badge">W</span>
                <span className="badge">D</span>
                <span className="badge">A</span>
              </Row>
              <Row label="New event · Search">
                <span className="badge">N</span>
                <span className="badge">/</span>
              </Row>
              <Row label="Move between days in Month view" desc="Enter opens the selected day.">
                <span className="badge">Arrow keys</span>
              </Row>
              <Row label="Move between time slots and events in Week and Day views" desc="Tab into the grid, then use the arrow keys. Enter on a time slot adds an event there.">
                <span className="badge">Arrow keys</span>
              </Row>
            </Group>
          ) : null}

          {state.connection.mode === 'demo' ? (
          <Group title="Prototype" icon={<LuFlaskConical aria-hidden="true" />}>
            {state.account.demoHousehold ? (
            <Row label="Viewing as" desc="Switch to see how permissions look for each partner.">
              <Segmented<UserId>
                label="Viewing as"
                value={state.currentUser}
                onChange={(user) => void commands.viewAs(user)}
                options={[
                  { value: 'jamie', label: 'Jamie' },
                  { value: 'sam', label: 'Sam' },
                ]}
              />
            </Row>
            ) : null}
            <Row label="Simulate offline" desc="Changes you make queue on this device and sync, in order, when you switch this off. Rota imports need a connection.">
              <Switch
                checked={state.sync.status === 'offline'}
                onChange={(offline) => void commands.setOnline(!offline)}
                label="Simulate offline"
              />
            </Row>
            {state.account.demoHousehold ? (
            <Row
              label="Simulate a conflict"
              desc={`${state.household.members[state.currentUser === 'jamie' ? 'sam' : 'jamie'].name} changes an upcoming family event on another device just before you save an edit to it. You choose which version to keep.`}
            >
              <button type="button" className="btn btn-sm" onClick={() => void commands.simulateConflict()} disabled={state.sync.status === 'offline'}>
                Simulate conflict
              </button>
            </Row>
            ) : null}
            <Row label="Reset demo" desc="Restores the synthetic household, signs in as Jamie and restores default preferences. Demo accounts you created are removed.">
              <button type="button" className="btn btn-sm" onClick={() => void commands.resetDemo()}>
                Reset
              </button>
            </Row>
            <Row label="About" desc="Demo mode runs the real SYNC LIFE sync engine on this device (shared contract v0.2) with a synthetic household. Nothing leaves this device; no server, cloud OCR or paid service.">
              <span className="badge">v0.2.0</span>
            </Row>
          </Group>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Account, household and connection (contract AuthAdapter / PairingAdapter through the controller). */
function AccountGroup() {
  const { state, dispatch, commands } = useStore();
  const info = state.account.info;
  const [busy, setBusy] = useState(false);
  const pending = state.sync.pendingOperations;
  return (
    <Group title="Account and household" icon={<LuUserRound aria-hidden="true" />}>
      <Row label="Signed in as" desc={info ? (info.partnerName ? `Household with ${info.partnerName}.` : 'Waiting for your partner to join.') : 'Not signed in.'}>
        <span className="set-account-name">{info?.displayName ?? '–'}</span>
      </Row>
      <Row label="Connection" desc={state.connection.mode === 'demo' ? 'Runs on this device with synthetic data.' : 'Your household server. Sign-in details are kept in this device’s secure storage.'}>
        <span className="badge">{state.connection.label}</span>
        <button type="button" className="btn btn-sm" onClick={() => dispatch({ type: 'showAuth', screen: 'choose' })}>
          Change
        </button>
      </Row>
      <Row
        label="Sign out"
        desc={
          pending
            ? `${pending} change${pending === 1 ? ' hasn’t' : 's haven’t'} synced yet and will be removed from this device if you sign out now.`
            : 'Removes your calendars and any waiting changes from this device.'
        }
      >
        <button
          type="button"
          className="btn btn-sm"
          aria-busy={busy}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await commands.signOut();
            setBusy(false);
          }}
        >
          Sign out
        </button>
      </Row>
    </Group>
  );
}
