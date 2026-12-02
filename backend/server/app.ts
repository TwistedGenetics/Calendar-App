// Composition: node:sqlite store + shared core + scrypt + Web handler + node:http.
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Instant } from '@synclife/contracts';
import { createSyncCore } from '@synclife/sync';
import type { BackendSeed, SyncCore } from '@synclife/sync';
import { createRequestHandler } from './handler';
import type { LogEntry, SyncHandler } from './handler';
import { createNodeServer } from './node-adapter';
import type { RateLimits } from './rate-limit';
import { createScryptHasher, DEFAULT_SCRYPT } from './scrypt';
import type { ScryptParams } from './scrypt';
import { openSqliteStore } from './sqlite-store';
import type { SqliteStore } from './sqlite-store';

export interface ServerConfig {
  /** SQLite file (created with mode 0600), or ':memory:'. */
  dbPath: string;
  /** Default 127.0.0.1 (this machine only). Use 0.0.0.0 only behind TLS or on a trusted home network. */
  host?: string;
  /** 0 = pick a free port. Default 8787. */
  port?: number;
  allowedOrigins?: string[];
  trustProxy?: boolean;
  hsts?: boolean;
  scrypt?: ScryptParams;
  sessionTtlMinutes?: number;
  pageSize?: number;
  rateLimits?: Partial<RateLimits>;
  /** Server clock (tests). */
  clock?: () => Instant;
  log?: (entry: LogEntry) => void;
  heartbeatMs?: number;
  maxStreamMs?: number;
  /** Synthetic seed for an empty database (tests and demos only). */
  seed?: BackendSeed;
}

export interface SyncServerApp {
  core: SyncCore;
  store: SqliteStore;
  handler: SyncHandler;
  close(): void;
}

const sha256 = (input: string): string => createHash('sha256').update(input, 'utf8').digest('hex');

export function createSyncServerApp(config: ServerConfig): SyncServerApp {
  const store = openSqliteStore(config.dbPath);
  const clock = config.clock ?? (() => new Date().toISOString());
  const empty = Number((store.db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n) === 0;
  const core = createSyncCore({
    store,
    clock,
    sha256,
    passwordHasher: createScryptHasher(config.scrypt ?? DEFAULT_SCRYPT),
    ...(config.sessionTtlMinutes !== undefined ? { sessionTtlMinutes: config.sessionTtlMinutes } : {}),
    ...(config.pageSize !== undefined ? { pageSize: config.pageSize } : {}),
    ...(config.seed && empty ? { seed: config.seed } : {}),
  });
  const handler = createRequestHandler({
    core,
    sha256,
    now: () => Date.parse(clock()),
    ...(config.allowedOrigins ? { allowedOrigins: config.allowedOrigins } : {}),
    ...(config.hsts !== undefined ? { hsts: config.hsts } : {}),
    ...(config.rateLimits ? { rateLimits: config.rateLimits } : {}),
    ...(config.log ? { log: config.log } : {}),
    ...(config.heartbeatMs !== undefined ? { heartbeatMs: config.heartbeatMs } : {}),
    ...(config.maxStreamMs !== undefined ? { maxStreamMs: config.maxStreamMs } : {}),
  });
  return {
    core,
    store,
    handler,
    close() {
      handler.closeStreams();
      store.close();
    },
  };
}

export interface RunningServer extends SyncServerApp {
  url: string;
  port: number;
  stop(): Promise<void>;
}

/** Starts the HTTP server. Binds to 127.0.0.1 unless told otherwise. */
export async function startSyncServer(config: ServerConfig): Promise<RunningServer> {
  const app = createSyncServerApp(config);
  const server = createNodeServer(app.handler, { ...(config.trustProxy !== undefined ? { trustProxy: config.trustProxy } : {}) });
  const host = config.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port ?? 8787, host, () => resolve());
  });
  const maintenance = setInterval(() => {
    try {
      app.core.maintenance();
    } catch {
      // housekeeping must never take the server down
    }
  }, 60 * 60_000);
  maintenance.unref();
  const port = (server.address() as AddressInfo).port;
  const shownHost = host.includes(':') ? `[${host}]` : host;
  return {
    ...app,
    url: `http://${shownHost}:${port}`,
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
