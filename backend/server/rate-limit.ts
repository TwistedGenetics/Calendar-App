// Fixed-window rate limiting in memory (one server process). Keys are hashed so
// no e-mail address or IP sits in memory longer than its window needs.
import { createHash } from 'node:crypto';

export interface Limit {
  max: number;
  windowMs: number;
}

export interface RateLimits {
  /** Every request, per client IP. */
  requestsPerIp: Limit;
  signInPerIp: Limit;
  /** Failed sign-ins per e-mail address (counts failures only). */
  signInFailuresPerAccount: Limit;
  signUpPerIp: Limit;
  /** ADR-020: token refreshes per client address. */
  refreshPerIp: Limit;
  /** Invite accept/create/revoke attempts. */
  invitePerIp: Limit;
  invitePerAccount: Limit;
  /** Concurrent realtime streams per user. */
  streamsPerUser: number;
}

const MINUTE = 60_000;

export const DEFAULT_RATE_LIMITS: RateLimits = {
  requestsPerIp: { max: 1200, windowMs: MINUTE },
  signInPerIp: { max: 20, windowMs: 15 * MINUTE },
  signInFailuresPerAccount: { max: 5, windowMs: 15 * MINUTE },
  signUpPerIp: { max: 5, windowMs: 60 * MINUTE },
  refreshPerIp: { max: 120, windowMs: 15 * MINUTE },
  invitePerIp: { max: 10, windowMs: 15 * MINUTE },
  invitePerAccount: { max: 10, windowMs: 15 * MINUTE },
  streamsPerUser: 4,
};

export interface RateLimiter {
  /** Counts one hit; returns the seconds to wait if the limit is exceeded (the hit is still counted), else 0. */
  hit(bucket: string, key: string, limit: Limit): number;
  /** Seconds to wait if `key` is already at its limit, without counting. */
  blocked(bucket: string, key: string, limit: Limit): number;
  reset(bucket: string, key: string): void;
}

export function createRateLimiter(now: () => number = Date.now): RateLimiter {
  const windows = new Map<string, { start: number; count: number; windowMs: number }>();
  let lastSweep = now();
  const id = (bucket: string, key: string) => `${bucket}:${createHash('sha256').update(key).digest('base64url')}`;
  const sweep = () => {
    const t = now();
    if (t - lastSweep < MINUTE && windows.size < 50_000) return;
    lastSweep = t;
    for (const [k, w] of windows) if (t - w.start >= w.windowMs) windows.delete(k);
  };
  const current = (k: string, limit: Limit) => {
    const t = now();
    const w = windows.get(k);
    if (!w || t - w.start >= limit.windowMs) return null;
    return w;
  };
  const wait = (w: { start: number }, limit: Limit) => Math.max(1, Math.ceil((w.start + limit.windowMs - now()) / 1000));
  return {
    hit(bucket, key, limit) {
      sweep();
      const k = id(bucket, key);
      let w = current(k, limit);
      if (!w) {
        w = { start: now(), count: 0, windowMs: limit.windowMs };
        windows.set(k, w);
      }
      w.count += 1;
      return w.count > limit.max ? wait(w, limit) : 0;
    },
    blocked(bucket, key, limit) {
      const w = current(id(bucket, key), limit);
      return w && w.count >= limit.max ? wait(w, limit) : 0;
    },
    reset(bucket, key) {
      windows.delete(id(bucket, key));
    },
  };
}
