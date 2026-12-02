// Bounded concurrency for expensive work (SL-SEC-003): at most `maxConcurrent`
// jobs run at once and at most `maxQueue` wait. Anything beyond is refused at once
// with ServerBusyError, so a burst of sign-ins can never queue unbounded memory
// (each scrypt hash at the default cost holds 128 MiB while it runs).
// Pure TypeScript; no Node APIs.

/** Thrown when the queue is full. The handler turns it into 503 `server_busy` with Retry-After. */
export class ServerBusyError extends Error {
  readonly code = 'server_busy';
  constructor(readonly retryAfterSeconds = 2) {
    super('The server is busy');
    this.name = 'ServerBusyError';
  }
}

export const isServerBusy = (e: unknown): e is ServerBusyError => e instanceof Error && (e as { code?: unknown }).code === 'server_busy';

export interface WorkLimiterStats {
  active: number;
  queued: number;
  /** Highest values seen since creation (resource tests). */
  peakActive: number;
  peakQueued: number;
  completed: number;
  rejected: number;
}

export interface WorkLimiter {
  run<T>(job: () => Promise<T>): Promise<T>;
  stats(): WorkLimiterStats;
}

export function createWorkLimiter(options: { maxConcurrent: number; maxQueue: number }): WorkLimiter {
  const maxConcurrent = Math.floor(options.maxConcurrent);
  const maxQueue = Math.floor(options.maxQueue);
  if (!(maxConcurrent >= 1 && maxConcurrent <= 64)) throw new Error('maxConcurrent must be 1-64');
  if (!(maxQueue >= 0 && maxQueue <= 10_000)) throw new Error('maxQueue must be 0-10000');
  const waiting: (() => void)[] = [];
  const s: WorkLimiterStats = { active: 0, queued: 0, peakActive: 0, peakQueued: 0, completed: 0, rejected: 0 };

  const release = () => {
    s.active -= 1;
    s.completed += 1;
    const next = waiting.shift();
    if (next) {
      s.queued -= 1;
      next();
    }
  };

  return {
    async run<T>(job: () => Promise<T>): Promise<T> {
      if (s.active >= maxConcurrent) {
        if (s.queued >= maxQueue) {
          s.rejected += 1;
          throw new ServerBusyError();
        }
        s.queued += 1;
        s.peakQueued = Math.max(s.peakQueued, s.queued);
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      s.active += 1;
      s.peakActive = Math.max(s.peakActive, s.active);
      try {
        return await job();
      } finally {
        release();
      }
    },
    stats: () => ({ ...s }),
  };
}
