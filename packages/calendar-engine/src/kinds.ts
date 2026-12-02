// Event kinds that represent on-site work blocks. They are the only kinds that
// count towards work hours and that get travel and post-night rest buffers in
// availability. Meetings, appointments and so on usually sit inside or alongside
// these blocks, so counting them too would double count.
import type { EventKind } from '@synclife/contracts';

export const WORK_KINDS: ReadonlySet<EventKind> = new Set<EventKind>(['shift', 'work']);

/**
 * Kinds that mark absence from work on a work calendar: rota rest days and
 * leave. They never block Together Time, timed or all-day, and are never
 * counted as work by default.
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
