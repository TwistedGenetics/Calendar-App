// Event kinds that represent on-site work blocks. They are the only kinds that
// count towards work hours and that get travel and post-night rest buffers in
// availability. Meetings, appointments and so on usually sit inside or alongside
// these blocks, so counting them too would double count.
import type { EventKind } from '@synclife/contracts';

export const WORK_KINDS: ReadonlySet<EventKind> = new Set<EventKind>(['shift', 'work']);
