import { NOW } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALENDARS, EVENTS, IDS, MEMBERS, OUTSIDER_CALENDAR } from '@synclife/contracts/fixtures';
import { parseEventDraft, type CalendarEvent } from '@synclife/contracts';
import { buildHouseholdIndex, demoHouseholdIndex } from '../../src/model/household';
import { describeError } from '../../src/model/errors';
import { applyPatch, draftFromEditor, inversePatch, patchFromEditor, toViewCalendar, toViewEvent, toViewEvents, type EditorValues } from '../../src/model/mapping';
import { engine } from '../../src/services/engine';
import { DEFAULT_CALENDARS } from '../../src/data/demo';

const index = demoHouseholdIndex();
const values = (v: Partial<EditorValues> = {}): EditorValues => ({
  calendarId: 'family',
  title: '  Picnic ',
  allDay: false,
  date: '2026-07-04',
  start: '12:00',
  end: '15:30',
  location: ' ',
  notes: 'Bring a blanket',
  ...v,
});
const ID = '00000000-0000-4000-9000-00000000abcd';

test('household slots come from the session’s member order and calendar ownership', () => {
  assert.deepEqual(index.userSlots, { [IDS.jamie]: 'jamie', [IDS.sam]: 'sam' });
  assert.deepEqual(index.calendarIds, { 'jamie-work': IDS.jamieWork, 'sam-work': IDS.samWork, family: IDS.family });
  const swapped = buildHouseholdIndex({ userId: IDS.sam, householdId: IDS.household, members: [MEMBERS[1], MEMBERS[0]] }, [...CALENDARS, OUTSIDER_CALENDAR]);
  assert.equal(swapped.calendarSlots[IDS.samWork], 'jamie-work', 'slot follows member order, not names');
  assert.equal(swapped.members.jamie.name, 'Sam');
  assert.equal(swapped.calendarSlots[OUTSIDER_CALENDAR.id], undefined, 'other households are never mapped');
});

test('contract events map to the view models the components render', () => {
  const office = toViewEvent(EVENTS.jamieOffice, index)!;
  assert.deepEqual(
    { ...office, start: office.start.toISOString(), end: office.end.toISOString() },
    {
      id: EVENTS.jamieOffice.id,
      eventId: EVENTS.jamieOffice.id,
      revision: 1,
      calendarId: 'jamie-work',
      title: 'Office',
      type: 'work',
      start: '2026-12-01T09:00:00.000Z',
      end: '2026-12-01T17:30:00.000Z',
      authorId: 'jamie',
      location: 'Canal Street office',
      breakMinutes: 30,
    },
  );
  const trip = toViewEvent(EVENTS.lakeDistrict, index)!;
  assert.deepEqual([trip.allDay, trip.start.getDate(), trip.end.getDate(), trip.authorId], [true, 12, 14, 'sam'], 'all-day: local midnights, exclusive end');
  assert.equal(toViewEvent({ ...EVENTS.jamieOffice, calendarId: OUTSIDER_CALENDAR.id }, index), null);
  const imported = toViewEvent({ ...EVENTS.samEarly, source: { type: 'rota-import', importBatchId: ID, sourceFingerprint: 'fp-12345678' } }, index)!;
  assert.equal(imported.importBatchId, ID);
});

test('view events skip tombstones and expand recurring series into read-only occurrences', () => {
  const view = toViewEvents(Object.values(EVENTS) as CalendarEvent[], index, NOW, engine);
  assert.ok(!view.some((e) => e.eventId === EVENTS.deletedAppointment.id));
  const bins = view.filter((e) => e.eventId === EVENTS.binsSeries.id && e.start.getMonth() === 11 && e.start.getFullYear() === 2026);
  assert.deepEqual(bins.map((e) => e.id), ['2026-12-02', '2026-12-09', '2026-12-16'].map((d) => `${EVENTS.binsSeries.id}::${d}`));
  assert.ok(bins.every((e) => e.recurring));
  assert.ok(view.every((e, i) => i === 0 || view[i - 1]!.start <= e.start), 'sorted by start');
});

test('calendars: shared name and default colour from the contract, colour and visibility stay per device', () => {
  const family = CALENDARS.find((c) => c.id === IDS.family)!;
  const plain = toViewCalendar({ ...family, name: 'Home', color: '#3EA6D8', revision: 2 }, index, DEFAULT_CALENDARS.family)!;
  assert.deepEqual([plain.name, plain.colour, plain.defaultColour, plain.revision], ['Home', '#3EA6D8', '#3EA6D8', 2]);
  const custom = toViewCalendar(family, index, { ...DEFAULT_CALENDARS.family, colour: '#E2A336', visible: false })!;
  assert.deepEqual([custom.colour, custom.visible], ['#E2A336', false]);
});

test('editor values become a valid contract draft with explicit zone resolution', () => {
  const summer = draftFromEditor(values(), index, ID, 'Europe/London', engine);
  assert.ok(summer.ok);
  if (!summer.ok) return;
  assert.ok(parseEventDraft(summer.value).ok);
  assert.deepEqual(summer.value, {
    id: ID,
    calendarId: IDS.family,
    title: 'Picnic',
    kind: 'social',
    timing: 'timed',
    start: '2026-07-04T11:00:00Z', // 12:00 BST
    end: '2026-07-04T14:30:00Z',
    zone: 'Europe/London',
    source: { type: 'manual' },
    notes: 'Bring a blanket',
  });
  const night = draftFromEditor(values({ calendarId: 'jamie-work', start: '22:00', end: '06:00' }), index, ID, 'Europe/London', engine);
  assert.ok(night.ok && night.value.timing === 'timed' && night.value.end === '2026-07-05T05:00:00Z' && night.value.kind === 'work');
  const allDay = draftFromEditor(values({ allDay: true }), index, ID, 'Europe/London', engine);
  assert.ok(allDay.ok && allDay.value.timing === 'all-day' && allDay.value.endDate === '2026-07-05');
  const gap = draftFromEditor(values({ date: '2026-03-29', start: '01:15' }), index, ID, 'Europe/London', engine);
  assert.ok(!gap.ok && gap.error.issues?.[0]?.path === 'start');
  const same = draftFromEditor(values({ end: '12:00' }), index, ID, 'Europe/London', engine);
  assert.ok(!same.ok && same.error.issues?.[0]?.path === 'end');
});

test('patches contain only what changed, and inverse patches restore the original exactly', () => {
  const base = EVENTS.familyDinner;
  const same = patchFromEditor(base, values({ title: base.title, date: '2026-12-03', start: '19:30', end: '22:00', location: '', notes: '' }), 'Europe/London', engine);
  assert.deepEqual(same.ok && same.value, {});
  const changed = patchFromEditor(base, values({ title: base.title, allDay: true, date: '2026-12-03', location: 'Bella Cucina', notes: '' }), 'Europe/London', engine);
  assert.ok(changed.ok);
  if (!changed.ok) return;
  assert.deepEqual(changed.value, { location: 'Bella Cucina', timing: 'all-day', startDate: '2026-12-03', endDate: '2026-12-04', zone: 'Europe/London' });
  const after = applyPatch(base, changed.value);
  assert.ok(after.ok);
  if (!after.ok) return;
  const updated = { ...base, ...after.value } as CalendarEvent;
  const restored = applyPatch(updated, inversePatch(base, changed.value));
  assert.ok(restored.ok);
  if (!restored.ok) return;
  const { householdId: _h, revision: _r, createdBy: _c, updatedBy: _u, createdAt: _ca, updatedAt: _ua, ...original } = base;
  assert.deepEqual(restored.value, original);
  // Clearing an optional field: key present with value undefined.
  const cleared = patchFromEditor({ ...base, notes: 'x' }, values({ title: base.title, date: '2026-12-03', start: '19:30', end: '22:00', location: '', notes: '' }), 'Europe/London', engine);
  assert.ok(cleared.ok && 'notes' in cleared.value && cleared.value.notes === undefined);
});

test('typed errors have plain, accessible wording', () => {
  assert.equal(describeError({ code: 'unauthorized', message: '' }, 'save'), 'You don’t have permission to do that. Nothing was saved.');
  assert.equal(describeError({ code: 'invalid', message: '', issues: [{ path: 'end', message: 'End must follow start.' }] }, 'save'), 'Some details need fixing: End must follow start. Nothing was saved.');
  assert.equal(describeError({ code: 'offline', message: '' }, 'import'), 'You’re offline. Rota imports need a connection. Nothing was imported.');
  assert.equal(describeError({ code: 'not_found', message: '' }, 'delete'), 'This no longer exists. It may have been deleted. Nothing was deleted.');
  assert.equal(describeError({ code: 'unknown', message: 'boom' }, 'undo'), 'Something went wrong. Nothing was undone. Try again.');
  assert.equal(
    describeError({ code: 'conflict', message: '', current: { ...EVENTS.familyDinner, updatedBy: IDS.sam } }, 'save', index),
    'Sam changed this since you opened it. Choose which version to keep.',
  );
});

// ---------------------------------------------------------------- leave on a work calendar (ISS-049, ISS-060)
import { draftFromEditor as draftLeave, isAllDayLeave, patchFromEditor as patchLeave, type EditorValues as LeaveValues } from '../../src/model/mapping';
import { demoHouseholdIndex as leaveIndex } from '../../src/model/household';
import { engine as leaveEngine } from '../../src/services/engine';

test('leave: the editor writes kind leave on a work calendar; leaveCoversWork only for all-day leave the owner confirmed', () => {
  const index = leaveIndex();
  const v = (over: Partial<LeaveValues>): LeaveValues => ({ calendarId: 'jamie-work', title: 'AL', allDay: false, date: '2026-12-16', start: '13:00', end: '17:00', location: '', notes: '', ...over });
  const d = (over: Partial<LeaveValues>) => {
    const r = draftLeave(v(over), index, '00000000-0000-4000-a000-00000000aa01', 'Europe/London', leaveEngine);
    assert.ok(r.ok);
    return r.value as unknown as Record<string, unknown>;
  };
  assert.equal(d({}).kind, 'work', 'work by default');
  assert.deepEqual([d({ kind: 'leave' }).kind, d({ kind: 'leave' }).timing, d({ kind: 'leave', leaveCoversWork: true }).leaveCoversWork], ['leave', 'timed', undefined], 'timed leave: no leaveCoversWork');
  assert.equal(d({ kind: 'leave', allDay: true }).leaveCoversWork, undefined, 'never assumed');
  assert.equal(d({ kind: 'leave', allDay: true, leaveCoversWork: true }).leaveCoversWork, true);
  assert.equal(d({ calendarId: 'family', kind: 'leave', allDay: true, leaveCoversWork: true }).kind, 'social', 'family events are social');
  assert.equal(d({ calendarId: 'family', kind: 'leave', allDay: true, leaveCoversWork: true }).leaveCoversWork, undefined);
  assert.equal(isAllDayLeave({ calendarId: 'jamie-work', kind: 'leave', allDay: true }), true);

  const existing = { ...(d({ kind: 'leave', allDay: true, leaveCoversWork: true }) as object), householdId: index.householdId, revision: 1, createdBy: index.actingUserId, updatedBy: index.actingUserId, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' } as never;
  const p = (over: Partial<LeaveValues>) => {
    const r = patchLeave(existing, v({ kind: 'leave', allDay: true, leaveCoversWork: true, ...over }), 'Europe/London', leaveEngine);
    assert.ok(r.ok);
    return r.value as unknown as Record<string, unknown>;
  };
  assert.deepEqual(p({}), {}, 'nothing changed');
  assert.deepEqual(p({ leaveCoversWork: false }), { leaveCoversWork: null }, 'switching it off clears it');
  assert.equal(p({ kind: 'work' }).kind, 'work');
  assert.equal(p({ kind: 'work' }).leaveCoversWork, null, 'no longer leave: cleared');
  assert.equal(p({ allDay: false }).leaveCoversWork, null, 'no longer all day: cleared');
});
