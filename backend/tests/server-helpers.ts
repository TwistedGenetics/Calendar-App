// Helpers for the real-HTTP server tests: a server on 127.0.0.1 with a random
// port and a temporary SQLite file (deleted afterwards). Synthetic data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ContractError, Instant } from '@synclife/contracts';
import { FIXTURE_NOW } from '@synclife/contracts/fixtures';
import { createFixtureSeed } from '@synclife/sync';
import type { BackendSeed } from '@synclife/sync';
import { startSyncServer } from '../server/app';
import type { RunningServer, ServerConfig } from '../server/app';
import type { LogEntry } from '../server/handler';

export class ManualClock {
  constructor(private current: Instant = FIXTURE_NOW) {}
  readonly now = (): Instant => this.current;
  advance(ms: number): void {
    this.current = new Date(Date.parse(this.current) + ms).toISOString();
  }
}

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const ORIGIN = 'http://localhost:5173';
/** Fast scrypt for tests only (the server default is N = 2^17). */
export const TEST_SCRYPT = { N: 2 ** 10, r: 8, p: 1 };

export interface TestServer {
  server: RunningServer;
  url: string;
  clock: ManualClock;
  logs: LogEntry[];
  dbPath: string;
  stop(): Promise<void>;
}

export async function startTestServer(options: Partial<Omit<ServerConfig, 'seed'>> & { seed?: BackendSeed | false } = {}): Promise<TestServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'synclife-server-'));
  const dbPath = path.join(dir, 'synclife.db');
  const clock = new ManualClock();
  const logs: LogEntry[] = [];
  const { seed, rateLimits, ...rest } = options;
  const server = await startSyncServer({
    // Generous limits by default: every test request comes from 127.0.0.1. Rate-limit tests pass their own.
    rateLimits: {
      signUpPerIp: { max: 200, windowMs: 60 * MINUTE },
      signInPerIp: { max: 200, windowMs: 15 * MINUTE },
      invitePerIp: { max: 200, windowMs: 15 * MINUTE },
      ...rateLimits,
    },
    dbPath,
    port: 0,
    scrypt: TEST_SCRYPT,
    clock: clock.now,
    allowedOrigins: [ORIGIN],
    log: (e) => logs.push(e),
    heartbeatMs: 60_000,
    ...(seed === false ? {} : { seed: seed ?? createFixtureSeed() }),
    ...rest,
  });
  return {
    server,
    url: server.url,
    clock,
    logs,
    dbPath,
    async stop() {
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface ApiResponse {
  status: number;
  headers: Headers;
  body: { ok: true; value: unknown } | { ok: false; error: ContractError };
}

export async function api(
  url: string,
  verb: string,
  pathname: string,
  options: { token?: string; body?: unknown; rawBody?: string | Uint8Array; headers?: Record<string, string> } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  let body: string | Uint8Array | undefined;
  if (options.rawBody !== undefined) body = options.rawBody;
  else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['content-type'] ??= 'application/json';
  }
  const res = await fetch(`${url}${pathname}`, { method: verb, headers, ...(body !== undefined ? { body: body as BodyInit } : {}) });
  const text = await res.text();
  let parsed: ApiResponse['body'];
  try {
    parsed = JSON.parse(text) as ApiResponse['body'];
  } catch {
    parsed = { ok: false, error: { code: 'unknown', message: `non-JSON response: ${text.slice(0, 100)}` } };
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

export function okValue<T>(r: ApiResponse, label = 'expected ok'): T {
  if (!r.body.ok) assert.fail(`${label}: HTTP ${r.status} ${JSON.stringify(r.body.error)}`);
  assert.equal(r.status, 200, label);
  return r.body.value as T;
}

export function errOf(r: ApiResponse, status: number, code?: string, label = `expected HTTP ${status}`): ContractError {
  if (r.body.ok) assert.fail(`${label}: got ok ${JSON.stringify(r.body.value).slice(0, 200)}`);
  assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body.error)}`);
  if (code) assert.equal(r.body.error.code, code, label);
  return r.body.error;
}

export const uuid = (): string => crypto.randomUUID();
export const op = () => ({ operationId: uuid() });
export const rev = (expectedRevision: number) => ({ operationId: uuid(), expectedRevision });

export async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail(`timed out waiting for: ${label}`);
}

/** Signs up over HTTP; returns the token and user ID. */
export async function signUp(url: string, email: string, displayName: string, password = 'correct horse battery staple', ip?: string): Promise<{ token: string; userId: string }> {
  const r = await api(url, 'POST', '/v1/auth/sign-up', { body: { email, password, displayName }, ...(ip ? { headers: { 'x-forwarded-for': ip } } : {}) });
  const v = okValue<{ token: string; session: { userId: string } }>(r, `sign-up ${displayName}`);
  return { token: v.token, userId: v.session.userId };
}
