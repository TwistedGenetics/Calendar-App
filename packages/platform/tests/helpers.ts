// Test doubles shared by the platform tests. Synthetic data only.
import type { TimerApi } from '@synclife/platform';

export class FakeTimers implements TimerApi {
  current: number;
  private nextId = 1;
  private readonly pending = new Map<number, { at: number; callback: () => void }>();
  readonly delays: number[] = [];

  constructor(start: number) {
    this.current = start;
  }

  now = (): number => this.current;

  setTimer = (callback: () => void, delayMs: number): unknown => {
    const id = this.nextId++;
    this.delays.push(delayMs);
    this.pending.set(id, { at: this.current + delayMs, callback });
    return id;
  };

  clearTimer = (handle: unknown): void => {
    this.pending.delete(handle as number);
  };

  get size(): number {
    return this.pending.size;
  }

  /** Advances the clock, running due timers in order (including ones they schedule). */
  advance(ms: number): void {
    const target = this.current + ms;
    for (;;) {
      let nextId: number | undefined;
      let nextAt = Infinity;
      for (const [id, t] of this.pending) {
        if (t.at <= target && t.at < nextAt) {
          nextAt = t.at;
          nextId = id;
        }
      }
      if (nextId === undefined) break;
      const timer = this.pending.get(nextId)!;
      this.pending.delete(nextId);
      this.current = Math.max(this.current, timer.at);
      timer.callback();
    }
    this.current = target;
  }
}

export const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
export const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
export const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n% synthetic\n');

export const SYNTHETIC_TOKEN = 'synthetic-refresh-token-0000-not-real';

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export async function rejectsWithCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const actual = (error as { code?: unknown }).code;
    if (actual !== code) throw new Error(`expected code ${code}, got ${String(actual)}: ${(error as Error).message}`);
    return;
  }
  throw new Error(`expected rejection with code ${code}, but it resolved`);
}
