import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engine } from '@synclife/calendar-engine';

test('engine exposes the full CalendarEngine contract', () => {
  for (const fn of ['validateEvent', 'resolveLocalDateTime', 'expandEvents', 'detectClashes', 'calculateAvailability', 'calculateWorkHours'] as const) {
    assert.equal(typeof engine[fn], 'function', fn);
  }
});
