// Client-generated identifiers (event IDs, operation IDs, batch IDs). Version 4
// UUIDs; uses crypto.randomUUID where available (secure contexts) and falls back
// to crypto.getRandomValues, which also works from file:// and older WebViews.
export function randomUuid(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Deterministic generator for tests: 00000000-0000-4000-b000-000000000001, ...002, ... */
export function sequentialUuids(prefix = 'b000'): () => string {
  let n = 0;
  return () => `00000000-0000-4000-${prefix}-${(++n).toString(16).padStart(12, '0')}`;
}

/** Stable, non-cryptographic fingerprint (FNV-1a, 64-bit as two 32-bit halves) for source documents. */
export function fingerprint(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return `fp-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}
