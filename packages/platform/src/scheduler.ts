// In-process timer queue for notifications on web and Electron, where the OS has
// no "deliver at" API. Reminders only fire while the app is running.
import { PlatformError } from './errors';

export interface TimerApi {
  now(): number;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
}

/** setTimeout's largest safe delay (about 24.8 days); longer waits are re-armed in steps. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;
/** A reminder this far in the past is rejected rather than shown late. */
export const PAST_TOLERANCE_MS = 60_000;
/** Upper bound on pending reminders, so a misbehaving caller cannot exhaust timers. */
export const MAX_PENDING_NOTIFICATIONS = 500;

export interface TimerQueue {
  schedule(id: string, atMs: number, fire: () => void): void;
  cancel(id: string): void;
  cancelAll(): void;
  pendingIds(): string[];
}

export function createTimerQueue(timers: TimerApi, limit = MAX_PENDING_NOTIFICATIONS): TimerQueue {
  const entries = new Map<string, { handle: unknown }>();

  const arm = (id: string, atMs: number, fire: () => void): void => {
    const delay = Math.min(Math.max(0, atMs - timers.now()), MAX_TIMER_DELAY_MS);
    const entry = { handle: undefined as unknown };
    entry.handle = timers.setTimer(() => {
      if (entries.get(id) !== entry) return; // cancelled or replaced
      if (timers.now() < atMs) {
        arm(id, atMs, fire);
        return;
      }
      entries.delete(id);
      try {
        fire();
      } catch {
        // Delivery failures are swallowed: never let a reminder crash the app.
      }
    }, delay);
    entries.set(id, entry);
  };

  const cancel = (id: string): void => {
    const entry = entries.get(id);
    if (entry) {
      timers.clearTimer(entry.handle);
      entries.delete(id);
    }
  };

  return {
    schedule(id, atMs, fire) {
      if (!Number.isFinite(atMs)) throw new PlatformError('invalid_argument', 'Invalid notification time');
      if (atMs < timers.now() - PAST_TOLERANCE_MS) {
        throw new PlatformError('invalid_argument', 'Notification time is in the past');
      }
      if (!entries.has(id) && entries.size >= limit) {
        throw new PlatformError('unavailable', 'Too many scheduled notifications');
      }
      cancel(id); // scheduling an existing id replaces it
      arm(id, atMs, fire);
    },
    cancel,
    cancelAll() {
      for (const id of [...entries.keys()]) cancel(id);
    },
    pendingIds() {
      return [...entries.keys()].sort();
    },
  };
}

export function defaultTimerApi(): TimerApi {
  return {
    now: () => Date.now(),
    setTimer: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimer: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}
