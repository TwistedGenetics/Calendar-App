// Composition: node:sqlite store + shared core + scrypt + Web handler + node:http(s).
// The deployment (local or production; see deployment.ts) is checked before the
// database is opened, and an insecure or inconsistent one throws DeploymentError.
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Instant } from '@synclife/contracts';
import { DEFAULT_DELETED_EVENT_RETENTION_DAYS, DEFAULT_SESSION_POLICY, DELETED_EVENT_RETENTION_BOUNDS, checkSessionPolicy, createSyncCore } from '@synclife/sync';
import type { BackendSeed, SessionPolicy, SyncCore } from '@synclife/sync';
import { DeploymentError, resolveDeployment } from './deployment';
import type { Deployment, DeploymentOptions } from './deployment';
import { createRequestHandler } from './handler';
import type { LogEntry, SyncHandler, TimerApi } from './handler';
import { createNodeServer } from './node-adapter';
import type { NodeServer } from './node-adapter';
import type { RateLimits } from './rate-limit';
import { createScryptHasher, DEFAULT_SCRYPT } from './scrypt';
import type { ScryptHasher, ScryptParams } from './scrypt';
import { openSqliteStore } from './sqlite-store';
import type { SqliteStore } from './sqlite-store';

export interface ServerConfig extends Omit<DeploymentOptions, 'allowedOrigins'> {
  /** SQLite file (created with mode 0600), or ':memory:'. */
  dbPath: string;
  /** 0 = pick a free port. Default 8787. */
  port?: number;
  allowedOrigins?: string[];
  scrypt?: ScryptParams;
  /** Concurrent password hashes and how many may wait (SL-SEC-003). Default 2 and 16. */
  passwordHashing?: { maxConcurrent?: number; maxQueue?: number };
  /** Access-token lifetime override (tests and demos; not bounded). Production uses `sessions`. */
  sessionTtlMinutes?: number;
  /** ADR-020 session policy (lifetimes are an owner decision; out-of-bounds values are refused). */
  sessions?: Partial<SessionPolicy>;
  /** ADR-021 deleted-event retention in days (default 30; 7-365). */
  deletedEventRetentionDays?: number;
  pageSize?: number;
  rateLimits?: Partial<RateLimits>;
  /** Server clock (tests). */
  clock?: () => Instant;
  log?: (entry: LogEntry) => void;
  heartbeatMs?: number;
  maxStreamMs?: number;
  /** Realtime streams, all users together (SL-SEC-004). Default 64. */
  maxStreams?: number;
  slowClientMs?: number;
  coalesceMs?: number;
  /** Stream timers (tests count them). */
  timers?: TimerApi;
  /** Synthetic seed for an empty database (tests and demos only). */
  seed?: BackendSeed;
}

export interface SyncServerApp {
  core: SyncCore;
  store: SqliteStore;
  handler: SyncHandler;
  passwordHasher: ScryptHasher;
  deployment: Deployment;
  close(): void;
}

const sha256 = (input: string): string => createHash('sha256').update(input, 'utf8').digest('hex');

/** Checks the deployment; throws DeploymentError listing every problem. */
export function checkDeployment(config: ServerConfig): Deployment {
  const d = resolveDeployment({ ...config, allowedOrigins: config.allowedOrigins ?? [] });
  if (!d.ok) throw new DeploymentError(d.errors);
  return d.value;
}

/** ADR-020 session policy and ADR-021 retention: checked before anything is opened (fail closed, like the deployment). */
export function checkPolicies(config: Pick<ServerConfig, 'sessions' | 'deletedEventRetentionDays'>): { sessions: SessionPolicy; deletedEventRetentionDays: number } {
  const sessions: SessionPolicy = { ...DEFAULT_SESSION_POLICY, ...config.sessions };
  const problems = checkSessionPolicy(sessions).map((p) => `Session policy: ${p}.`);
  const days = config.deletedEventRetentionDays ?? DEFAULT_DELETED_EVENT_RETENTION_DAYS;
  const [min, max] = DELETED_EVENT_RETENTION_BOUNDS;
  if (!Number.isInteger(days) || days < min || days > max) problems.push(`Deleted-event retention must be a whole number of days from ${min} to ${max} (got ${days}).`);
  if (problems.length > 0) throw new DeploymentError(problems);
  return { sessions, deletedEventRetentionDays: days };
}

export function createSyncServerApp(config: ServerConfig, deployment: Deployment = checkDeployment(config)): SyncServerApp {
  const log = config.log ?? (() => undefined);
  checkPolicies(config);
  const store = openSqliteStore(config.dbPath);
  const clock = config.clock ?? (() => new Date().toISOString());
  const empty = Number((store.db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n) === 0;
  const passwordHasher = createScryptHasher(config.scrypt ?? DEFAULT_SCRYPT, {
    ...config.passwordHashing,
    // A reason code only: never the record, the account or anything secret.
    onInvalidRecord: (reason) => log({ event: 'invalid_password_record', reason }),
  });
  const core = createSyncCore({
    store,
    clock,
    sha256,
    passwordHasher,
    ...(config.sessionTtlMinutes !== undefined ? { sessionTtlMinutes: config.sessionTtlMinutes } : {}),
    ...(config.sessions ? { sessions: config.sessions } : {}),
    ...(config.deletedEventRetentionDays !== undefined ? { deletedEventRetentionDays: config.deletedEventRetentionDays } : {}),
    ...(config.pageSize !== undefined ? { pageSize: config.pageSize } : {}),
    ...(config.seed && empty ? { seed: config.seed } : {}),
  });
  const handler = createRequestHandler({
    core,
    sha256,
    now: () => Date.parse(clock()),
    allowedOrigins: deployment.allowedOrigins,
    hsts: deployment.hsts,
    requireHttps: deployment.requireHttps,
    ...(config.rateLimits ? { rateLimits: config.rateLimits } : {}),
    log,
    ...(config.heartbeatMs !== undefined ? { heartbeatMs: config.heartbeatMs } : {}),
    ...(config.maxStreamMs !== undefined ? { maxStreamMs: config.maxStreamMs } : {}),
    ...(config.maxStreams !== undefined ? { maxStreams: config.maxStreams } : {}),
    ...(config.slowClientMs !== undefined ? { slowClientMs: config.slowClientMs } : {}),
    ...(config.coalesceMs !== undefined ? { coalesceMs: config.coalesceMs } : {}),
    ...(config.timers ? { timers: config.timers } : {}),
  });
  return {
    core,
    store,
    handler,
    passwordHasher,
    deployment,
    close() {
      handler.closeStreams();
      store.close();
    },
  };
}

export interface RunningServer extends SyncServerApp {
  url: string;
  port: number;
  server: NodeServer;
  stop(): Promise<void>;
}

/** Starts the server. Refuses an insecure or inconsistent deployment before touching the database. */
export async function startSyncServer(config: ServerConfig): Promise<RunningServer> {
  const deployment = checkDeployment(config);
  const app = createSyncServerApp(config, deployment);
  const server = createNodeServer(app.handler, { trustedProxies: deployment.trustedProxies, tls: deployment.tls });
  const host = deployment.host;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port ?? 8787, host, () => resolve());
    });
  } catch (e) {
    app.close();
    throw e;
  }
  const housekeeping = () => {
    try {
      app.core.maintenance();
    } catch {
      // housekeeping must never take the server down
    }
  };
  // At start too, so retention (ADR-021) and expired sessions are enforced right after a restart.
  housekeeping();
  const maintenance = setInterval(housekeeping, 60 * 60_000);
  maintenance.unref();
  const port = (server.address() as AddressInfo).port;
  const shownHost = host.includes(':') ? `[${host}]` : host;
  return {
    ...app,
    server,
    url: `${deployment.tls ? 'https' : 'http'}://${shownHost}:${port}`,
    port,
    async stop() {
      clearInterval(maintenance);
      app.handler.closeStreams();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      app.store.close();
    },
  };
}
