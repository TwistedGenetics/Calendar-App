// Shared test helpers for the sync stream (synthetic data only).
import assert from 'node:assert/strict';
import type { CalendarEvent, ContractError, ErrorCode, EventDraft, Instant, Result } from '@synclife/contracts';
import { FIXTURE_NOW, FIXTURE_ZONE, IDS } from '@synclife/contracts/fixtures';
import { createFixtureSeed, createMemoryBackend } from '@synclife/sync';
import type { BackendSeed, MemoryBackend } from '@synclife/sync';

export class ManualClock {
  constructor(private current: Instant = FIXTURE_NOW) {}
  readonly now = (): Instant => this.current;
  set(instant: Instant): void {
    this.current = instant;
  }
  advance(ms: number): void {
    this.current = new Date(Date.parse(this.current) + ms).toISOString();
  }
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const uuid = (): string => crypto.randomUUID();
export const op = () => ({ operationId: uuid() });
export const rev = (expectedRevision: number) => ({ operationId: uuid(), expectedRevision });

/** Wide enough to include every fixture event. */
export const WINDOW = { start: '2026-01-01T00:00:00Z', end: '2027-12-31T00:00:00Z' };

export type Actor = 'jamie' | 'sam' | 'outsider';
export const USER: Record<Actor, string> = { jamie: IDS.jamie, sam: IDS.sam, outsider: IDS.outsider };

export function draft(calendarId: string, extra: Partial<Record<string, unknown>> = {}): EventDraft {
  return {
    id: uuid(),
    calendarId,
    title: 'Synthetic event',
    kind: 'other',
    timing: 'timed',
    start: '2026-12-10T10:00:00Z',
    end: '2026-12-10T11:00:00Z',
    zone: FIXTURE_ZONE,
    ...extra,
  } as EventDraft;
}

export function setup(options: { seed?: BackendSeed; clock?: ManualClock } = {}): {
  backend: MemoryBackend;
  clock: ManualClock;
  tokens: Record<Actor, string>;
} {
  const clock = options.clock ?? new ManualClock();
  const backend = createMemoryBackend({ seed: options.seed ?? createFixtureSeed(), clock: clock.now });
  const tokens = {
    jamie: backend.auth.issueToken(IDS.jamie),
    sam: backend.auth.issueToken(IDS.sam),
    outsider: backend.auth.issueToken(IDS.outsider),
  };
  return { backend, clock, tokens };
}

export function expectOk<T>(result: Result<T>, label = 'expected ok'): T {
  if (!result.ok) assert.fail(`${label}: ${JSON.stringify(result.error)}`);
  return result.value;
}

export function expectErr(result: Result<unknown>, code: ErrorCode, label = `expected ${code}`): ContractError {
  if (result.ok) assert.fail(`${label}: got ok ${JSON.stringify(result.value).slice(0, 200)}`);
  assert.equal(result.error.code, code, `${label}: ${JSON.stringify(result.error)}`);
  return result.error;
}

export function reason(error: ContractError, path: 'auth' | 'invite' | 'household' | 'cursor'): string | undefined {
  return error.issues?.find((i) => i.path === path)?.message;
}

/** An event's content: everything except what a write moves on (revision, editor, edit time) and the tombstone. */
export function content(e: CalendarEvent | undefined): Record<string, unknown> {
  assert.ok(e, 'event exists');
  const { revision: _r, updatedAt: _u, updatedBy: _b, deletedAt: _d, ...rest } = e as CalendarEvent & Record<string, unknown>;
  return rest;
}
