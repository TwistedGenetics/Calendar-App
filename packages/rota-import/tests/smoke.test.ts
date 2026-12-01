import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rota from '@synclife/rota-import';

test('rota-import package loads', () => {
  assert.ok(rota);
});
