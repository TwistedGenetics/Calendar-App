// Backend seed built from the shared contract fixtures (synthetic, fictional).
// The outsider's household needs a second member and a family calendar to be a
// valid paired household; those two extra rows are private to the sync stream.
import { ALL_EVENTS, CALENDARS, HOUSEHOLD, IDS, MEMBERS, OUTSIDER_CALENDAR, fixtureId } from '@synclife/contracts/fixtures';
import type { Calendar, CalendarEvent } from '@synclife/contracts';
import { clone } from '../util';
import type { BackendSeed } from './types';

/** Private sync-stream fixture IDs (outside the ranges used by the shared fixtures). */
export const SYNC_IDS = {
  outsiderPartner: fixtureId(0x19a),
  outsiderPartnerWork: fixtureId(0x29a),
  outsiderFamily: fixtureId(0x29b),
  outsiderEvent: fixtureId(0x2901),
} as const;

const T0 = HOUSEHOLD.createdAt;

const outsiderBase = {
  householdId: IDS.otherHousehold,
  revision: 1,
  createdAt: OUTSIDER_CALENDAR.createdAt,
  updatedAt: OUTSIDER_CALENDAR.updatedAt,
};

const OUTSIDER_EXTRA_CALENDARS: Calendar[] = [
  { ...outsiderBase, id: SYNC_IDS.outsiderPartnerWork, kind: 'work', ownerId: SYNC_IDS.outsiderPartner, name: 'Robin Work', color: '#E2A336' },
  { ...outsiderBase, id: SYNC_IDS.outsiderFamily, kind: 'family', ownerId: null, name: 'Other Family', color: '#2F9E6E' },
];

/** One event in the other household, to prove it never leaks into Jamie and Sam's household. */
const OUTSIDER_EVENT: CalendarEvent = {
  id: SYNC_IDS.outsiderEvent,
  householdId: IDS.otherHousehold,
  calendarId: IDS.outsiderWork,
  title: 'Outsider shift',
  kind: 'shift',
  timing: 'timed',
  start: '2026-12-01T08:00:00Z',
  end: '2026-12-01T16:00:00Z',
  zone: 'Europe/London',
  revision: 1,
  createdBy: IDS.outsider,
  updatedBy: IDS.outsider,
  createdAt: T0,
  updatedAt: T0,
};

/** Fresh copy every call, so tests never share mutable fixture state. */
export function createFixtureSeed(): BackendSeed {
  return clone({
    users: [
      ...MEMBERS.map((m) => ({ id: m.userId, displayName: m.displayName, initials: m.initials })),
      { id: IDS.outsider, displayName: 'Casey', initials: 'C' },
      { id: SYNC_IDS.outsiderPartner, displayName: 'Robin', initials: 'R' },
    ],
    households: [
      { id: HOUSEHOLD.id, name: HOUSEHOLD.name, createdAt: HOUSEHOLD.createdAt, memberIds: [...HOUSEHOLD.memberIds] },
      { id: IDS.otherHousehold, name: 'Casey & Robin', createdAt: T0, memberIds: [IDS.outsider, SYNC_IDS.outsiderPartner] },
    ],
    calendars: [...CALENDARS, OUTSIDER_CALENDAR, ...OUTSIDER_EXTRA_CALENDARS],
    events: [...ALL_EVENTS, OUTSIDER_EVENT],
  });
}
