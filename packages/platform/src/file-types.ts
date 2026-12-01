// File type rules shared by every adapter: which accept filters are supported,
// how they map to extensions (for native dialogs) and MIME types (for pickers),
// and a light content sniff so a renamed file cannot pass as an image or PDF.
import { PlatformError } from './errors';

/** Default largest file a picker will hand to the app (25 MiB). */
export const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_ACCEPT_ENTRIES = 20;

/** Supported concrete types and their extensions (first extension is canonical). */
export const SUPPORTED_FILE_TYPES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/heic': ['heic'],
  'image/heif': ['heif'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'application/pdf': ['pdf'],
  'text/csv': ['csv'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
});

const MIME_PATTERN = /^[a-z]+\/(?:\*|[a-z0-9][a-z0-9.+-]*)$/;
const EXTENSION_PATTERN = /^\.[a-z0-9]{1,10}$/;

export interface AcceptRule {
  /** Concrete MIME types this rule admits. */
  mimeTypes: string[];
}

function mimeForExtension(ext: string): string | undefined {
  for (const [mime, exts] of Object.entries(SUPPORTED_FILE_TYPES)) {
    if (exts.includes(ext)) return mime;
  }
  return undefined;
}

/**
 * Validates accept filters (MIME types such as "image/*" or "application/pdf",
 * or extensions such as ".pdf") and expands them to the concrete supported MIME
 * types. Unknown or malformed entries are rejected, never passed through.
 */
export function normalizeAccept(accept: unknown): string[] {
  if (!Array.isArray(accept) || accept.length === 0 || accept.length > MAX_ACCEPT_ENTRIES) {
    throw new PlatformError('invalid_argument', 'accept must list between 1 and 20 file types');
  }
  const out = new Set<string>();
  for (const raw of accept) {
    if (typeof raw !== 'string') throw new PlatformError('invalid_argument', 'accept entries must be strings');
    const entry = raw.trim().toLowerCase();
    if (EXTENSION_PATTERN.test(entry)) {
      const mime = mimeForExtension(entry.slice(1));
      if (!mime) throw new PlatformError('unsupported_type', 'Unsupported file extension in accept');
      out.add(mime);
    } else if (MIME_PATTERN.test(entry)) {
      if (entry.endsWith('/*')) {
        const prefix = entry.slice(0, -1);
        const matches = Object.keys(SUPPORTED_FILE_TYPES).filter((m) => m.startsWith(prefix));
        if (matches.length === 0) throw new PlatformError('unsupported_type', 'Unsupported file type in accept');
        matches.forEach((m) => out.add(m));
      } else {
        if (!(entry in SUPPORTED_FILE_TYPES)) throw new PlatformError('unsupported_type', 'Unsupported file type in accept');
        out.add(entry);
      }
    } else {
      throw new PlatformError('invalid_argument', 'Malformed accept entry');
    }
  }
  return [...out].sort();
}

/** Extensions (without dots) for a set of concrete MIME types, e.g. for an Electron dialog filter. */
export function extensionsForMimeTypes(mimeTypes: readonly string[]): string[] {
  const out = new Set<string>();
  for (const mime of mimeTypes) for (const ext of SUPPORTED_FILE_TYPES[mime] ?? []) out.add(ext);
  return [...out].sort();
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** MIME type implied by a file name's extension, if supported. */
export function mimeTypeForFileName(name: string): string | undefined {
  return mimeForExtension(extensionOf(name));
}

/**
 * Resolves the effective MIME type of a picked file and checks it against the
 * accepted types. A reported MIME type and the extension must agree when both
 * are known, so "photo.pdf" reported as image/png is rejected.
 */
export function resolveAcceptedMimeType(name: string, reportedMime: string, acceptedMimeTypes: readonly string[]): string {
  const fromName = mimeTypeForFileName(name);
  const reported = reportedMime.trim().toLowerCase();
  const fromReport = reported in SUPPORTED_FILE_TYPES ? reported : undefined;
  if (fromName && fromReport && fromName !== fromReport) {
    throw new PlatformError('unsupported_type', 'File type does not match its extension');
  }
  const mime = fromReport ?? fromName;
  if (!mime || !acceptedMimeTypes.includes(mime)) {
    throw new PlatformError('unsupported_type', 'This file type is not supported here');
  }
  return mime;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((b, i) => bytes[offset + i] === b);
}

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/**
 * Identifies binary formats from their leading bytes. Returns undefined for
 * unknown content and for text formats (CSV), which have no signature.
 */
export function sniffMimeType(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, ascii('%PDF-'))) return 'application/pdf';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return 'application/zip';
  if (startsWith(bytes, ascii('ftyp'), 4)) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (['mif1', 'msf1'].includes(brand)) return 'image/heif';
  }
  return undefined;
}

/**
 * Checks file content against its declared type for binary formats.
 * HEIC/HEIF share containers, and XLSX is a zip, so those are compared loosely.
 */
export function contentMatchesMimeType(bytes: Uint8Array, mime: string): boolean {
  if (mime === 'text/csv') return true;
  const sniffed = sniffMimeType(bytes);
  if (!sniffed) return false;
  if (mime === 'image/heic' || mime === 'image/heif') return sniffed === 'image/heic' || sniffed === 'image/heif';
  if (mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return sniffed === 'application/zip';
  return sniffed === mime;
}

/** Strips any path, control characters and excess length from a display file name. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const limited = cleaned.length > 200 ? cleaned.slice(cleaned.length - 200) : cleaned;
  return limited || 'file';
}
