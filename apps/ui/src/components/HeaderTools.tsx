// Header search and notifications (desktop header, mockup: search icon, bell with
// a red dot). Search results are shown in the Agenda view. Notifications are
// SYNTHETIC samples: real shift-change notifications are a platform feature with
// opt-in (SPECIFICATION, Smart features) for a later phase.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { LuBell, LuCalendarPlus, LuHeart, LuRefreshCw, LuSearch, LuX } from 'react-icons/lu';
import { useStore } from '../state/store';
import type { ViewMode } from '../domain/types';

/** Closes a popover on Escape or a click outside it. */
function useDismiss(open: boolean, close: () => void, ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    addEventListener('keydown', onKey);
    addEventListener('pointerdown', onDown);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('pointerdown', onDown);
    };
  }, [open, close, ref]);
}

export function SearchControl() {
  const { state, dispatch } = useStore();
  const [open, setOpen] = useState(state.search.length > 0);
  const inputRef = useRef<HTMLInputElement>(null);
  const before = useRef<ViewMode | null>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const close = () => {
    dispatch({ type: 'setSearch', value: '' });
    if (before.current && state.view === 'agenda') dispatch({ type: 'setView', view: before.current });
    before.current = null;
    setOpen(false);
  };

  if (!open) {
    return (
      <button type="button" className="tb-icon" aria-label="Search events" title="Search (/)" data-shortcut="search-open" onClick={() => setOpen(true)}>
        <LuSearch aria-hidden="true" />
      </button>
    );
  }
  return (
    <div className="tb-search" role="search">
      <LuSearch aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        placeholder="Search events"
        aria-label="Search events"
        data-shortcut="search"
        value={state.search}
        onChange={(e) => {
          dispatch({ type: 'setSearch', value: e.target.value });
          // Results read best as a list, so searching opens the Agenda view.
          if (e.target.value.trim() && (state.route !== 'calendar' || state.view !== 'agenda')) {
            if (state.route === 'calendar' && before.current === null) before.current = state.view;
            dispatch({ type: 'setView', view: 'agenda' });
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
      />
      <button type="button" className="tb-search-close" aria-label="Close search" onClick={close}>
        <LuX aria-hidden="true" />
      </button>
    </div>
  );
}

const SAMPLE_NOTIFICATIONS = [
  { icon: <LuRefreshCw aria-hidden="true" />, title: 'Sam’s rota updated', body: 'Late Shift on Thu 3 Dec, 14:00 – 22:00', when: '2 h ago' },
  { icon: <LuCalendarPlus aria-hidden="true" />, title: 'Family event added', body: 'Cinema on Sun 6 Dec at 19:00', when: 'Yesterday' },
  { icon: <LuHeart aria-hidden="true" />, title: 'Together Time found', body: 'You’re both free this evening after 16:30', when: 'Today' },
];

export function NotificationsButton() {
  const { state, dispatch } = useStore();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  useDismiss(open, close, ref);
  const unread = !state.notificationsSeen;
  return (
    <div className="tb-pop-anchor" ref={ref}>
      <button
        type="button"
        className="tb-icon"
        aria-label={unread ? `Notifications, ${SAMPLE_NOTIFICATIONS.length} new` : 'Notifications'}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((v) => !v);
          dispatch({ type: 'seenNotifications' });
        }}
      >
        <LuBell aria-hidden="true" />
        {unread ? <span className="tb-dot" aria-hidden="true" /> : null}
      </button>
      {open ? (
        <div className="popover notif-pop" role="dialog" aria-label="Notifications">
          <div className="popover-head">
            <h2>Notifications</h2>
            <span className="badge">Samples</span>
          </div>
          <ul className="notif-list">
            {SAMPLE_NOTIFICATIONS.map((n) => (
              <li key={n.title} className="notif-item">
                <span className="notif-icon">{n.icon}</span>
                <span className="notif-text">
                  <strong>{n.title}</strong>
                  <span>{n.body}</span>
                  <small>{n.when}</small>
                </span>
              </li>
            ))}
          </ul>
          <p className="popover-foot">Prototype: sample notifications. Shift-change alerts are opt-in in Settings.</p>
        </div>
      ) : null}
    </div>
  );
}
