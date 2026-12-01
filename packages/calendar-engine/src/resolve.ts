// resolveLocalDateTime: explicit, policy-driven wall-clock -> instant conversion.
import type { DstPolicy, IanaZone, LocalDate, LocalResolution, LocalTime } from '@synclife/contracts';
import { MS_MINUTE, formatInstant, parseLocalDate, parseLocalTime, wallAtDay } from './civil';
import { isKnownZone, resolveWall } from './tz';

/**
 * Converts a local date and time in `zone` to a UTC instant.
 * - Ambiguous (DST fall-back overlap): `earlier`/`later` pick a candidate; `reject`
 *   returns both candidates, earlier first.
 * - Non-existent (DST spring-forward gap): `shift-forward` moves the time forward by
 *   the length of the gap (01:30 on a 1-hour gap becomes 02:30) and sets
 *   `adjusted: true`; `reject` returns `nonexistent`.
 * - Malformed date/time, unknown zone or a malformed policy return `invalid`.
 * `adjusted` is true only when the wall-clock time was changed (gap shift).
 */
export function resolveLocalDateTime(date: LocalDate, time: LocalTime, zone: IanaZone, policy: DstPolicy): LocalResolution {
  const day = parseLocalDate(date);
  const minutes = parseLocalTime(time);
  if (day === null || minutes === null || !isKnownZone(zone) || !isPolicy(policy)) return { ok: false, reason: 'invalid' };
  const r = resolveWall(zone, wallAtDay(day) + minutes * MS_MINUTE);
  switch (r.kind) {
    case 'unique':
      return { ok: true, instant: formatInstant(r.instant), adjusted: false };
    case 'ambiguous':
      if (policy.ambiguous === 'earlier') return { ok: true, instant: formatInstant(r.earlier), adjusted: false };
      if (policy.ambiguous === 'later') return { ok: true, instant: formatInstant(r.later), adjusted: false };
      return { ok: false, reason: 'ambiguous', candidates: [formatInstant(r.earlier), formatInstant(r.later)] };
    case 'nonexistent':
      if (policy.nonexistent === 'shift-forward') return { ok: true, instant: formatInstant(r.shifted), adjusted: true };
      return { ok: false, reason: 'nonexistent' };
  }
}

function isPolicy(p: unknown): p is DstPolicy {
  if (typeof p !== 'object' || p === null) return false;
  const { ambiguous, nonexistent } = p as Record<string, unknown>;
  return (ambiguous === 'earlier' || ambiguous === 'later' || ambiguous === 'reject') && (nonexistent === 'shift-forward' || nonexistent === 'reject');
}
