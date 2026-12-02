// Undoing a rota import honestly (ISS-031 / SL-DATA-001, UI side).
//  * undoDifferences: is every event the import touched really back as it was? Only then
//    may the UI say "Your calendar is back as it was".
//  * undoConflicts / undoConflictText: when undo is refused because an imported entry
//    changed since, say which entry, what happened to it and who did it. Nothing is
//    overwritten: there is no "undo anyway".
//  * undoWaitingText: undo asked for while offline waits and shows as pending.
// Messages name entries by their title and day only (never notes or other content).
import type { CalendarEvent, ContractError, EventDraft, ImportReceipt } from '@synclife/contracts';
import { deletedEventDays, undoAvailableUntil } from '@synclife/rota-import';
import { formatFullDate, formatFullDateYear, formatShortDate, formatTime, parseDateKey } from '../domain/dates';
import type { HouseholdIndex } from './household';

/** Fields that make up what the user sees of an event (identity, revision and timestamps excluded). */
const CONTENT = ['calendarId', 'title', 'kind', 'timing', 'start', 'end', 'startDate', 'endDate', 'zone', 'location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence'] as const;
const FIELD_NAMES: Record<(typeof CONTENT)[number], string> = {
  calendarId: 'calendar',
  title: 'title',
  kind: 'type',
  timing: 'times',
  start: 'times',
  end: 'times',
  startDate: 'dates',
  endDate: 'dates',
  zone: 'time zone',
  location: 'location',
  notes: 'notes',
  breakMinutes: 'break',
  shiftCode: 'shift code',
  recurrence: 'repeat',
};

export interface UndoDifference {
  eventId: string;
  /** For naming the entry: what it was before the import (or what is there now, for entries the import created). */
  event: CalendarEvent;
  kind: 'still-there' | 'missing' | 'changed';
  /** Plain names of the fields that differ ("notes", "location", "times" ...). */
  fields: string[];
}

const value = (e: CalendarEvent, f: (typeof CONTENT)[number]) => JSON.stringify((e as unknown as Record<string, unknown>)[f] ?? null);

/** Every way the calendar differs from before the import, for the entries the import touched. */
export function undoDifferences(before: Record<string, CalendarEvent | null>, records: Record<string, CalendarEvent>): UndoDifference[] {
  const out: UndoDifference[] = [];
  for (const [id, was] of Object.entries(before)) {
    const now = records[id];
    if (was === null) {
      if (now && !now.deletedAt) out.push({ eventId: id, event: now, kind: 'still-there', fields: [] });
      continue;
    }
    if (was.deletedAt) continue;
    if (!now || now.deletedAt) {
      out.push({ eventId: id, event: was, kind: 'missing', fields: [] });
      continue;
    }
    const fields = [...new Set(CONTENT.filter((f) => value(now, f) !== value(was, f)).map((f) => FIELD_NAMES[f]))];
    if (fields.length) out.push({ eventId: id, event: was, kind: 'changed', fields });
  }
  return out;
}

/** “Day Shift” on Thu 3 Dec */
export function entryName(e: Pick<CalendarEvent, 'title'> & Partial<Record<'timing' | 'start' | 'startDate', unknown>>): string {
  const day = e.timing === 'all-day' && typeof e.startDate === 'string' ? parseDateKey(e.startDate) : typeof e.start === 'string' ? new Date(e.start) : null;
  return `“${e.title}”${day && !Number.isNaN(day.getTime()) ? ` on ${formatShortDate(day).replace(',', '')}` : ''}`;
}

const list = (items: string[]) => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

export function undoDifferenceText(differences: UndoDifference[], _household?: HouseholdIndex): string {
  const items = differences.map((d) =>
    d.kind === 'still-there' ? `${entryName(d.event)} is still in your calendar` : d.kind === 'missing' ? `${entryName(d.event)} didn’t come back` : `${entryName(d.event)} came back without its earlier ${list(d.fields)}`,
  );
  return `Import undone, but not everything is back as it was: ${items.join('; ')}. Check ${differences.length === 1 ? 'it' : 'them'} in your calendar.`;
}

export interface UndoConflict {
  eventId: string;
}

/** The entries that changed since the import: from rota-import's own check, or worked out from the receipt. */
export function undoConflicts(receipt: ImportReceipt, records: Record<string, CalendarEvent>, error: ContractError): UndoConflict[] {
  const reported = (error.current as { conflicts?: { eventId?: unknown }[] } | undefined)?.conflicts;
  if (Array.isArray(reported) && reported.length) return reported.filter((c): c is { eventId: string } => typeof c.eventId === 'string').map((c) => ({ eventId: c.eventId }));
  const seen = new Set<string>();
  const out: UndoConflict[] = [];
  for (const op of receipt.inverse.operations) {
    if (op.op === 'create' || seen.has(op.id)) continue;
    seen.add(op.id);
    const now = records[op.id];
    const wantDeleted = op.op === 'restore';
    if (!now || !!now.deletedAt !== wantDeleted || now.revision !== op.expectedRevision) out.push({ eventId: op.id });
  }
  return out;
}

function whoChanged(e: CalendarEvent | undefined, household: HouseholdIndex): string {
  if (!e) return 'someone';
  if (e.updatedBy === household.actingUserId) return 'you';
  const slot = household.userSlots[e.updatedBy];
  return slot ? household.members[slot].name : 'someone';
}

/** "Nothing was undone: “Late Shift” on Thu 3 Dec was changed by you after the import ..." */
export function undoConflictText(conflicts: UndoConflict[], batch: { receipt: ImportReceipt; before: Record<string, CalendarEvent | null> }, records: Record<string, CalendarEvent>, household: HouseholdIndex): string {
  const drafts = new Map<string, EventDraft>();
  for (const o of batch.receipt.applied.operations) if (o.op === 'create') drafts.set(o.draft.id, o.draft);
  const items = conflicts.map((c) => {
    const now = records[c.eventId];
    const named = now ?? batch.before[c.eventId] ?? drafts.get(c.eventId);
    const name = named ? entryName(named) : 'An imported entry';
    const what = !now ? 'removed' : now.deletedAt ? 'deleted' : 'changed';
    return { name, what, who: now ? whoChanged(now, household) : 'someone' };
  });
  if (items.length === 0) return 'Nothing was undone: your calendar changed after the import, and undoing would overwrite that. Check it, then edit it by hand.';
  if (items.length === 1) {
    const [i] = items;
    return `Nothing was undone: ${i!.name} was ${i!.what} by ${i!.who} after the import, and undoing would overwrite that. Change it back first, or edit your calendar by hand.`;
  }
  return `Nothing was undone: ${items.length} entries changed after the import (${items.map((i) => `${i.name}, ${i.what} by ${i.who}`).join('; ')}), and undoing would overwrite those changes. Change them back first, or edit your calendar by hand.`;
}

/** Undo asked for while offline (or with the household server out of reach): it waits, nothing half-done. */
export function undoWaitingText(unreachableHost: string | null): string {
  return unreachableHost
    ? `Undo is waiting: can’t reach ${unreachableHost}. The import will be undone in one step when it can be reached; until then its shifts stay in your calendar.`
    : 'Undo is waiting: you’re offline. The import will be undone in one step when you’re back online; until then its shifts stay in your calendar.';
}

// ---------------------------------------------------------------- retention (ADR-021)

/**
 * When undo of this import stops being available (ADR-021): rota-import's undoAvailableUntil(),
 * the same rule its undo() checks, so the UI offers undo exactly as long as undo() accepts it.
 * The session's retention, or rota-import's default (30 days) when the session has none.
 */
export function importUndoUntil(batch: { receipt: Pick<ImportReceipt, 'approvedAt'> }, retentionDays: number | null): Date | null {
  const until = undoAvailableUntil(batch.receipt, retentionDays === null ? null : { retention: { deletedEventDays: retentionDays } });
  return until === null ? null : new Date(until);
}

/** Undo of an import needs every entry it removed; after the retention period those are purged. */
export function importUndoExpired(batch: { receipt: Pick<ImportReceipt, 'approvedAt'> }, now: Date, retentionDays: number | null): boolean {
  const until = importUndoUntil(batch, retentionDays);
  return until !== null && now.getTime() > until.getTime();
}

/** The done card's undo line: until when the import can be undone. */
export function importUndoUntilText(batch: { receipt: Pick<ImportReceipt, 'approvedAt'> }, now: Date, retentionDays: number | null): string {
  const until = importUndoUntil(batch, retentionDays);
  if (!until) return 'The whole import is one batch, so you can undo it in one step.';
  const day = until.getFullYear() === now.getFullYear() ? formatFullDate(until) : formatFullDateYear(until);
  return `The whole import is one batch, so you can undo it in one step until ${formatTime(until)} on ${day}.`;
}

const keptFor = (days: number | null) => (days === null ? 'are only kept for a limited time' : `are kept for ${days} day${days === 1 ? '' : 's'}`);

/** Why "Undo import" is not offered (Rota Import, Recent imports); the period undo() applies. */
export function importUndoExpiredText(retentionDays: number | null): string {
  return `Undo isn’t available: deleted entries ${keptFor(deletedEventDays(retentionDays === null ? null : { retention: { deletedEventDays: retentionDays } }))}, and this import is older than that.`;
}

/** restoreEvent refused with reason restore_expired. */
export function restoreExpiredText(title: string, retentionDays: number | null): string {
  return `“${title}” can’t be restored: deleted entries ${keptFor(retentionDays)}, and it was deleted before that.`;
}

/** Import undo refused because entries it removed were purged (reason restore_expired). Nothing was undone. */
export function undoExpiredText(retentionDays: number | null): string {
  return `Nothing was undone: this import removed entries that are no longer kept (deleted entries ${keptFor(retentionDays)}).`;
}
