// Event kinds that represent on-site work blocks. They are the only kinds that
// count towards work hours and that get travel and post-night rest buffers in
// availability. Meetings, appointments and so on usually sit inside or alongside
// these blocks, so counting them too would double count.
import type { EventKind } from '@synclife/contracts';

export const WORK_KINDS: ReadonlySet<EventKind> = new Set<EventKind>(['shift', 'work']);

/**
 * Explicit absence kinds: rota rest days and leave. Only these kinds, and only
 * on a work calendar, are absences; the engine never infers an absence from a
 * title or shift code (a `holiday` or `other` event coded "AL" is an ordinary
 * event). In availability (sprint 3, ISS-043):
 * - all-day: a day marker; never blocks and never frees work;
 * - timed, inside the owner's confirmed rota coverage: never blocks, and frees
 *   only its overlap with `shift`/`work` occurrences on the same calendar;
 * - timed, outside confirmed coverage: an ordinary busy event (conservative).
 * Never counted as work by default.
 */
export const ABSENCE_KINDS: ReadonlySet<EventKind> = new Set<EventKind>(['rest', 'leave']);

/** Every EventKind in contract v0.2 (validation). */
export const ALL_KINDS: ReadonlySet<EventKind> = new Set<EventKind>([
  'shift',
  'rest',
  'work',
  'meeting',
  'appointment',
  'social',
  'household',
  'holiday',
  'birthday',
  'leave',
  'reminder',
  'other',
]);
