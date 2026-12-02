// @synclife/rota-import/node - NODE-ONLY helpers for development and benchmarking.
// Never import this from browser, Electron renderer or Capacitor code.
export { TesseractCliOcrEngine, parseTesseractTsv } from './tesseract-cli';
export type { TesseractCliOptions } from './tesseract-cli';
export { createNodeTesseractWasmEngine, VENDOR_DIR } from './tesseract-wasm-node';
export { createNodeImageDecoder, decodePng } from './png';
