// v0.3 item 12 (ISS-060): `leaveCoversWork` (CalendarEvent and Occurrence). The
// owner confirmed that an all-day `leave` replaces the work recorded on its dates.
// Read defensively: only the boolean `true` counts; anything else (absent, false,
// or a malformed value in hand-built input) is "not confirmed" (conservative).

/** True only when `x.leaveCoversWork === true`. */
export function leaveCoversWork(x: unknown): boolean {
  return typeof x === 'object' && x !== null && (x as { leaveCoversWork?: unknown }).leaveCoversWork === true;
}
