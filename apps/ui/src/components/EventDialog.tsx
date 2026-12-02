import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CalendarEvent, ConflictRecord } from '@synclife/contracts';
import {
  LuBriefcase,
  LuCalendarClock,
  LuCircleAlert,
  LuClock,
  LuGitCompareArrows,
  LuLock,
  LuMapPin,
  LuNotebookText,
  LuPencil,
  LuShieldCheck,
  LuTrash2,
  LuUser,
  LuX,
} from 'react-icons/lu';
import { useStore, type EditorDraft, type State } from '../state/store';
import {
  dateKey,
  diffMinutes,
  formatDuration,
  formatFullDateYear,
  formatTimeRange,
  formatUkDate,
  minutesToHHMM,
  parseDateKey,
  parseHHMM,
  parseUkDate,
  startOfDay,
} from '../domain/dates';
import type { CalEvent, CalendarId } from '../domain/types';
import { randomUuid } from '../domain/ids';
import { applyPatch, type WorkKind } from '../model/mapping';
import type { SaveOutcome } from '../state/controller';
import { accessFor, canWriteEvents } from '../domain/permissions';
import { CALENDAR_ORDER } from '../data/demo';
import { eventLabel } from '../model/labels';
import { calVars, OwnerDot, Segmented, Switch } from './ui';
import { RejectedPanel } from './RejectedChanges';

/** Default draft: the user's own work calendar is never assumed; family is the safe shared default. */
export function newEventDraft(state: State, day: Date, startMinutes?: number): EditorDraft {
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

function draftFromEvent(e: CalEvent, base: CalendarEvent | undefined): EditorDraft {
  return {
    id: e.eventId,
    base,
    calendarId: e.calendarId,
    title: e.title,
    allDay: !!e.allDay,
    date: startOfDay(e.start),
    startMinutes: e.start.getHours() * 60 + e.start.getMinutes(),
    endMinutes: e.end.getHours() * 60 + e.end.getMinutes(),
    location: e.location ?? '',
    notes: e.notes ?? '',
    ...(base && (base.kind === 'work' || base.kind === 'leave') ? { kind: base.kind } : {}),
    ...(base?.leaveCoversWork ? { leaveCoversWork: true } : {}),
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
      {state.dialog?.kind === 'conflict' ? (
        <ConflictPanel key={state.dialog.conflict.operationId} conflict={state.dialog.conflict} base={state.dialog.base} onClose={close} />
      ) : null}
      {state.dialog?.kind === 'rejected' ? <RejectedPanel onClose={close} /> : null}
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
  const { state, dispatch, commands } = useStore();
  const cal = state.calendars[e.calendarId];
  const access = accessFor(cal, state.currentUser);
  const owner = cal.ownerId ? state.household.members[cal.ownerId] : null;
  const minutes = diffMinutes(e.start, e.end);
  // Editing a whole repeating series is not offered yet; single occurrences open read-only.
  const writable = access !== 'viewer' && !e.recurring;
  const readOnlyReason = e.recurring
    ? 'This is one occurrence of a repeating event. Repeating events can’t be changed in this version yet.'
    : owner
      ? `${cal.name} belongs to ${owner.name}. Only ${owner.name} can change it.`
      : '';
  const [deleting, setDeleting] = useState(false);

  return (
    <>
      <div className="sheet-band" style={calVars(e.calendarId)} aria-hidden="true" />
      <div className="sheet-head" style={calVars(e.calendarId)}>
        <OwnerDot cal={cal} size="lg" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 className="sheet-title" id="sheet-title">
            {eventLabel(e, cal, state.household.members).list}
          </h2>
          <div className="muted" style={{ fontSize: '1rem' }}>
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
              : `Shared calendar: you and ${state.household.members[state.currentUser === 'sam' ? 'jamie' : 'sam'].name} can both edit this event.`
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
            {e.authorId ? state.household.members[e.authorId].name : 'A former member'}
            {e.importBatchId ? ' · from a rota import' : ''}
          </Detail>
        </div>
      </div>
      <div className="sheet-foot">
        <button
          type="button"
          className="btn btn-danger"
          disabled={!writable || deleting}
          aria-busy={deleting}
          title={writable ? undefined : readOnlyReason}
          onClick={async () => {
            setDeleting(true);
            await commands.deleteEvent(e.id);
            setDeleting(false);
          }}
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
          onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'editor', draft: draftFromEvent(e, state.records[e.eventId]) } })}
        >
          <LuPencil aria-hidden="true" />
          Edit
        </button>
      </div>
    </>
  );
}

function EventEditor({ draft, onClose }: { draft: EditorDraft; onClose: () => void }) {
  const { state, commands } = useStore();
  // Client-generated id for a new event: stable across retries of this form.
  const [draftId] = useState(() => randomUuid());
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<Extract<SaveOutcome, { ok: false }> | null>(null);
  const [title, setTitle] = useState(draft.title);
  const [calendarId, setCalendarId] = useState<CalendarId>(draft.calendarId);
  const [allDay, setAllDay] = useState(draft.allDay);
  const [date, setDate] = useState(formatUkDate(draft.date));
  const [start, setStart] = useState(minutesToHHMM(draft.startMinutes));
  const [end, setEnd] = useState(minutesToHHMM(draft.endMinutes % 1440));
  const [location, setLocation] = useState(draft.location);
  const [notes, setNotes] = useState(draft.notes);
  const [kind, setKind] = useState<WorkKind>(draft.kind ?? 'work');
  const [covers, setCovers] = useState(!!draft.leaveCoversWork);
  const [submitted, setSubmitted] = useState(false);
  // Work or leave on a work calendar (ISS-049); an imported shift or a rest day keeps its own kind.
  const kindEditable = calendarId !== 'family' && (!draft.id || draft.kind !== undefined);

  const startMin = parseHHMM(start);
  const endMin = parseHHMM(end);
  const day = parseUkDate(date);
  const overnight = !allDay && startMin !== null && endMin !== null && endMin < startMin;
  const errors: Record<string, string> = {};
  if (!title.trim()) errors.title = 'Give the event a title.';
  if (!day) errors.date = 'Enter a real date as DD/MM/YYYY, e.g. 05/12/2026.';
  if (!allDay) {
    if (startMin === null) errors.start = 'Use 24-hour time, e.g. 09:30.';
    if (endMin === null) errors.end = 'Use 24-hour time, e.g. 17:00.';
    if (startMin !== null && endMin !== null && startMin === endMin) errors.end = 'End must follow start.';
  }
  if (!canWriteEvents(state.calendars[calendarId], state.currentUser)) errors.calendar = 'You can only add events to your own work calendar or Family.';
  const valid = Object.keys(errors).length === 0;
  const show = (k: string) => (submitted ? (errors[k] ?? failure?.fieldErrors[k]) : undefined);

  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    setSubmitted(true);
    if (!valid || !day || saving) return;
    setSaving(true);
    setFailure(null);
    const outcome = await commands.saveEvent(
      {
        eventId: draft.id,
        base: draft.base,
        calendarId,
        title,
        allDay,
        date: dateKey(day),
        start: minutesToHHMM(startMin ?? 0),
        end: minutesToHHMM(endMin ?? 0),
        location,
        notes,
        ...(kindEditable ? { kind, leaveCoversWork: covers } : {}),
      },
      draftId,
    );
    setSaving(false);
    // A conflict opens the resolution dialog instead; everything else is shown here.
    if (!outcome.ok && !outcome.conflict) setFailure(outcome);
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
        {failure ? (
          <div className="perm-banner ro" role="alert">
            <LuCircleAlert aria-hidden="true" />
            {failure.message}
          </div>
        ) : null}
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
        {kindEditable ? (
          <div className="field">
            <span>Type</span>
            <Segmented<WorkKind>
              label="Type"
              value={kind}
              onChange={setKind}
              options={[
                { value: 'work', label: 'Work' },
                { value: 'leave', label: 'Leave' },
              ]}
            />
          </div>
        ) : null}
        <div className="inline-check">
          <Switch checked={allDay} onChange={setAllDay} label="All day" id="allday-switch" />
          <label htmlFor="allday-switch">All day</label>
        </div>
        {kindEditable && kind === 'leave' && allDay ? (
          <div className="field">
            <div className="inline-check">
              <Switch checked={covers} onChange={setCovers} label="This leave replaces my shifts on these days" id="covers-switch" describedBy="covers-hint" />
              <label htmlFor="covers-switch">This leave replaces my shifts on these days</label>
            </div>
            <p className="hint" id="covers-hint">
              Switch this on only if you won’t work any shift on these days. Together Time then counts them as free; otherwise your shifts there stay busy.
            </p>
          </div>
        ) : null}
        <div className="form-grid">
          <label className="field span-2">
            <span>Date (DD/MM/YYYY)</span>
            <input
              className="input tnum"
              inputMode="numeric"
              autoComplete="off"
              placeholder="DD/MM/YYYY"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-invalid={!!show('date')}
              aria-describedby="editor-date-check"
            />
            {show('date') ? (
              <span className="error-text" id="editor-date-check">
                {show('date')}
              </span>
            ) : (
              // Read back in words so day/month order can never be misread.
              <span className="hint" id="editor-date-check" aria-live="polite">
                {day ? formatFullDateYear(day) : 'Day, month, year: for example 05/12/2026.'}
              </span>
            )}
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
        <p className="hint">
          {state.connection.mode === 'server'
            ? 'Saved to your household’s shared calendar. Changes made offline sync when you reconnect.'
            : 'Demo: saved to the synthetic household on this device. Nothing leaves this device.'}
        </p>
      </div>
      <div className="sheet-foot">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving}>
          {draft.id ? 'Save changes' : 'Add event'}
        </button>
      </div>
    </form>
  );
}

function describeWhen(e: CalendarEvent): string {
  if (e.timing === 'all-day') {
    const start = parseDateKey(e.startDate)!;
    const days = Math.round((parseDateKey(e.endDate)!.getTime() - start.getTime()) / 86_400_000);
    return `${formatFullDateYear(start)}, all day${days > 1 ? ` · ${days} days` : ''}`;
  }
  const start = new Date(e.start);
  return `${formatFullDateYear(start)}, ${formatTimeRange(start, new Date(e.end))}`;
}

/** What "Keep mine" would save: this device's change applied to the latest version. */
function yourVersion(c: ConflictRecord): CalendarEvent | null {
  if (c.local.kind === 'delete') return null;
  // v0.3 (sync-004): "keep mine" for a restore brings the deleted entry back as it was.
  if (c.local.kind === 'restore') return { ...c.remote, deletedAt: undefined } as CalendarEvent;
  const patch = c.local.kind === 'update' ? c.local.patch : (({ id: _i, calendarId: _c, ...rest }) => rest)(c.local.draft);
  const merged = applyPatch(c.remote, patch);
  return merged.ok ? ({ ...c.remote, ...merged.value } as CalendarEvent) : null;
}

/**
 * Explicit conflict resolution (SPECIFICATION: no silent last-write-wins). Shows
 * both revisions side by side; nothing is overwritten until the user chooses.
 * "Decide later" leaves the conflict open (the sync status keeps showing it).
 */
function ConflictPanel({ conflict, base, onClose }: { conflict: ConflictRecord; base?: CalendarEvent; onClose: () => void }) {
  const { state, commands } = useStore();
  const [busy, setBusy] = useState<'local' | 'remote' | null>(null);
  const remote = conflict.remote;
  const mine = yourVersion(conflict);
  const slot = state.household.userSlots[remote.updatedBy];
  const byPartner = slot && remote.updatedBy !== state.household.actingUserId;
  const who = byPartner ? state.household.members[slot].name : 'Another device';
  const theirsLabel = byPartner ? `${who}’s version` : 'Saved version';
  const field = {
    Title: (e: CalendarEvent) => (e.deletedAt ? 'Deleted' : e.title),
    When: describeWhen,
    Location: (e: CalendarEvent) => e.location ?? '–',
    Notes: (e: CalendarEvent) => e.notes ?? '–',
  };
  const rows = (Object.keys(field) as (keyof typeof field)[]).map((label) => {
    const theirs = field[label](remote);
    const yours = mine ? field[label](mine) : label === 'Title' ? 'Delete this event' : '–';
    // With the version this device started from, say which side changed each field.
    const theyChanged = base ? field[label](base) !== theirs : false;
    return { label, theirs, yours, theyChanged, youChanged: yours !== theirs };
  });
  const choose = async (choice: 'local' | 'remote') => {
    setBusy(choice);
    await commands.resolveConflict(conflict, choice);
    setBusy(null);
  };
  return (
    <>
      <div className="sheet-head">
        <LuGitCompareArrows aria-hidden="true" className="sheet-head-icon" />
        <h2 className="sheet-title" id="sheet-title" style={{ flex: 1 }}>
          Choose which version to keep
        </h2>
        <button type="button" className="icon-btn plain" aria-label="Decide later" onClick={onClose}>
          <LuX />
        </button>
      </div>
      <div className="sheet-body">
        <div className="perm-banner ro" role="note">
          <LuCircleAlert aria-hidden="true" />
          {conflict.local.kind === 'restore'
            ? `You restored “${remote.title}” on this device, but ${byPartner ? who : 'another device'} ${remote.deletedAt ? 'deleted it again' : 'changed it'} in the meantime (now revision ${remote.revision}). Nothing is overwritten until you choose.`
            : `${who} changed “${remote.title}” while you were editing it (now revision ${remote.revision}). Nothing is overwritten until you choose.`}
        </div>
        <table className="conflict-table">
          <caption className="sr-only">Differences between the two versions</caption>
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Field</span>
              </th>
              <th scope="col">{theirsLabel}</th>
              <th scope="col">Your version</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={r.youChanged ? 'differs' : r.theyChanged ? 'changed' : ''}>
                <th scope="row">
                  {r.label}
                  {r.theyChanged ? <span className="conflict-who">{byPartner ? `${who} changed` : 'Changed'}</span> : null}
                  {r.youChanged ? <span className="conflict-who">You changed</span> : null}
                </th>
                <td>{r.theirs}</td>
                <td>{r.yours}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">
          {conflict.local.kind === 'restore'
            ? `Keep mine brings it back as ${byPartner ? `${who}’s` : 'the saved'} version shows it. Keep ${byPartner ? `${who}’s` : 'saved'} leaves it ${remote.deletedAt ? 'deleted' : 'as it is now'}.`
            : `Keep mine applies your change on top of ${byPartner ? `${who}’s` : 'the saved'} version. Keep theirs discards your change.`}
        </p>
      </div>
      <div className="sheet-foot">
        <button type="button" className="btn" onClick={onClose} disabled={busy !== null}>
          Decide later
        </button>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn" onClick={() => void choose('remote')} disabled={busy !== null} aria-busy={busy === 'remote'}>
          Keep {byPartner ? `${who}’s` : 'saved'}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void choose('local')} disabled={busy !== null || (!mine && conflict.local.kind !== 'delete')} aria-busy={busy === 'local'}>
          Keep mine
        </button>
      </div>
    </>
  );
}
