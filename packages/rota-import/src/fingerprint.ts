// Source fingerprints: SHA-256 of a normalised form of the source, so the same
// document always produces the same fingerprint on every platform.
//  - OCR input: the text grid in reading order (lines top to bottom, words left to
//    right, NFKC, whitespace collapsed). Confidences and pixel jitter that do not
//    change the reading order do not change the fingerprint.
//  - Image input: the exact file bytes.
// The fingerprint is one-way; it is safe to store with imported events.
import type { OcrDocument } from '@synclife/contracts';
import { sha256Hex, utf8, sha256, toHex } from './sha256';
import { groupLines, lineText, toWords } from './words';

export const FINGERPRINT_PREFIX = 'sha256:';

export function normalisedOcrText(doc: OcrDocument): string {
  const { lines } = groupLines(toWords(doc));
  return lines.map((l) => lineText(l)).join('\n');
}

export function fingerprintOcr(doc: OcrDocument): string {
  return FINGERPRINT_PREFIX + sha256Hex(`synclife-rota-ocr-v1\n${normalisedOcrText(doc)}`);
}

export function fingerprintBytes(kind: 'image' | 'pdf', bytes: Uint8Array): string {
  const prefix = utf8(`synclife-rota-${kind}-v1\n`);
  const all = new Uint8Array(prefix.length + bytes.length);
  all.set(prefix);
  all.set(bytes, prefix.length);
  return FINGERPRINT_PREFIX + toHex(sha256(all));
}
