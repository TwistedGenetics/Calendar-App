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

test('dates and times print the approved strings in every engine: fixed patterns, not the engine’s Intl data (WebKit run 46879638219)', async () => {
  const d = await import('../../src/domain/dates');
  assert.equal(d.formatShortDate(new Date(2027, 0, 3)), 'Sun 3 Jan', 'not "Sun, 3 Jan" (WebKit’s older ICU)');
  assert.equal(d.formatShortDate(new Date(2026, 11, 1)), 'Tue 1 Dec');
  assert.equal(d.formatFullDate(new Date(2026, 11, 31)), 'Thursday 31 December');
  assert.equal(d.formatFullDateYear(new Date(2027, 0, 30)), 'Saturday, 30 January 2027');
  assert.equal(d.formatMonthYear(new Date(2026, 11, 1)), 'December 2026');
  assert.equal(d.formatDayMonth(new Date(2026, 11, 7)), '7 Dec');
  assert.equal(d.formatTime(new Date(2026, 11, 1, 0, 5)), '00:05', 'midnight is 00, never 24');
  assert.equal(d.formatTimeRange(new Date(2026, 11, 1, 22), new Date(2026, 11, 2, 6)), '22:00 – 06:00 (+1)');
  // Chromium's own en-GB output (Chrome for Testing 158.0.8127.88) for every month: unchanged there.
  const chromium: Record<string, string[]> = {
  formatTime: ["00:00", "00:00", "00:00", "09:05", "09:05", "09:10", "09:10", "09:10", "09:15", "09:15", "09:15", "09:20", "09:20", "09:20", "09:25", "09:25", "09:25", "09:30", "09:30", "09:30", "09:35", "09:35", "09:35", "09:40", "09:40", "09:40", "09:45", "09:45", "09:45", "09:50", "09:50", "09:50", "09:55", "09:55", "09:55"],
  formatWeekdayShort: ["Fri", "Sun", "Sat", "Mon", "Wed", "Mon", "Wed", "Tue", "Thu", "Sat", "Fri", "Sat", "Mon", "Sun", "Tue", "Thu", "Wed", "Thu", "Sat", "Fri", "Sun", "Tue", "Mon", "Wed", "Fri", "Thu", "Fri", "Sun", "Sat", "Mon", "Wed", "Tue", "Wed", "Fri", "Thu"],
  formatWeekdayLong: ["Friday", "Sunday", "Saturday", "Monday", "Wednesday", "Monday", "Wednesday", "Tuesday", "Thursday", "Saturday", "Friday", "Saturday", "Monday", "Sunday", "Tuesday", "Thursday", "Wednesday", "Thursday", "Saturday", "Friday", "Sunday", "Tuesday", "Monday", "Wednesday", "Friday", "Thursday", "Friday", "Sunday", "Saturday", "Monday", "Wednesday", "Tuesday", "Wednesday", "Friday", "Thursday"],
  formatMonthYear: ["January 2027", "January 2027", "January 2027", "February 2027", "February 2027", "March 2027", "March 2027", "March 2027", "April 2027", "April 2027", "April 2027", "May 2027", "May 2027", "May 2027", "June 2027", "June 2027", "June 2027", "July 2027", "July 2027", "July 2027", "August 2027", "August 2027", "August 2027", "September 2027", "September 2027", "September 2027", "October 2027", "October 2027", "October 2027", "November 2027", "November 2027", "November 2027", "December 2027", "December 2027", "December 2027"],
  formatDayMonth: ["1 Jan", "3 Jan", "30 Jan", "1 Feb", "3 Feb", "1 Mar", "3 Mar", "30 Mar", "1 Apr", "3 Apr", "30 Apr", "1 May", "3 May", "30 May", "1 Jun", "3 Jun", "30 Jun", "1 Jul", "3 Jul", "30 Jul", "1 Aug", "3 Aug", "30 Aug", "1 Sept", "3 Sept", "30 Sept", "1 Oct", "3 Oct", "30 Oct", "1 Nov", "3 Nov", "30 Nov", "1 Dec", "3 Dec", "30 Dec"],
  formatFullDate: ["Friday 1 January", "Sunday 3 January", "Saturday 30 January", "Monday 1 February", "Wednesday 3 February", "Monday 1 March", "Wednesday 3 March", "Tuesday 30 March", "Thursday 1 April", "Saturday 3 April", "Friday 30 April", "Saturday 1 May", "Monday 3 May", "Sunday 30 May", "Tuesday 1 June", "Thursday 3 June", "Wednesday 30 June", "Thursday 1 July", "Saturday 3 July", "Friday 30 July", "Sunday 1 August", "Tuesday 3 August", "Monday 30 August", "Wednesday 1 September", "Friday 3 September", "Thursday 30 September", "Friday 1 October", "Sunday 3 October", "Saturday 30 October", "Monday 1 November", "Wednesday 3 November", "Tuesday 30 November", "Wednesday 1 December", "Friday 3 December", "Thursday 30 December"],
  formatFullDateYear: ["Friday, 1 January 2027", "Sunday, 3 January 2027", "Saturday, 30 January 2027", "Monday, 1 February 2027", "Wednesday, 3 February 2027", "Monday, 1 March 2027", "Wednesday, 3 March 2027", "Tuesday, 30 March 2027", "Thursday, 1 April 2027", "Saturday, 3 April 2027", "Friday, 30 April 2027", "Saturday, 1 May 2027", "Monday, 3 May 2027", "Sunday, 30 May 2027", "Tuesday, 1 June 2027", "Thursday, 3 June 2027", "Wednesday, 30 June 2027", "Thursday, 1 July 2027", "Saturday, 3 July 2027", "Friday, 30 July 2027", "Sunday, 1 August 2027", "Tuesday, 3 August 2027", "Monday, 30 August 2027", "Wednesday, 1 September 2027", "Friday, 3 September 2027", "Thursday, 30 September 2027", "Friday, 1 October 2027", "Sunday, 3 October 2027", "Saturday, 30 October 2027", "Monday, 1 November 2027", "Wednesday, 3 November 2027", "Tuesday, 30 November 2027", "Wednesday, 1 December 2027", "Friday, 3 December 2027", "Thursday, 30 December 2027"],
  formatShortDate: ["Fri 1 Jan", "Sun 3 Jan", "Sat 30 Jan", "Mon 1 Feb", "Wed 3 Feb", "Mon 1 Mar", "Wed 3 Mar", "Tue 30 Mar", "Thu 1 Apr", "Sat 3 Apr", "Fri 30 Apr", "Sat 1 May", "Mon 3 May", "Sun 30 May", "Tue 1 Jun", "Thu 3 Jun", "Wed 30 Jun", "Thu 1 Jul", "Sat 3 Jul", "Fri 30 Jul", "Sun 1 Aug", "Tue 3 Aug", "Mon 30 Aug", "Wed 1 Sept", "Fri 3 Sept", "Thu 30 Sept", "Fri 1 Oct", "Sun 3 Oct", "Sat 30 Oct", "Mon 1 Nov", "Wed 3 Nov", "Tue 30 Nov", "Wed 1 Dec", "Fri 3 Dec", "Thu 30 Dec"],
  };
  const dates: Date[] = [];
  for (let m = 0; m < 12; m++) for (const day of [1, 3, 30]) {
    const at = new Date(2027, m, day, m === 0 ? 0 : 9, m * 5);
    if (at.getMonth() === m) dates.push(at);
  }
  for (const [fn, expected] of Object.entries(chromium)) assert.deepEqual(dates.map((x) => (d as unknown as Record<string, (x: Date) => string>)[fn]!(x)), expected, fn);
  // An engine whose Intl data differs (commas, "Sep") changes nothing.
  const real = Intl.DateTimeFormat;
  (Intl as { DateTimeFormat: unknown }).DateTimeFormat = function () {
    return { format: () => 'Sun, 3 Sep', formatToParts: () => [] };
  };
  try {
    assert.equal(d.formatShortDate(new Date(2027, 8, 5)), 'Sun 5 Sept');
    assert.equal(d.formatTime(new Date(2027, 8, 5, 7, 30)), '07:30');
  } finally {
    (Intl as { DateTimeFormat: unknown }).DateTimeFormat = real;
  }
});
