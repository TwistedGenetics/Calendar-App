// Test harness: the real reducer and controller against an in-memory mock server,
// without React. Deterministic IDs and a frozen clock.
import { NOW } from './setup';
import { MockServer } from '../../src/adapters/mockRepository';
import { createDemoWorld } from '../../src/data/seed';
import { sequentialUuids } from '../../src/domain/ids';
import type { UserId } from '../../src/domain/types';
import { toInstant } from '../../src/domain/zoned';
import { createController } from '../../src/state/controller';
import { initialState, reducer, type Action, type State } from '../../src/state/store';

export async function createHarness(options: { user?: UserId; now?: Date } = {}) {
  const now = options.now ?? NOW;
  let state: State = initialState(now, '', true);
  const actions: Action[] = [];
  const dispatch = (a: Action) => {
    actions.push(a);
    state = reducer(state, a);
  };
  const controller = createController({
    dispatch,
    getState: () => state,
    now: () => now,
    newId: sequentialUuids('c000'),
    zone: () => 'Europe/London',
    createServer: (at) => new MockServer(createDemoWorld(at), { now: () => toInstant(now) }),
  });
  if (options.user && options.user !== state.currentUser) dispatch({ type: 'setUser', user: options.user });
  await controller.connect(state.currentUser);
  return {
    get state() {
      return state;
    },
    dispatch,
    actions,
    controller,
    commands: controller.commands,
    server: () => controller.server(),
  };
}

/** Content of a view event without identity, for "back as it was" comparisons. */
export const contentOf = (e: { calendarId: string; title: string; start: Date; end: Date; type: string; shiftCode?: string; breakMinutes?: number; location?: string; notes?: string; allDay?: boolean }) =>
  [e.calendarId, e.title, e.type, e.start.toISOString(), e.end.toISOString(), !!e.allDay, e.shiftCode ?? '', e.breakMinutes ?? '', e.location ?? '', e.notes ?? ''].join('|');
