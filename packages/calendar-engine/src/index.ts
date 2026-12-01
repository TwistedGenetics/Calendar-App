// @synclife/calendar-engine - Stream B. Pure functions only: no network, no clock
// (callers pass "now"), deterministic for the shared fixtures.
// Baseline stubs: every function throws until Stream B implements it.
import type { CalendarEngine } from '@synclife/contracts';
import { resolveLocalDateTime } from './resolve';
import { expandEvents } from './expand';
import { validateEvent } from './validate';

export { resolveLocalDateTime, expandEvents, validateEvent };

export class NotImplementedError extends Error {
  override name = 'NotImplementedError';
}

const todo =
  (fn: string) =>
  (..._args: unknown[]): never => {
    throw new NotImplementedError(`@synclife/calendar-engine: ${fn} is not implemented yet (Stream B)`);
  };

export const detectClashes: CalendarEngine['detectClashes'] = todo('detectClashes');
export const calculateAvailability: CalendarEngine['calculateAvailability'] = todo('calculateAvailability');
export const calculateWorkHours: CalendarEngine['calculateWorkHours'] = todo('calculateWorkHours');

export const engine: CalendarEngine = {
  validateEvent,
  resolveLocalDateTime,
  expandEvents,
  detectClashes,
  calculateAvailability,
  calculateWorkHours,
};
