// The synthetic "world" a mock repository serves: the shared contract fixture
// household (Jamie & Sam, their three calendars) plus an unrelated outsider
// household for cross-household authorisation checks. Events are supplied by the
// caller (the demo seed, or the contract fixtures in tests).
import { CALENDARS, HOUSEHOLD, IDS, MEMBERS, OUTSIDER_CALENDAR } from '@synclife/contracts/fixtures';
import type { CalendarEvent } from '@synclife/contracts';
import type { MockWorld } from '../adapters/mockRepository';

/** Second member of the outsider's household (a household always has two members). */
const OUTSIDER_PARTNER = '00000000-0000-4000-8000-000000000198';

export function fixtureWorld(events: CalendarEvent[]): MockWorld {
  return {
    households: [HOUSEHOLD, { id: IDS.otherHousehold, name: 'Another household', memberIds: [IDS.outsider, OUTSIDER_PARTNER], createdAt: HOUSEHOLD.createdAt }],
    members: [
      ...MEMBERS,
      { userId: IDS.outsider, householdId: IDS.otherHousehold, displayName: 'Outsider', initials: 'O' },
      { userId: OUTSIDER_PARTNER, householdId: IDS.otherHousehold, displayName: 'Outsider partner', initials: 'P' },
    ],
    calendars: [...CALENDARS, OUTSIDER_CALENDAR],
    events,
  };
}
