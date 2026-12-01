// Argument validation shared by every adapter, the Electron preload and the
// Electron main process (which re-validates everything it receives over IPC).
// Hand-written so the sandboxed preload bundle stays dependency-free.
import type { LocalNotification } from '@synclife/contracts';
import { PlatformError } from './errors';

export const SECURE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** Large enough for a serialised auth session; small enough to bound IPC and keychain use. */
export const MAX_SECURE_VALUE_LENGTH = 32 * 1024;
export const NOTIFICATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const MAX_NOTIFICATION_TITLE_LENGTH = 200;
export const MAX_NOTIFICATION_BODY_LENGTH = 1000;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;

export function assertSecureKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !SECURE_KEY_PATTERN.test(key)) {
    throw new PlatformError('invalid_argument', 'Invalid secure storage key');
  }
}

export function assertSecureValue(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > MAX_SECURE_VALUE_LENGTH) {
    throw new PlatformError('invalid_argument', 'Invalid secure storage value');
  }
}

export function assertNotificationId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !NOTIFICATION_ID_PATTERN.test(id)) {
    throw new PlatformError('invalid_argument', 'Invalid notification id');
  }
}

/** ISO 8601 UTC instant ("...Z") that parses to a real date. */
export function isInstant(value: unknown): value is string {
  return typeof value === 'string' && INSTANT_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * Validates a LocalNotification and returns a clean copy containing only the
 * contract fields, so smuggled extra properties never travel further.
 */
export function validateNotification(input: unknown): LocalNotification {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new PlatformError('invalid_argument', 'Notification must be an object');
  }
  const n = input as Record<string, unknown>;
  assertNotificationId(n.id);
  if (typeof n.title !== 'string' || n.title.trim().length === 0 || n.title.length > MAX_NOTIFICATION_TITLE_LENGTH) {
    throw new PlatformError('invalid_argument', 'Invalid notification title');
  }
  if (typeof n.body !== 'string' || n.body.length > MAX_NOTIFICATION_BODY_LENGTH) {
    throw new PlatformError('invalid_argument', 'Invalid notification body');
  }
  if (!isInstant(n.at)) {
    throw new PlatformError('invalid_argument', 'Notification time must be an ISO 8601 UTC instant');
  }
  if (n.privacy !== 'hide-details' && n.privacy !== 'show') {
    throw new PlatformError('invalid_argument', 'Invalid notification privacy setting');
  }
  return { id: n.id, title: n.title, body: n.body, at: n.at, privacy: n.privacy };
}
