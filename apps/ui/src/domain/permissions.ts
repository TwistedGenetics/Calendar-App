// Client-side permission helpers used ONLY to shape the prototype UI.
// Real enforcement belongs in database row-level policies and server operations
// (Phase 3). Never treat these checks as a security boundary.
import type { CalendarDef, UserId } from './types';

export type AccessLevel = 'owner' | 'editor' | 'viewer';

export function accessFor(calendar: CalendarDef, user: UserId): AccessLevel {
  if (calendar.kind === 'family') return 'editor';
  return calendar.ownerId === user ? 'owner' : 'viewer';
}

export function canWriteEvents(calendar: CalendarDef, user: UserId): boolean {
  return accessFor(calendar, user) !== 'viewer';
}

/** Rota imports may only target the importing user's own work calendar. */
export function canImportRota(calendar: CalendarDef, user: UserId): boolean {
  return calendar.kind === 'work' && calendar.ownerId === user;
}

/** Calendar settings (name) can be changed by the owner; family by either partner. */
export function canManageCalendar(calendar: CalendarDef, user: UserId): boolean {
  return calendar.kind === 'family' || calendar.ownerId === user;
}

export function accessLabel(level: AccessLevel): string {
  switch (level) {
    case 'owner':
      return 'Owner';
    case 'editor':
      return 'Can edit';
    case 'viewer':
      return 'View only';
  }
}
