// Typed errors thrown by PlatformServices implementations.
// Messages are safe to show and never contain tokens, file contents or notification text.
// The codes are the contract's PlatformErrorCode (v0.2, platform-001); this module
// only adds the runtime class and guards, never its own list of codes.
import type { PlatformErrorCode, PlatformErrorShape } from '@synclife/contracts';

export type { PlatformErrorCode, PlatformErrorShape } from '@synclife/contracts';

/** Every contract code exactly once: adding a code to the contract fails this table's type check. */
const CODE_TABLE: Record<PlatformErrorCode, true> = {
  invalid_argument: true,
  unsupported_type: true,
  file_too_large: true,
  permission_denied: true,
  unavailable: true,
  storage_unavailable: true,
  internal: true,
};

export const PLATFORM_ERROR_CODES: readonly PlatformErrorCode[] = Object.freeze(Object.keys(CODE_TABLE) as PlatformErrorCode[]);

export class PlatformError extends Error implements PlatformErrorShape {
  readonly code: PlatformErrorCode;

  constructor(code: PlatformErrorCode, message: string) {
    super(message);
    this.name = 'PlatformError';
    this.code = code;
  }
}

export function isPlatformErrorCode(value: unknown): value is PlatformErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CODE_TABLE, value);
}

/** Converts anything thrown into a PlatformError without leaking the original message. */
export function toPlatformError(error: unknown, fallbackMessage = 'Platform operation failed'): PlatformError {
  if (error instanceof PlatformError) return error;
  return new PlatformError('internal', fallbackMessage);
}

/**
 * The contract's plain error shape for the UI ({ code, message }), from anything
 * thrown by PlatformServices. Foreign error messages are never forwarded.
 */
export function toPlatformErrorShape(error: unknown, fallbackMessage = 'Platform operation failed'): PlatformErrorShape {
  const e = toPlatformError(error, fallbackMessage);
  return { code: e.code, message: e.message };
}
