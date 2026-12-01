// Small, dependency-free helpers shared by the backend simulation and the client.
// Browser-safe: no Node built-ins (the UI may run the in-process backend as its mock).
import { uuidSchema } from '@synclife/contracts';
import type { Uuid } from '@synclife/contracts';

/** Deep copy through JSON, which is also what a network hop does to a payload. */
export function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** Canonical JSON: object keys sorted, undefined members dropped. Used for request fingerprints. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : stableStringify(v))).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

export function isUuid(value: unknown): value is Uuid {
  return typeof value === 'string' && uuidSchema.safeParse(value).success;
}

export function randomUuid(): Uuid {
  return globalThis.crypto.randomUUID();
}

/** 128 bits of randomness as 32 lowercase hex characters. */
export function randomSecret(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const systemClock = (): string => new Date().toISOString();
