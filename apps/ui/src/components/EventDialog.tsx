import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  LuBriefcase,
  LuCalendarClock,
  LuClock,
  LuLock,
  LuMapPin,
  LuNotebookText,
  LuPencil,
  LuShieldCheck,
  LuTrash2,
  LuUser,
  LuX,
} from 'react-icons/lu';
import { useStore, type EventDraft, type State } from '../state/store';
import {
  addDays,
  atTime,
  dateKey,
  diffMinutes,
  formatDuration,
  formatFullDateYear,
  formatTimeRange,
  minutesToHHMM,
  parseDateKey,
  parseHHMM,
  startOfDay,
} from '../domain/dates';
import type { CalEvent, CalendarId } from '../domain/types';
import { accessFor, canWriteEvents } from '../domain/permissions';
import { CALENDAR_ORDER, MEMBERS } from '../data/demo';
import { calVars, OwnerDot, Switch } from './ui';

/** Default draft: the user's own work calendar is never assumed; family is the safe shared default. */
export function newEventDraft(state: State, day: Date, startMinutes?: number): EventDraft {
  const start = startMinutes ?? (state.now.getHours() + 1) * 60;
  const clamped = Math.min(Math.max(start, 0), 22 * 60 + 30);
  return {
    calendarId: 'family',
    title: '',
    allDay: false,
    date: startOfDay(day),
    startMinutes: clamped,
    endMinutes: clamped + 60,
    location: '',
    notes: '',
  };
}

function draftFromEvent(e: CalEvent): EventDraft {
  return {
    id: e.id,
    calendarId: e.calendarId,
    title: e.title,
    allDay: !!e.allDay,
    date: startOfDay(e.start),
    startMinutes: e.start.getHours() * 60 + e.start.getMinutes(),
    endMinutes: e.end.getHours() * 60 + e.end.getMinutes(),
    location: e.location ?? '',
    notes: e.notes ?? '',
  };
}

export function EventDialogHost() {
  const { state, dispatch } = useStore();
  const ref = useRef<HTMLDialogElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const open = state.dialog !== null;

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      lastFocus.current = document.activeElement as HTMLElement | null;
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
      lastFocus.current?.focus?.();
    }
  }, [open]);

  const close = () => dispatch({ type: 'openDialog', dialog: null });
  const dialog = state.dialog;
  const event = dialog?.kind === 'event' ? state.events.find((e) => e.id === dialog.id) : undefined;

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby="sheet-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      {state.dialog?.kind === 'event' && event ? <EventDetails event={event} onClose={close} /> : null}
      {state.dialog?.kind === 'editor' ? <EventEditor key={state.dialog.draft.id ?? 'new'} draft={state.dialog.draft} onClose={close} /> : null}
    </dialog>
  );
}

function Detail({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="detail">
      {icon}
      <div>
        <div className="k">{label}</div>
        <div className="v">{children}</div>
      </div>
    </div>
  );
}

function EventDetails({ event: e, onClose }: { event: CalEvent; onClose: () => void }) {
  const { state, dispatch } = useStore();
  const cal = state.calendars[e.calendarId];
  const access = accessFor(cal, state.currentUser);
  const writable = access !== 'viewer';
  const owner = cal.ownerId ? MEMBERS[cal.ownerId] : null;
  const minutes = diffMinutes(e.start, e.end);
  const readOnlyReason = owner ? `${cal.name} belongs to ${owner.name}. Only ${owner.name} can change it.` : '';

  return (
    <>
      <div className="sheet-head" style={{ ...calVars(e.calendarId), borderTop: '5px solid var(--c)' }}>
        <OwnerDot cal={cal} size="lg" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 className="sheet-title" id="sheet-title">
            {e.title}
          </h2>
          <div className="muted" style={{ fontSize: '0.875rem' }}>
            {cal.name}
            {owner ? ` · ${owner.name}’s calendar` : ' · Shared family calendar'}
          </div>
        </div>
        <button type="button" className="icon-btn plain" aria-label="Close" onClick={onClose}>
          <LuX />
        </button>
      </div>
      <div className="sheet-body">
        <div className={`perm-banner ${writable ? 'rw' : 'ro'}`} role="note">
          {writable ? <LuShieldCheck aria-hidden="true" /> : <LuLock aria-hidden="true" />}
          {writable
            ? access === 'owner'
              ? 'Your calendar: you can edit or delete this event.'
              : `Shared calendar: you and ${MEMBERS[state.currentUser === 'sam' ? 'jamie' : 'sam'].name} can both edit this event.`
            : `View only. ${readOnlyReason}`}
        </div>
        <div className="detail-list">
          <Detail icon={<LuCalendarClock aria-hidden="true" />} label="When">
            {formatFullDateYear(e.start)}
            <br />
            <span className="tnum">
              {e.allDay
                ? minutes > 1440
                  ? `All day · ${Math.round(minutes / 1440)} days`
                  : 'All day'
                : `${formatTimeRange(e.start, e.end)} · ${formatDuration(minutes)}`}
            </span>
          </Detail>
          {e.type === 'shift' && !e.allDay ? (
            <Detail icon={<LuBriefcase aria-hidden="true" />} label="Work time (excluding breaks)">
              <span className="tnum">
                {formatDuration(minutes - (e.breakMinutes ?? 0))} · {e.breakMinutes ?? 0} min break
                {e.shiftCode ? ` · code ${e.shiftCode}` : ''}
              </span>
            </Detail>
          ) : null}
          {e.location ? (
            <Detail icon={<LuMapPin aria-hidden="true" />} label="Location">
              {e.location}
            </Detail>
          ) : null}
          {e.notes ? (
            <Detail icon={<LuNotebookText aria-hidden="true" />} label="Notes">
              {e.notes}
            </Detail>
          ) : null}
          <Detail icon={<LuUser aria-hidden="true" />} label="Added by">
            {MEMBERS[e.authorId].name}
            {e.importBatchId ? ' · from a rota import' : ''}
          </Detail>
        </div>
      </div>
      <div className="sheet-foot">
        <button
          type="button"
          className="btn btn-danger"
          disabled={!writable}
          title={writable ? undefined : readOnlyReason}
          onClick={() => dispatch({ type: 'deleteEvent', id: e.id })}
        >
          <LuTrash2 aria-hidden="true" />
          Delete
        </button>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!writable}
          title={writable ? undefined : readOnlyReason}
          onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: draftFromEvent(e) } })}
        >
          <LuPencil aria-hidden="true" />
          Edit
        </button>
      </div>
    </>
  );
}

function EventEditor({ draft, onClose }: { draft: EventDraft; onClose: () => void }) {
  const { state, dispatch } = useStore();
  const [title, setTitle] = useState(draft.title);
  const [calendarId, setCalendarId] = useState<CalendarId>(draft.calendarId);
  const [allDay, setAllDay] = useState(draft.allDay);
  const [date, setDate] = useState(dateKey(draft.date));
  const [start, setStart] = useState(minutesToHHMM(draft.startMinutes));
  const [end, setEnd] = useState(minutesToHHMM(draft.endMinutes % 1440));
  const [location, setLocation] = useState(draft.location);
  const [notes, setNotes] = useState(draft.notes);
  const [submitted, setSubmitted] = useState(false);

  const startMin = parseHHMM(start);
  const endMin = parseHHMM(end);
  const day = parseDateKey(date);
  const overnight = !allDay && startMin !== null && endMin !== null && endMin < startMin;
  const errors: Record<string, string> = {};
  if (!title.trim()) errors.title = 'Give the event a title.';
  if (!day) errors.date = 'Choose a valid date.';
  if (!allDay) {
    if (startMin === null) errors.start = 'Use 24-hour time, e.g. 09:30.';
    if (endMin === null) errors.end = 'Use 24-hour time, e.g. 17:00.';
    if (startMin !== null && endMin !== null && startMin === endMin) errors.end = 'End must follow start.';
  }
  if (!canWriteEvents(state.calendars[calendarId], state.currentUser)) errors.calendar = 'You can only add events to your own work calendar or Family.';
  const valid = Object.keys(errors).length === 0;
  const show = (k: string) => (submitted ? errors[k] : undefined);

  const save = (ev: FormEvent) => {
    ev.preventDefault();
    setSubmitted(true);
    if (!valid || !day) return;
    const startDate = allDay ? startOfDay(day) : atTime(day, startMin!);
    const endDate = allDay ? addDays(startOfDay(day), 1) : atTime(overnight ? addDays(day, 1) : day, endMin!);
    const existing = draft.id ? state.events.find((e) => e.id === draft.id) : undefined;
    const event: CalEvent = {
      ...(existing ?? { type: calendarId === 'family' ? 'social' : 'work', authorId: state.currentUser }),
      id: draft.id ?? `local-${Date.now().toString(36)}`,
      calendarId,
      title: title.trim(),
      allDay,
      start: startDate,
      end: endDate,
      location: location.trim() || undefined,
      notes: notes.trim() || undefined,
    } as CalEvent;
    dispatch({ type: 'saveEvent', event });
    dispatch({ type: 'toast', message: `${draft.id ? 'Updated' : 'Added'} “${event.title}” in ${state.calendars[calendarId].name}` });
  };

  return (
    <form onSubmit={save} noValidate style={{ display: 'contents' }}>
      <div className="sheet-head">
        <h2 className="sheet-title" id="sheet-title">
          {draft.id ? 'Edit event' : 'New event'}
        </h2>
        <button type="button" className="icon-btn plain" aria-label="Close" onClick={onClose}>
          <LuX />
        </button>
      </div>
      <div className="sheet-body">
        <label className="field">
          <span>Title</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Dinner with friends" autoFocus aria-invalid={!!show('title')} />
          {show('title') ? <span className="error-text">{show('title')}</span> : null}
        </label>
        <label className="field">
          <span>Calendar</span>
          <select className="input select" value={calendarId} onChange={(e) => setCalendarId(e.target.value as CalendarId)}>
            {CALENDAR_ORDER.map((id) => {
              const cal = state.calendars[id];
              const writable = canWriteEvents(cal, state.currentUser);
              return (
                <option key={id} value={id} disabled={!writable}>
                  {cal.name}
                  {writable ? '' : ' (view only)'}
                </option>
              );
            })}
          </select>
          {show('calendar') ? <span className="error-text">{show('calendar')}</span> : null}
        </label>
        <div className="inline-check">
          <Switch checked={allDay} onChange={setAllDay} label="All day" id="allday-switch" />
          <label htmlFor="allday-switch">All day</label>
        </div>
        <div className="form-grid">
          <label className="field span-2">
            <span>Date</span>
            <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={!!show('date')} />
            {show('date') ? <span className="error-text">{show('date')}</span> : null}
          </label>
          {!allDay ? (
            <>
              <label className="field">
                <span>Starts (24-hour)</span>
                <input className="input tnum" inputMode="numeric" value={start} onChange={(e) => setStart(e.target.value)} placeholder="09:00" aria-invalid={!!show('start')} />
                {show('start') ? <span className="error-text">{show('start')}</span> : null}
              </label>
              <label className="field">
                <span>Ends (24-hour)</span>
                <input className="input tnum" inputMode="numeric" value={end} onChange={(e) => setEnd(e.target.value)} placeholder="17:00" aria-invalid={!!show('end')} />
                {show('end') ? <span className="error-text">{show('end')}</span> : null}
              </label>
            </>
          ) : null}
        </div>
        {overnight ? (
          <p className="hint" role="status">
            <LuClock aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Ends the next day (overnight).
          </p>
        ) : null}
        <label className="field">
          <span>Location</span>
          <input className="input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Optional" />
        </label>
        <label className="field">
          <span>Notes</span>
          <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
        </label>
        <p className="hint">Prototype: saved in this browser session only, no account or server.</p>
      </div>
      <div className="sheet-foot">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary">
          {draft.id ? 'Save changes' : 'Add event'}
        </button>
      </div>
    </form>
  );
}
