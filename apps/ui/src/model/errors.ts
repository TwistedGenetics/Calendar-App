// User-facing wording for typed repository errors. Messages are safe to show and
// never include tokens or rota content (contract: ContractError.message).
import type { CalendarEvent, ContractError } from '@synclife/contracts';
import type { HouseholdIndex } from './household';

export type ErrorContext = 'save' | 'delete' | 'import' | 'undo' | 'rename' | 'restore' | 'resolve' | 'load';

const NOTHING: Record<ErrorContext, string> = {
  save: 'Nothing was saved.',
  delete: 'Nothing was deleted.',
  import: 'Nothing was imported.',
  undo: 'Nothing was undone.',
  rename: 'The name was not changed.',
  restore: 'Nothing was restored.',
  resolve: 'Nothing was changed.',
  load: '',
};

/**
 * `connection`: when a household server could not be used, the plain reason (for example
 * "Can’t reach calendar.example.org. Check the address or try again later."), so an
 * unreachable server is never reported as "You’re offline" (ISS-032).
 */
export function describeError(error: ContractError, context: ErrorContext, index?: HouseholdIndex, connection?: string | null): string {
  const tail = NOTHING[context] ? ` ${NOTHING[context]}` : '';
  if (connection && (error.code === 'offline' || error.code === 'unknown')) return `${connection}${tail}`;
  switch (error.code) {
    case 'unauthorized':
      return `You don’t have permission to do that.${tail}`;
    case 'invalid': {
      const first = error.issues?.[0]?.message ?? error.message;
      return `Some details need fixing: ${first.replace(/\.$/, '')}.${tail}`;
    }
    case 'conflict': {
      const current = error.current as CalendarEvent | undefined;
      const slot = current && index ? index.userSlots[current.updatedBy] : undefined;
      const by = slot && current!.updatedBy !== index!.actingUserId ? `${index!.members[slot].name} ` : 'Someone ';
      return context === 'import' || context === 'undo'
        ? `Your calendar changed while you were working on this, so it can’t be applied safely.${tail}`
        : `${by}changed this since you opened it. Choose which version to keep.`;
    }
    case 'offline':
      return context === 'import' || context === 'undo'
        ? `You’re offline. Rota imports need a connection.${tail}`
        : `You’re offline.${tail} Try again when you’re back online.`;
    case 'not_found':
      return `This no longer exists. It may have been deleted.${tail}`;
    case 'unknown':
    default:
      return `Something went wrong.${tail} Try again.`;
  }
}
