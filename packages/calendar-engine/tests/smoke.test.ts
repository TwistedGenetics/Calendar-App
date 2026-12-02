import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engine } from '@synclife/calendar-engine';

test('engine exposes the full CalendarEngineV2 contract', () => {
  for (const fn of ['validateEvent', 'resolveLocalDateTime', 'expandEvents', 'expandEventsDetailed', 'detectClashes', 'calculateAvailability', 'calculateWorkHours'] as const) {
    assert.equal(typeof engine[fn], 'function', fn);
  }
});
