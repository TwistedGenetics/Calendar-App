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
  /** v0.2: stable machine-readable reason, e.g. 'invite_expired', 'membership_revoked', 'rate_limited'. See `KnownErrorReason` (v0.3). */
  reason?: string;
  /** v0.3 (ui-008): HTTP status, set only by HTTP transports for a response that arrived. */
  status?: number;
}

/**
 * v0.3 (sync-003, ui-008): the documented reasons. `ContractError.reason` stays a `string`,
 * so a newer server's unknown reason is tolerated: show `message`, keep queued work.
 */
export type KnownErrorReason =
  // accounts, sessions and households
  | 'invite_expired'
  | 'invite_used'
  | 'invite_revoked'
  | 'membership_revoked'
  | 'household_not_paired'
  | 'household_full'
  | 'session_expired'
  | 'device_key_mismatch'
  | 'invalid_token'
  | 'invalid_credentials'
  // ADR-020 refresh protocol (handled inside the session manager; the UI never sees them)
  | 'proof_stale'
  | 'proof_replayed'
  | 'refresh_rotated'
  // server policy
  | 'rate_limited'
  | 'server_busy'
  | 'https_required'
  // data (sync-005): 'not_deleted' = restoring a live event, `current` is that event ("already restored");
  // 'event_deleted' = updating a tombstone; 'id_in_use' = create with an existing or purged ID;
  // 'revision_mismatch' = local optimistic check; 'cursor_expired' / 'invalid_cursor' = full re-pull
  | 'restore_expired'
  | 'not_deleted'
  | 'event_deleted'
  | 'id_in_use'
  | 'revision_mismatch'
  | 'operation_id_reused'
  | 'cursor_expired'
  | 'invalid_cursor'
  // transport (ui-008): set by HTTP transports; 'device_offline' means the device itself reports no network
  | 'device_offline'
  | 'network'
  | 'timeout'
  | 'server_error'
  | 'bad_response'
  // on-device text recognition (ui-008, rota)
  | OcrFailureReason;

/** v0.3 (ui-008): why on-device text recognition did not produce a document. Never contains image content. */
export type OcrFailureReason =
  | 'engine_unavailable'
  | 'engine_failed'
  | 'timeout'
  | 'cancelled'
  | 'unreadable_image'
  | 'image_too_large'
  | 'image_too_small'
  | 'unsupported_type';

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = (code: ErrorCode, message: string, extra: Partial<ContractError> = {}): Result<never> => ({
  ok: false,
  error: { code, message, ...extra },
});
