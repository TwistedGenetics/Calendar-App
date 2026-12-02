// Password hashing for the server: scrypt from node:crypto (no third-party code).
// Format `scrypt$<N>$<r>$<p>$<salt b64url>$<key b64url>`, 16-byte random salt per
// password, 32-byte key, constant-time comparison. Parameters are stored with
// each hash, so they can be raised later (sign-in rehashes weaker hashes).
//
// SL-SEC-003:
//  - at most `maxConcurrent` derivations run at once and at most `maxQueue` wait;
//    beyond that the call fails at once with ServerBusyError (503 server_busy);
//  - passwords longer than MAX_PASSWORD_BYTES (UTF-8) are never hashed;
//  - stored records are parsed strictly and their parameters bounded (N a power of
//    two in range, r, p, memory, key and salt lengths). A corrupt or out-of-range
//    record fails verification (false) without hashing, never throws, and is
//    reported through `onInvalidRecord` with a reason code only (no hash, salt,
//    password or account in it).
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { PasswordHasher } from '@synclife/sync';
import { createWorkLimiter, isServerBusy } from './work-limiter';
import type { WorkLimiterStats } from './work-limiter';

export interface ScryptParams {
  /** CPU/memory cost, a power of two. Default 2^17 (OWASP minimum: 128 MiB per hash with r = 8). */
  N: number;
  r: number;
  p: number;
}

export const DEFAULT_SCRYPT: ScryptParams = { N: 2 ** 17, r: 8, p: 1 };

/** Accepted parameter ranges, for new hashes and for stored records. */
export const SCRYPT_LIMITS = {
  minN: 2 ** 10,
  maxN: 2 ** 20,
  maxR: 32,
  maxP: 16,
  /** 128 * N * r bytes per derivation. */
  maxMemoryBytes: 256 * 1024 * 1024,
  /** p * N * r: about four times the default work. */
  maxWork: 2 ** 22,
  keyBytes: 32,
  minSaltBytes: 16,
  maxSaltBytes: 64,
} as const;

/** 256 characters of up to 4 UTF-8 bytes each (the core's MAX_PASSWORD_LENGTH). */
export const MAX_PASSWORD_BYTES = 1024;

export interface ScryptHasherOptions {
  /** Concurrent derivations. Default 2 (256 MiB at the default cost). */
  maxConcurrent?: number;
  /** Derivations allowed to wait. Default 16. */
  maxQueue?: number;
  /** Told when a stored record is unusable: a reason code only. */
  onInvalidRecord?: (reason: InvalidRecordReason) => void;
}

export type InvalidRecordReason = 'malformed' | 'unsupported_parameters' | 'bad_salt' | 'bad_key' | 'derivation_failed';

export interface ScryptHasher extends PasswordHasher {
  stats(): WorkLimiterStats & { derivations: number };
}

/** Why `params` are unacceptable, or null. */
export function checkScryptParams(params: ScryptParams): string | null {
  const { N, r, p } = params;
  if (![N, r, p].every((x) => Number.isSafeInteger(x) && x > 0)) return 'N, r and p must be positive integers';
  if ((N & (N - 1)) !== 0 || N < SCRYPT_LIMITS.minN || N > SCRYPT_LIMITS.maxN) return `N must be a power of two from ${SCRYPT_LIMITS.minN} to ${SCRYPT_LIMITS.maxN}`;
  if (r > SCRYPT_LIMITS.maxR) return `r must be at most ${SCRYPT_LIMITS.maxR}`;
  if (p > SCRYPT_LIMITS.maxP) return `p must be at most ${SCRYPT_LIMITS.maxP}`;
  if (128 * N * r > SCRYPT_LIMITS.maxMemoryBytes) return 'N * r needs too much memory';
  if (p * N * r > SCRYPT_LIMITS.maxWork) return 'p * N * r is too much work';
  return null;
}

type Parsed = { ok: true; params: ScryptParams; salt: Buffer; key: Buffer } | { ok: false; reason: InvalidRecordReason };

const B64URL = /^[A-Za-z0-9_-]{1,128}$/;
const decimal = (text: string): number | null => (/^[1-9]\d{0,9}$/.test(text) ? Number(text) : null);

/** Strict parse of a stored record. Never throws. */
export function parseScryptRecord(stored: unknown): Parsed {
  if (typeof stored !== 'string' || stored.length > 400) return { ok: false, reason: 'malformed' };
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return { ok: false, reason: 'malformed' };
  const [, n, r, p, salt64, key64] = parts as [string, string, string, string, string, string];
  const params = { N: decimal(n), r: decimal(r), p: decimal(p) };
  if (params.N === null || params.r === null || params.p === null) return { ok: false, reason: 'malformed' };
  if (checkScryptParams(params as ScryptParams) !== null) return { ok: false, reason: 'unsupported_parameters' };
  if (!B64URL.test(salt64)) return { ok: false, reason: 'bad_salt' };
  const salt = Buffer.from(salt64, 'base64url');
  if (salt.toString('base64url') !== salt64 || salt.length < SCRYPT_LIMITS.minSaltBytes || salt.length > SCRYPT_LIMITS.maxSaltBytes) return { ok: false, reason: 'bad_salt' };
  if (!B64URL.test(key64)) return { ok: false, reason: 'bad_key' };
  const key = Buffer.from(key64, 'base64url');
  if (key.toString('base64url') !== key64 || key.length !== SCRYPT_LIMITS.keyBytes) return { ok: false, reason: 'bad_key' };
  return { ok: true, params: params as ScryptParams, salt, key };
}

const derive = (password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    // maxmem must exceed 128 * N * r bytes.
    scrypt(password, salt, SCRYPT_LIMITS.keyBytes, { N: params.N, r: params.r, p: params.p, maxmem: 256 * params.N * params.r }, (error, key) => (error ? reject(error) : resolve(key)));
  });

export function createScryptHasher(params: ScryptParams = DEFAULT_SCRYPT, options: ScryptHasherOptions = {}): ScryptHasher {
  const problem = checkScryptParams(params);
  if (problem) throw new Error(`scrypt parameters: ${problem}`);
  const limiter = createWorkLimiter({ maxConcurrent: options.maxConcurrent ?? 2, maxQueue: options.maxQueue ?? 16 });
  const invalid = options.onInvalidRecord ?? (() => undefined);
  let derivations = 0;
  const bounded = (password: string, salt: Buffer, p: ScryptParams) =>
    limiter.run(() => {
      derivations += 1;
      return derive(password, salt, p);
    });
  const tooLong = (password: unknown) => typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES;

  return {
    async hash(password) {
      if (tooLong(password)) throw new Error('Password is too long to hash');
      const salt = randomBytes(16);
      const key = await bounded(password, salt, params);
      return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
    },
    async verify(password, stored) {
      if (tooLong(password)) return false;
      const record = parseScryptRecord(stored);
      if (!record.ok) {
        invalid(record.reason);
        return false;
      }
      let actual: Buffer;
      try {
        actual = await bounded(password, record.salt, record.params);
      } catch (e) {
        if (isServerBusy(e)) throw e;
        invalid('derivation_failed');
        return false;
      }
      return actual.length === record.key.length && timingSafeEqual(actual, record.key);
    },
    needsRehash(stored) {
      const record = parseScryptRecord(stored);
      return !record.ok || record.params.N < params.N || record.params.r < params.r || record.params.p < params.p;
    },
    stats: () => ({ ...limiter.stats(), derivations }),
  };
}
