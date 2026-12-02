// Shared primitive types (contract v0.1). See docs/INTERFACES.md.
// IDs are UUID strings; instants are ISO 8601 UTC ("...Z"); zones are IANA names;
// local dates are YYYY-MM-DD and local times are 24-hour HH:mm. Never convert
// local times implicitly: use the calendar engine's explicit DST policies.

export type Uuid = string;
export type HouseholdId = Uuid;
export type UserId = Uuid;
export type CalendarId = Uuid;
export type EventId = Uuid;
export type OperationId = Uuid;
export type BatchId = Uuid;

/** ISO 8601 UTC instant, e.g. "2026-12-01T10:30:00Z". */
export type Instant = string;
/** IANA time zone name, e.g. "Europe/London". */
export type IanaZone = string;
/** Calendar date without time or zone, e.g. "2026-12-01". */
export type LocalDate = string;
/** 24-hour wall-clock time, e.g. "07:30". */
export type LocalTime = string;
/** "#RRGGBB" */
export type HexColor = string;

export const DEFAULT_ZONE: IanaZone = 'Europe/London';

/** Half-open interval [start, end). */
export interface TimeWindow {
  start: Instant;
  end: Instant;
}

/** Inclusive start, exclusive end - same convention as all-day events. */
export interface DateRange {
  startDate: LocalDate;
  endDate: LocalDate;
}

export type Result<T, E = ContractError> = { ok: true; value: T } | { ok: false; error: E };

export type ErrorCode = 'unauthorized' | 'invalid' | 'conflict' | 'offline' | 'not_found' | 'unknown';

export interface ContractError {
  code: ErrorCode;
  /** Human-readable, safe to show. Never contains tokens or rota content. */
  message: string;
  /** Field-level problems for `invalid`. */
  issues?: { path: string; message: string }[];
  /** Present for `conflict`: the authoritative server state. */
  current?: unknown;
  /** v0.2: stable machine-readable reason, e.g. 'invite_expired', 'membership_revoked', 'rate_limited'. */
  reason?: string;
}

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = (code: ErrorCode, message: string, extra: Partial<ContractError> = {}): Result<never> => ({
  ok: false,
  error: { code, message, ...extra },
});
