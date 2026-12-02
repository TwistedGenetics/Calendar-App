// v0.3 item 12 (ISS-060): `leaveCoversWork`. The owner confirmed that an all-day
// `leave` replaces the work recorded on its dates. Read defensively, so the engine
// works whether or not the field is declared on the contract type in use: only
// the boolean `true` counts, anything else is "not confirmed" (conservative).

/** True only when `x.leaveCoversWork === true`. */
export function leaveCoversWork(x: unknown): boolean {
  return typeof x === 'object' && x !== null && (x as { leaveCoversWork?: unknown }).leaveCoversWork === true;
}
