import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as platform from '@synclife/platform';

test('platform package loads', () => {
  assert.ok(platform);
});
