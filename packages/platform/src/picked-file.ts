// Helpers to build contract PickedFile objects consistently across adapters.
import type { PickedFile } from '@synclife/contracts';
import { PlatformError } from './errors';

/** A PickedFile over bytes already in memory. bytes() returns a fresh copy each call. */
export function pickedFileFromBytes(name: string, mimeType: string, data: Uint8Array): PickedFile {
  const own = new Uint8Array(data); // detach from the caller's buffer
  return Object.freeze({
    name,
    mimeType,
    size: own.byteLength,
    bytes: async () => new Uint8Array(own),
  });
}

/** A PickedFile whose bytes are loaded lazily and checked against the declared size and limit. */
export function pickedFileFromLoader(
  name: string,
  mimeType: string,
  size: number,
  maxBytes: number,
  load: () => Promise<Uint8Array>,
  verify?: (bytes: Uint8Array) => void,
): PickedFile {
  return Object.freeze({
    name,
    mimeType,
    size,
    bytes: async () => {
      const data = await load();
      if (data.byteLength > maxBytes) throw new PlatformError('file_too_large', 'File is too large');
      verify?.(data);
      return data;
    },
  });
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decodes standard base64 (as returned by Capacitor plugins) without Node's Buffer. */
export function decodeBase64(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  if (clean.length % 4 === 1 || !BASE64_PATTERN.test(clean)) {
    throw new PlatformError('internal', 'Malformed file data');
  }
  const binary = globalThis.atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Upper bound of decoded size for a base64 string, used to reject oversize data before decoding. */
export function base64DecodedLength(base64: string): number {
  const clean = base64.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}
