// Pinned description of the vendored WebAssembly OCR files in packages/rota-import/vendor/tesseract
// (see vendor/tesseract/README.md for sources and licences). The engine refuses assets whose
// SHA-256 differs, so a tampered or mismatched file is never executed.
export const VENDORED_TESSERACT = {
  package: 'tesseract.js-core',
  version: '7.0.0',
  licence: 'Apache-2.0',
  source: 'https://github.com/naptha/tesseract.js-core',
  commit: 'acffef2b66eb44a31df297e11d905f4b39001068',
  languageData: { name: 'eng.traineddata', source: 'tessdata_fast via Debian/Ubuntu tesseract-ocr-eng 1:4.1.0-2', licence: 'Apache-2.0' },
  files: {
    'tesseract-core-simd-lstm.js': 'e48e2f02ddae3716c8dd24bf41cd290d4efa96892d689cdc4013c2545d63f469',
    'tesseract-core-simd-lstm.wasm': '34e8d50cac216427d86bf397d610fdd9f49492539bbcdfbfccc4eda20c810bea',
    'tesseract-core-lstm.js': '6510efc4e8b45c5465df30679b9911ffe0071cd2ee982fa064e6f5136ef2de85',
    'tesseract-core-lstm.wasm': '66b17df6e20c5329a17ffa9c202a47eaa3e32500b253d4c7f38e7f2bc01457c3',
    'eng.traineddata': '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2',
  } as Record<string, string>,
} as const;

/** File names of the core to load: SIMD build when supported. */
export function vendoredCoreFiles(simd: boolean): { script: string; wasm: string } {
  return simd ? { script: 'tesseract-core-simd-lstm.js', wasm: 'tesseract-core-simd-lstm.wasm' } : { script: 'tesseract-core-lstm.js', wasm: 'tesseract-core-lstm.wasm' };
}
