import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as sync from '@synclife/sync';

test('sync package loads', () => {
  assert.ok(sync);
});
