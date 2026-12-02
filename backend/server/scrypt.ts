// Password hashing for the server: scrypt from node:crypto (no third-party code).
// Format `scrypt$<N>$<r>$<p>$<salt b64url>$<key b64url>`, 16-byte random salt per
// password, 32-byte key, constant-time comparison. Parameters are stored with
// each hash, so they can be raised later (sign-in rehashes weaker hashes).
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { PasswordHasher } from '@synclife/sync';

export interface ScryptParams {
  /** CPU/memory cost, a power of two. Default 2^17 (OWASP minimum: 128 MiB per hash with r = 8). */
  N: number;
  r: number;
  p: number;
}

export const DEFAULT_SCRYPT: ScryptParams = { N: 2 ** 17, r: 8, p: 1 };

const derive = (password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    // maxmem must exceed 128 * N * r bytes.
    scrypt(password, salt, 32, { N: params.N, r: params.r, p: params.p, maxmem: 256 * params.N * params.r }, (error, key) => (error ? reject(error) : resolve(key)));
  });

export function createScryptHasher(params: ScryptParams = DEFAULT_SCRYPT): PasswordHasher {
  if (!Number.isInteger(Math.log2(params.N)) || params.N < 2 ** 10) throw new Error('scrypt N must be a power of two >= 1024');
  return {
    async hash(password) {
      const salt = randomBytes(16);
      const key = await derive(password, salt, params);
      return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
    },
    async verify(password, stored) {
      const m = /^scrypt\$(\d{4,8})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9_-]{16,64})\$([A-Za-z0-9_-]{43})$/.exec(stored);
      if (!m) return false;
      const stored_ = { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) };
      if (stored_.N > 2 ** 20 || stored_.r > 32 || stored_.p > 16) return false;
      const expected = Buffer.from(m[5]!, 'base64url');
      const actual = await derive(password, Buffer.from(m[4]!, 'base64url'), stored_);
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    },
    needsRehash(stored) {
      const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$/.exec(stored);
      return !m || Number(m[1]) < params.N || Number(m[2]) < params.r || Number(m[3]) < params.p;
    },
  };
}
