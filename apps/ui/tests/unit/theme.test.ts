import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THEME_KEY, THEME_LABEL, parseThemePref, readThemePref, resolveTheme, writeThemePref } from '../../src/theme/preference';
import { initialState, reducer } from '../../src/state/store';
import { NOW } from './setup';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

test('themes are labelled Day, Night and System and map onto the approved palettes', () => {
  assert.deepEqual(THEME_LABEL, { system: 'System', day: 'Day', night: 'Night' });
  assert.equal(resolveTheme('day', true), 'light');
  assert.equal(resolveTheme('night', false), 'dark');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
});

test('the choice is stored per device under its own key; Sprint 1 values migrate', () => {
  const s = memoryStorage();
  assert.equal(readThemePref(s), 'system', 'default follows the system');
  writeThemePref('night', s);
  assert.equal(s.data.get(THEME_KEY), 'night');
  assert.equal(readThemePref(s), 'night');
  assert.equal(readThemePref(memoryStorage({ 'synclife.prototype.prefs.v1': JSON.stringify({ theme: 'light' }) })), 'day');
  assert.equal(readThemePref(memoryStorage({ 'synclife.prototype.prefs.v1': JSON.stringify({ theme: 'dark' }) })), 'night');
  assert.equal(readThemePref(memoryStorage({ [THEME_KEY]: 'purple' })), 'system', 'unknown values fall back to System');
  assert.equal(parseThemePref(undefined), null);
});

test('resetting the demo keeps this device’s theme', () => {
  let state = initialState(NOW, '', true);
  state = reducer(state, { type: 'setTheme', theme: 'night' });
  state = reducer(state, { type: 'resetDemo' });
  assert.equal(state.theme, 'night');
});
