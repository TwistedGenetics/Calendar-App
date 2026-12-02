# Third-party code and data

Policy (WORKSTREAMS.md, sprint 2): permissive licences only (no GPL or AGPL in shipped code); vendored files live in a `vendor/` folder with their licence, version, source URL and SHA-256; nothing is downloaded from a CDN at run time. The lead records each vendored item here and verifies it independently.

## Vendored

### tesseract.js-core 7.0.0 (WebAssembly OCR core)

- **Where:** `packages/rota-import/vendor/tesseract/` (README there gives the full provenance); hashes pinned in `packages/rota-import/src/engines/vendor-manifest.ts` and checked before use and before bundling.
- **Source:** https://github.com/naptha/tesseract.js-core, commit `acffef2b66eb44a31df297e11d905f4b39001068` (tag `v7.0.0`).
- **Licence:** Apache-2.0. Compiled-in libraries are permissive (Tesseract Apache-2.0, Leptonica BSD-2-Clause style, libpng, zlib, IJG libjpeg, libtiff, libwebp BSD-3-Clause, giflib MIT, openlibm MIT/BSD), per the upstream build scripts as reported by Stream D.
- **Lead verification (2 Dec 2026):** fresh clone of upstream at that commit through the GitHub git proxy; SHA-256 of all five files identical to the vendored copies:

| File | SHA-256 |
| --- | --- |
| `tesseract-core-simd-lstm.js` | `e48e2f02ddae3716c8dd24bf41cd290d4efa96892d689cdc4013c2545d63f469` |
| `tesseract-core-simd-lstm.wasm` | `34e8d50cac216427d86bf397d610fdd9f49492539bbcdfbfccc4eda20c810bea` |
| `tesseract-core-lstm.js` | `6510efc4e8b45c5465df30679b9911ffe0071cd2ee982fa064e6f5136ef2de85` |
| `tesseract-core-lstm.wasm` | `66b17df6e20c5329a17ffa9c202a47eaa3e32500b253d4c7f38e7f2bc01457c3` |
| `LICENSE` | `c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08` |

### eng.traineddata (English LSTM model, tessdata_fast)

- **Where:** `packages/rota-import/vendor/tesseract/eng.traineddata` (+ `eng.traineddata.COPYRIGHT`).
- **Source:** Stream D copied it from the build machine's Ubuntu `tesseract-ocr-eng` package. Upstream is https://github.com/tesseract-ocr/tessdata_fast.
- **Licence:** Apache-2.0.
- **Lead verification (2 Dec 2026):** byte-identical to `eng.traineddata` in upstream tessdata_fast at `87416418657359cb625c412a48b6e1d6d41c29bd` (HEAD, 1 Aug 2024): SHA-256 `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2`. (The vendor README's note of both a `tesseract-ocr/5` path and package version `1:4.1.0-2` is inconsistent; the upstream match settles the provenance.)

Size: about 9.8 MB together; about 7 MB if only the SIMD build ships.

### Type definitions (build-time only, not shipped)

`@types/react`, `@types/react-dom` and `csstype` were sparse-cloned from GitHub (DefinitelyTyped, MIT) into `/home/claude/vendor` on the build machine because the npm registry is unreachable (ISS-002). They are not committed; a networked `npm install` replaces them.

## Requested npm dependencies (not installed; need approval and a networked install)

| Package | Licence | For | Requested by |
| --- | --- | --- | --- |
| `pdfjs-dist` | Apache-2.0 | PDF text layer and rendering in apps (`createPdfJsSource`) | Stream D |
| `pdf-lib` (dev) | MIT | PDF fixtures in tests | Stream D |
| `sharp` 0.35.4 (dev) | Apache-2.0 | photo fixtures (D); regenerating icons (E) | Streams D, E |
| `@capacitor-mlkit/text-recognition` ^8.2.0 | Apache-2.0 (ML Kit SDK is free, closed source, sends usage metrics, not images) | Android on-device OCR | Stream E |
| `@capacitor/filesystem` ^8.0.0 | MIT | scratch files for native OCR | Stream E |
| `electron` 45.5.0, `electron-builder` 26.18.1 | MIT | desktop packaging | Stream E |
| Capacitor ^8.5.0 core/CLI/plugins | MIT | mobile shells | Stream E |

None of these has a recurring cost. Each is a product dependency and needs owner approval (CLAUDE.md: external services and dependencies), then a networked `npm install` that creates `package-lock.json`.
