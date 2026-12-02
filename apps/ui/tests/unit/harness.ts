// Test harness: the real reducer and controller on the REAL sync stack
// (@synclife/sync in-process backend + sync client through the demo connection),
// without React. Deterministic IDs and a frozen clock.
import { ok } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';
import type { AppConnection, ConnectionConfig } from '../../src/services/connection';
import { NOW } from './setup';
import { sequentialUuids } from '../../src/domain/ids';
import type { UserId } from '../../src/domain/types';
import { createController, type ControllerDeps } from '../../src/state/controller';
import { initialState, reducer, type Action, type State } from '../../src/state/store';
import { createDemoConnection, type DemoConnection } from '../../src/services/demoConnection';

export async function createHarness(
  options: {
    user?: UserId;
    now?: Date;
    createConnection?: ControllerDeps['createConnection'];
    /** Builds "Household server" connections (the demo is built by the harness). */
    server?: (config: ConnectionConfig) => Result<AppConnection>;
    imageDecoder?: ControllerDeps['imageDecoder'];
    imagePreparer?: ControllerDeps['imagePreparer'];
    /** A clock the test can move (defaults to the fixed `now`). */
    clock?: () => Date;
    platform?: ControllerDeps['platform'];
    /** Start with this connection (default: the demo). */
    startWith?: ConnectionConfig;
  } = {},
) {
  const now = options.now ?? NOW;
  let state: State = initialState(now, '', true);
  const actions: Action[] = [];
  const dispatch = (a: Action) => {
    actions.push(a);
    state = reducer(state, a);
  };
  let demo: DemoConnection | null = null;
  const demoIds = sequentialUuids('d000');
  const controller = createController({
    dispatch,
    getState: () => state,
    now: options.clock ?? (() => now),
    newId: sequentialUuids('c000'),
    zone: () => 'Europe/London',
    ...(options.imageDecoder !== undefined ? { imageDecoder: options.imageDecoder } : {}),
    ...(options.imagePreparer !== undefined ? { imagePreparer: options.imagePreparer } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    createConnection:
      options.createConnection ??
      ((config) => {
        if (config.mode !== 'demo') {
          if (options.server) return options.server(config);
          return { ok: false, error: { code: 'unknown', message: 'Household servers are not available in this build yet.', reason: 'unsupported' } };
        }
        demo = createDemoConnection({ now: () => now, newId: demoIds });
        return ok(demo);
      }),
  });
  await controller.start(options.startWith ?? { mode: 'demo' }, options.user ?? 'jamie');
  return {
    get state() {
      return state;
    },
    dispatch,
    actions,
    controller,
    commands: controller.commands,
    /** The in-process server of the current demo connection (inspection bypasses authorisation). */
    backend: () => demo!.backend,
    demo: () => demo!,
    idle: () => controller.repo()?.whenIdle() ?? Promise.resolve(),
  };
}

/** Content of a view event without identity, for "back as it was" comparisons. */
export const contentOf = (e: { calendarId: string; title: string; start: Date; end: Date; type: string; shiftCode?: string; breakMinutes?: number; location?: string; notes?: string; allDay?: boolean }) =>
  [e.calendarId, e.title, e.type, e.start.toISOString(), e.end.toISOString(), !!e.allDay, e.shiftCode ?? '', e.breakMinutes ?? '', e.location ?? '', e.notes ?? ''].join('|');
