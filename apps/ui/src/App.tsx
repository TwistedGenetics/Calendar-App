import { useEffect, useMemo } from 'react';
import { LuCircleAlert } from 'react-icons/lu';
import { useStore } from './state/store';
import { useApplyTheme } from './theme/useTheme';
import { AppIcon, useMediaQuery } from './components/ui';
import { Sidebar } from './components/Sidebar';
import { Toolbar } from './components/Toolbar';
import { MonthView } from './components/MonthView';
import { TimeGrid } from './components/TimeGrid';
import { AgendaView } from './components/AgendaView';
import { RightRail } from './components/RightRail';
import { EventDialogHost, newEventDraft } from './components/EventDialog';
import { MobileShell } from './components/MobileShell';
import { TogetherPage } from './pages/TogetherPage';
import { RotaPage } from './pages/RotaPage';
import { CalendarsPage } from './pages/CalendarsPage';
import { SettingsPage } from './pages/SettingsPage';
import { AvailabilityPage } from './pages/AvailabilityPage';
import { AccountFlow, accountFlowVisible } from './pages/AccountPage';

function useShortcuts(enabled: boolean) {
  const { state, dispatch } = useStore();
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || state.dialog) return;
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable="true"]')) return;
      const map: Record<string, () => void> = {
        t: () => dispatch({ type: 'today' }),
        j: () => dispatch({ type: 'step', dir: 1 }),
        k: () => dispatch({ type: 'step', dir: -1 }),
        m: () => dispatch({ type: 'setView', view: 'month' }),
        w: () => dispatch({ type: 'setView', view: 'week' }),
        d: () => dispatch({ type: 'setView', view: 'day' }),
        a: () => dispatch({ type: 'setView', view: 'agenda' }),
        n: () => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: newEventDraft(state, state.cursor) } }),
        '/': () => {
          const input = document.querySelector<HTMLInputElement>('[data-shortcut="search"]');
          if (input) input.focus();
          else document.querySelector<HTMLButtonElement>('[data-shortcut="search-open"]')?.click();
        },
      };
      const fn = map[e.key.toLowerCase()];
      if (fn) {
        e.preventDefault();
        fn();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [enabled, state, dispatch]);
}

function CalendarBody() {
  const { state } = useStore();
  switch (state.view) {
    case 'month':
      return <MonthView />;
    case 'week':
      return <TimeGrid mode="week" />;
    case 'day':
      return <TimeGrid mode="day" />;
    case 'agenda':
      return (
        <div className="page agenda-page">
          <AgendaView />
        </div>
      );
  }
}

type Frame = 'preview' | 'electron' | null;

/** macOS window chrome (Electron, or ?frame=mac to preview it in a browser). */
function TitleBar({ frame }: { frame: Exclude<Frame, null> }) {
  return (
    <div className="titlebar">
      <div className="traffic" aria-hidden="true">
        {frame === 'preview' ? (
          <>
            <span />
            <span />
            <span />
          </>
        ) : null}
      </div>
      <div className="titlebar-title">
        <AppIcon className="titlebar-icon" />
        SYNC LIFE
      </div>
      <div className="titlebar-right" />
    </div>
  );
}

function DesktopShell({ showRail, frame }: { showRail: boolean; frame: Frame }) {
  const { state } = useStore();
  const rail = showRail && state.route === 'calendar';
  return (
    <div className="app" data-layout="desktop" aria-busy={state.loading}>
      {/* Hidden until it has keyboard focus (WCAG 2.4.1); moves focus without touching the hash route. */}
      <a
        className="sr-only skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        Skip to main content
      </a>
      {frame ? <TitleBar frame={frame} /> : null}
      <div className={`shell ${rail ? 'with-rail' : ''} ${state.route === 'calendar' ? '' : 'no-head'}`}>
        <Sidebar />
        {/* The header spans the calendar and the right rail, as in the mockup. */}
        {state.route === 'calendar' ? <Toolbar /> : null}
        <main className="main" id="main" tabIndex={-1}>
          {state.route === 'calendar' ? <CalendarBody /> : null}
          {state.route === 'together' ? <TogetherPage /> : null}
          {state.route === 'rota' ? <RotaPage /> : null}
          {state.route === 'availability' ? <AvailabilityPage /> : null}
          {state.route === 'calendars' ? <CalendarsPage /> : null}
          {state.route === 'settings' ? <SettingsPage /> : null}
        </main>
        {rail ? <RightRail /> : null}
      </div>
    </div>
  );
}

function ToastHost() {
  const { state, dispatch, commands } = useStore();
  const toast = state.toast;
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => dispatch({ type: 'dismissToast' }), toast.undo ? 7000 : toast.tone === 'error' ? 9000 : 4000);
    return () => clearTimeout(t);
  }, [toast, dispatch]);
  if (!toast) return null;
  const error = toast.tone === 'error';
  return (
    <div className={`toast ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'} key={toast.id}>
      {error ? <LuCircleAlert aria-hidden="true" /> : null}
      <span>{toast.message}</span>
      {toast.undo ? (
        <button type="button" onClick={() => void commands.undo(toast.undo!)}>
          Undo
        </button>
      ) : null}
      {error ? (
        <button type="button" onClick={() => dispatch({ type: 'dismissToast' })}>
          Dismiss
        </button>
      ) : null}
    </div>
  );
}

export function App() {
  useApplyTheme();
  const { state } = useStore();
  const mobile = useMediaQuery('(max-width: 759px)');
  const wide = useMediaQuery('(min-width: 1180px)');
  const frame = useMemo<Frame>(() => {
    if (/Electron/i.test(navigator.userAgent)) return 'electron';
    return new URLSearchParams(location.search).get('frame') === 'mac' ? 'preview' : null;
  }, []);
  // Without a paired household (or when sign-in was opened on purpose) the account flow replaces the calendar.
  const account = state.account.status !== 'unknown' && accountFlowVisible(state) && (!mobile || state.welcomed);
  useShortcuts(!mobile && !account);
  return (
    <>
      {account ? (
        <AccountFlow titlebar={!mobile && frame ? <TitleBar frame={frame} /> : null} mobile={mobile} />
      ) : mobile ? (
        <MobileShell />
      ) : (
        <DesktopShell showRail={wide} frame={frame} />
      )}
      <EventDialogHost />
      <ToastHost />
    </>
  );
}
