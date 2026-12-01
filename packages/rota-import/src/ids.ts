// Identifier helpers. Batch IDs are random (one per extraction) so two imports of
// the same document never collide in idempotency caches. Everything derived from a
// batch (draft IDs, event IDs, the inverse batch) is deterministic so that a retried
// approval produces exactly the same operations.
import { sha256 } from './sha256';

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function format(bytes: Uint8Array): string {
  const h = hex(bytes);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Deterministic, name-based UUID (RFC 9562 version 8, SHA-256 of the seed). */
export function uuidFromSeed(seed: string): string {
  const bytes = sha256(new TextEncoder().encode(seed)).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return format(bytes);
}

/** Random version 4 UUID using Web Crypto (available in browsers, WebViews and Node 22). */
export function randomUuid(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  if (!c || typeof c.getRandomValues !== 'function') throw new Error('No cryptographic random source available');
  const bytes = c.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return format(bytes);
}
