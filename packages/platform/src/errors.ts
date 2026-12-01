// Typed errors thrown by PlatformServices implementations.
// Messages are safe to show and never contain tokens, file contents or notification text.
// (Contract proposal platform-001 suggests moving these codes into @synclife/contracts.)

export type PlatformErrorCode =
  | 'invalid_argument'
  | 'unsupported_type'
  | 'file_too_large'
  | 'permission_denied'
  | 'unavailable'
  | 'storage_unavailable'
  | 'internal';

export const PLATFORM_ERROR_CODES: readonly PlatformErrorCode[] = [
  'invalid_argument',
  'unsupported_type',
  'file_too_large',
  'permission_denied',
  'unavailable',
  'storage_unavailable',
  'internal',
];

export class PlatformError extends Error {
  readonly code: PlatformErrorCode;

  constructor(code: PlatformErrorCode, message: string) {
    super(message);
    this.name = 'PlatformError';
    this.code = code;
  }
}

export function isPlatformErrorCode(value: unknown): value is PlatformErrorCode {
  return typeof value === 'string' && (PLATFORM_ERROR_CODES as readonly string[]).includes(value);
}

/** Converts anything thrown into a PlatformError without leaking the original message. */
export function toPlatformError(error: unknown, fallbackMessage = 'Platform operation failed'): PlatformError {
  if (error instanceof PlatformError) return error;
  return new PlatformError('internal', fallbackMessage);
}
