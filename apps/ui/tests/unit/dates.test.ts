import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  dateKey,
  formatTime,
  formatTimeRange,
  formatUkDate,
  monthGrid,
  parseDateKey,
  parseHHMM,
  parseUkDate,
  startOfWeek,
  weekDays,
} from '../../src/domain/dates';

test('weeks start on Monday (UK)', () => {
  assert.equal(dateKey(startOfWeek(new Date(2026, 11, 6))), '2026-11-30'); // Sunday -> previous Monday
  assert.equal(dateKey(startOfWeek(new Date(2026, 10, 30))), '2026-11-30'); // Monday stays
  assert.deepEqual(
    weekDays(new Date(2026, 11, 1)).map((d) => d.getDay()),
    [1, 2, 3, 4, 5, 6, 0],
  );
});

test('December 2026 month grid: 5 Monday-first rows from 30 Nov to 3 Jan', () => {
  const grid = monthGrid(new Date(2026, 11, 15));
  assert.equal(grid.length, 5);
  assert.equal(dateKey(grid[0]![0]!), '2026-11-30');
  assert.equal(dateKey(grid[4]![6]!), '2027-01-03');
  assert.ok(grid.every((w) => w.length === 7 && w[0]!.getDay() === 1));
});

test('month grid grows to 6 rows when needed (August 2026 starts on a Saturday)', () => {
  assert.equal(monthGrid(new Date(2026, 7, 1)).length, 6);
});

test('24-hour formatting and overnight ranges', () => {
  assert.equal(formatTime(new Date(2026, 11, 1, 21, 5)), '21:05');
  assert.equal(formatTimeRange(new Date(2026, 11, 1, 21, 0), new Date(2026, 11, 2, 7, 30)), '21:00 – 07:30 (+1)');
  assert.equal(formatTimeRange(new Date(2026, 11, 1, 22, 0), new Date(2026, 11, 2, 0, 0)), '22:00 – 24:00');
});

test('addDays keeps wall-clock time across the UK spring DST change', () => {
  const before = new Date(2026, 2, 28, 9, 0); // Sat 28 Mar 2026, clocks go forward early Sun 29 Mar
  const after = addDays(before, 1);
  assert.equal(after.getHours(), 9);
  assert.equal(dateKey(after), '2026-03-29');
});

test('strict HH:MM parsing rejects 12-hour and malformed input', () => {
  assert.equal(parseHHMM('07:30'), 450);
  assert.equal(parseHHMM('23:59'), 1439);
  for (const bad of ['7:30', '24:00', '07:60', '7pm', '', '0730']) assert.equal(parseHHMM(bad), null, bad);
});

test('date keys round-trip and reject impossible dates', () => {
  assert.equal(dateKey(parseDateKey('2026-12-01')!), '2026-12-01');
  assert.equal(parseDateKey('2026-02-30'), null);
  assert.equal(parseDateKey('01/12/2026'), null);
});

test('UK date entry: day first, four-digit year, impossible dates rejected (ISS-004)', () => {
  assert.equal(formatUkDate(new Date(2026, 11, 5)), '05/12/2026');
  assert.equal(dateKey(parseUkDate('05/12/2026')!), '2026-12-05');
  assert.equal(dateKey(parseUkDate(' 5/12/2026 ')!), '2026-12-05');
  assert.equal(dateKey(parseUkDate('5.12.2026')!), '2026-12-05');
  assert.equal(dateKey(parseUkDate('29-02-2028')!), '2028-02-29');
  for (const bad of ['31/02/2026', '12/31/2026', '05/12/26', '2026-12-05', '', '5/12', '00/12/2026', 'tomorrow']) {
    assert.equal(parseUkDate(bad), null, bad);
  }
});
