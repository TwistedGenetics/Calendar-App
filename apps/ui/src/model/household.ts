// Maps contract identities (UUIDs) to the UI's presentation slots and back.
// Slots come from the authenticated session's member ORDER (first member ->
// 'jamie', second -> 'sam') and calendar kind/owner, never from names.
import type { Calendar, Session } from '@synclife/contracts';
import { CALENDARS, IDS, MEMBERS as FIXTURE_MEMBERS } from '@synclife/contracts/fixtures';
import type { CalendarId, Member, UserId } from '../domain/types';

export interface HouseholdIndex {
  householdId: string;
  /** Contract id of the signed-in user (from the session, not from the UI). */
  actingUserId: string;
  userIds: Record<UserId, string>;
  userSlots: Record<string, UserId>;
  calendarIds: Record<CalendarId, string>;
  calendarSlots: Record<string, CalendarId>;
  members: Record<UserId, Member>;
}

const SLOTS: [UserId, UserId] = ['jamie', 'sam'];

export function buildHouseholdIndex(session: Session, calendars: Calendar[]): HouseholdIndex {
  const userIds = {} as Record<UserId, string>;
  const userSlots: Record<string, UserId> = {};
  const members = {} as Record<UserId, Member>;
  session.members.forEach((m, i) => {
    const slot = SLOTS[i]!;
    userIds[slot] = m.userId;
    userSlots[m.userId] = slot;
    members[slot] = { id: slot, name: m.displayName, initials: m.initials };
  });
  const calendarIds = {} as Record<CalendarId, string>;
  const calendarSlots: Record<string, CalendarId> = {};
  for (const c of calendars) {
    if (c.householdId !== session.householdId) continue;
    const slot: CalendarId | null = c.kind === 'family' ? 'family' : userSlots[c.ownerId] ? (`${userSlots[c.ownerId]}-work` as CalendarId) : null;
    if (!slot) continue;
    calendarIds[slot] = c.id;
    calendarSlots[c.id] = slot;
  }
  return { householdId: session.householdId, actingUserId: session.userId, userIds, userSlots, calendarIds, calendarSlots, members };
}

/** Index for the synthetic household, used before the adapter has answered. */
export function demoHouseholdIndex(actingUserId: string = IDS.jamie): HouseholdIndex {
  return buildHouseholdIndex({ userId: actingUserId, householdId: IDS.household, members: FIXTURE_MEMBERS }, CALENDARS);
}
