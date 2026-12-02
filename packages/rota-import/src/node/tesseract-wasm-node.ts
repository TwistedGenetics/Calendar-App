// NODE-ONLY loader for the vendored WebAssembly Tesseract (tests and benchmark): reads the
// vendored files from disk and runs the engine in-thread. The app loads the same files
// from its own bundle (see src/engines/tesseract-worker.ts).
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTesseractWasmEngine, wasmSimdSupported, type TesseractCoreFactory, type TesseractWasmEngineOptions } from '../engines/tesseract-wasm';
import { vendoredCoreFiles } from '../engines/vendor-manifest';
import type { OcrEngine } from '../ocr';

export const VENDOR_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'vendor', 'tesseract');

export function createNodeTesseractWasmEngine(options: Omit<TesseractWasmEngineOptions, 'load'> & { simd?: boolean } = {}): OcrEngine {
  const files = vendoredCoreFiles(options.simd ?? wasmSimdSupported());
  return createTesseractWasmEngine({
    ...options,
    load: async () => {
      const require = createRequire(import.meta.url);
      const factory = require(join(VENDOR_DIR, files.script)) as TesseractCoreFactory;
      const [wasm, lang] = await Promise.all([readFile(join(VENDOR_DIR, files.wasm)), readFile(join(VENDOR_DIR, 'eng.traineddata'))]);
      return { factory, wasmBinary: new Uint8Array(wasm), langData: new Uint8Array(lang) };
    },
  });
}
