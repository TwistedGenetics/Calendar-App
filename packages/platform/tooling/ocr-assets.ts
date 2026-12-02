// Build-time (Node) helper shared by the PWA build (apps/web/scripts/build.ts) and
// the desktop build (apps/desktop/scripts/build.mjs): produces the on-device OCR
// folder a shell serves from its own origin (ADR-014, ISS-028).
//
//   ocr/rota-ocr-worker.js            classic worker, bundled from @synclife/rota-import
//   ocr/tesseract-core-simd-lstm.js   vendored core (SIMD build only, see below)
//   ocr/tesseract-core-simd-lstm.wasm
//   ocr/eng.traineddata               language model (tessdata_fast)
//   ocr/THIRD-PARTY-NOTICES.txt, ocr/LICENSE-tesseract.js-core.txt, ocr/eng.traineddata.COPYRIGHT.txt
//
// Every vendored file is read once, its SHA-256 checked against the pinned
// manifest (rota-import's verifyVendor plus a re-hash of exactly the bytes written),
// and only then written. The page learns that OCR is present from a meta tag
// (formatOcrMeta) because the UI bundle is identical in every shell.
//
// Only the SIMD build ships: every runtime that can run the UI bundle supports
// WebAssembly SIMD (the UI targets Chrome 111 / Safari 16.4; SIMD needs Chrome 91,
// Safari 16.4, Firefox 89; Electron 45 is Chromium 142). The baseline build would add
// 2.9 MB that no supported browser loads; a browser without SIMD (or with WebAssembly
// disabled, e.g. Lockdown Mode) gets no engine and the UI explains it cannot read photos.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { bundleWorker, verifyVendor, VENDOR } from '../../rota-import/scripts/bundle-worker';
import { VENDORED_TESSERACT, vendoredCoreFiles } from '../../rota-import/src/engines/vendor-manifest';
import { formatOcrMeta, OCR_LANG_FILE, OCR_META_NAME, OCR_WORKER_FILE, type OcrCoreBuild } from '../src/ocr';

/** Folder name under the app root; the meta tag's path is "./<this>/". */
export const OCR_DIR = 'ocr';
export const DEFAULT_OCR_BUILDS: readonly OcrCoreBuild[] = ['simd'];

/** Licence texts shipped next to the files (Apache-2.0 section 4), pinned like the code. */
const LICENCE_FILES: Readonly<Record<string, { source: string; sha256: string }>> = {
  'LICENSE-tesseract.js-core.txt': { source: 'LICENSE', sha256: 'c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08' },
  'eng.traineddata.COPYRIGHT.txt': { source: 'eng.traineddata.COPYRIGHT', sha256: '33fb8161898e34fcf5c6b8585d6be97642d7e8f34a922e783c6c5c970d0b09ad' },
};

export interface OcrAsset {
  /** File name inside the OCR folder. */
  file: string;
  bytes: Uint8Array;
  sha256: string;
  /** Subresource-integrity form ("sha256-<base64>"). */
  integrity: string;
  contentType: string;
  /** True for files the engine loads; false for licence texts. */
  runtime: boolean;
}

export interface OcrBundle {
  builds: OcrCoreBuild[];
  assets: OcrAsset[];
  /** Content of <meta name="synclife-ocr">. */
  meta: string;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const integrity = (bytes: Uint8Array) => `sha256-${createHash('sha256').update(bytes).digest('base64')}`;

export function contentTypeFor(file: string): string {
  if (file.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (file.endsWith('.wasm')) return 'application/wasm';
  if (file.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

function asset(file: string, bytes: Uint8Array, runtime: boolean): OcrAsset {
  return { file, bytes, sha256: sha256(bytes), integrity: integrity(bytes), contentType: contentTypeFor(file), runtime };
}

async function pinned(name: string, expected: string | undefined): Promise<Uint8Array> {
  const bytes = new Uint8Array(await readFile(path.join(VENDOR, name)));
  if (!expected || sha256(bytes) !== expected) throw new Error(`OCR asset ${name}: SHA-256 does not match the pinned value`);
  return bytes;
}

function notices(builds: readonly OcrCoreBuild[]): string {
  const v = VENDORED_TESSERACT;
  return [
    'SYNC LIFE on-device text recognition: third-party components in this folder',
    '',
    `${v.package} ${v.version} (${v.licence}), ${v.source} at commit ${v.commit}`,
    `  files: ${builds.flatMap((b) => Object.values(vendoredCoreFiles(b === 'simd'))).join(', ')}`,
    '  licence text: LICENSE-tesseract.js-core.txt',
    '  compiled in (permissive): Tesseract (Apache-2.0), Leptonica, libpng, zlib, libjpeg, libtiff, libwebp, giflib, openlibm',
    `${v.languageData.name}: ${v.languageData.source} (${v.languageData.licence})`,
    '  copyright: eng.traineddata.COPYRIGHT.txt',
    `${OCR_WORKER_FILE}: SYNC LIFE's own worker (packages/rota-import/src/engines), bundled at build time`,
    '',
    'Everything here runs on this device. Nothing is downloaded from anywhere else.',
    '',
  ].join('\n');
}

/** Verifies the vendored files and builds the OCR folder's contents in memory. */
export async function buildOcrBundle(builds: readonly OcrCoreBuild[] = DEFAULT_OCR_BUILDS): Promise<OcrBundle> {
  if (builds.length === 0) throw new Error('At least one OCR core build is needed');
  await verifyVendor();
  const assets: OcrAsset[] = [asset(OCR_WORKER_FILE, new TextEncoder().encode(await bundleWorker()), true)];
  for (const build of builds) {
    const core = vendoredCoreFiles(build === 'simd');
    for (const name of [core.script, core.wasm]) assets.push(asset(name, await pinned(name, VENDORED_TESSERACT.files[name]), true));
  }
  assets.push(asset(OCR_LANG_FILE, await pinned(OCR_LANG_FILE, VENDORED_TESSERACT.files[OCR_LANG_FILE]), true));
  for (const [file, { source, sha256: expected }] of Object.entries(LICENCE_FILES)) assets.push(asset(file, await pinned(source, expected), false));
  assets.push(asset('THIRD-PARTY-NOTICES.txt', new TextEncoder().encode(notices(builds)), false));
  return { builds: [...builds], assets, meta: formatOcrMeta({ path: `./${OCR_DIR}/`, builds: [...builds] }) };
}

/** Writes the bundle to <appRoot>/ocr/ and returns the written paths. */
export async function writeOcrBundle(appRoot: string, bundle: OcrBundle): Promise<string[]> {
  const dir = path.join(appRoot, OCR_DIR);
  await mkdir(dir, { recursive: true });
  const written: string[] = [];
  for (const a of bundle.assets) {
    const target = path.join(dir, a.file);
    await writeFile(target, a.bytes);
    written.push(target);
  }
  return written;
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The tag the shell puts in its entry page. */
export function ocrMetaTag(bundle: Pick<OcrBundle, 'meta'>): string {
  return `<meta name="${OCR_META_NAME}" content="${escapeAttr(bundle.meta)}" />`;
}

export const CHARSET_ANCHOR = '<meta charset="utf-8" />';

/** Inserts the OCR meta tag right after the charset tag (exactly one expected). */
export function insertOcrMeta(html: string, bundle: Pick<OcrBundle, 'meta'>): string {
  if (html.split(CHARSET_ANCHOR).length !== 2) throw new Error(`Entry page: expected exactly one ${CHARSET_ANCHOR}`);
  if (html.includes(`name="${OCR_META_NAME}"`)) throw new Error('Entry page already has an OCR meta tag');
  return html.replace(CHARSET_ANCHOR, () => `${CHARSET_ANCHOR}\n    ${ocrMetaTag(bundle)}`);
}
