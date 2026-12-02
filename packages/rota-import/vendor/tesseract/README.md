# Vendored WebAssembly OCR (Stream D)

Prebuilt, unmodified files for the in-app text recogniser. Loaded only from the app's own files (no CDN, no network). `src/engines/vendor-manifest.ts` pins every SHA-256; the engine refuses a `.wasm` or `.traineddata` that does not match, and `scripts/bundle-worker.ts` refuses to copy any file that does not match.

| File | From | Version | Licence | SHA-256 |
| --- | --- | --- | --- | --- |
| `tesseract-core-simd-lstm.js` | [naptha/tesseract.js-core](https://github.com/naptha/tesseract.js-core) at commit `acffef2b66eb44a31df297e11d905f4b39001068` (tag 7.0.0, 14 Dec 2025), repository root | 7.0.0 | Apache-2.0 (`LICENSE`) | `e48e2f02ddae3716c8dd24bf41cd290d4efa96892d689cdc4013c2545d63f469` |
| `tesseract-core-simd-lstm.wasm` | same | 7.0.0 | Apache-2.0 | `34e8d50cac216427d86bf397d610fdd9f49492539bbcdfbfccc4eda20c810bea` |
| `tesseract-core-lstm.js` | same (non-SIMD build for older WebKit) | 7.0.0 | Apache-2.0 | `6510efc4e8b45c5465df30679b9911ffe0071cd2ee982fa064e6f5136ef2de85` |
| `tesseract-core-lstm.wasm` | same | 7.0.0 | Apache-2.0 | `66b17df6e20c5329a17ffa9c202a47eaa3e32500b253d4c7f38e7f2bc01457c3` |
| `LICENSE` | same | | Apache-2.0 text | `c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08` |
| `eng.traineddata` | this machine: `/usr/share/tesseract-ocr/5/tessdata/eng.traineddata`, Ubuntu package `tesseract-ocr-eng 1:4.1.0-2` (upstream [tesseract-ocr/tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast), LSTM model "4.00.00alpha:eng:synth20170629") | 4.1.0-2 | Apache-2.0 (`eng.traineddata.COPYRIGHT`) | `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2` |
| `eng.traineddata.COPYRIGHT` | `/usr/share/doc/tesseract-ocr-eng/copyright` | | | `33fb8161898e34fcf5c6b8585d6be97642d7e8f34a922e783c6c5c970d0b09ad` |

The `-lstm` builds contain only the LSTM recogniser (no legacy engine), which is all `tessdata_fast` models need. Compiled into the WebAssembly (per tesseract.js-core's build scripts and submodules): Tesseract (Balearica fork, Apache-2.0), Leptonica (BSD-2-Clause style), libpng (libpng licence), zlib (zlib licence), libjpeg (IJG licence), libtiff (libtiff licence), libwebp (BSD-3-Clause), giflib (MIT), openlibm (MIT/BSD). All permissive; no GPL or AGPL.

How it was obtained (GitHub git proxy, no npm):

```sh
git clone --depth 1 --filter=blob:none --no-checkout https://github.com/naptha/tesseract.js-core
git -C tesseract.js-core checkout HEAD -- LICENSE tesseract-core-simd-lstm.js tesseract-core-simd-lstm.wasm tesseract-core-lstm.js tesseract-core-lstm.wasm
sha256sum tesseract.js-core/* /usr/share/tesseract-ocr/5/tessdata/eng.traineddata
```

Not vendored: `tesseract.js` (its `dist/` is not committed to the repository and the npm registry is unreachable here). The worker, the messaging and the engine adapter are this package's own code (`src/engines/`), written against the core's WebIDL API (`TessBaseAPI.Init`, `SetImageFile`, `Recognize`, `GetTSVText`).

Size: about 9.8 MB in total (two 2.9 MB WebAssembly builds and a 4.1 MB language model). An app that only targets current browsers and WebViews (WebAssembly SIMD: Chrome 91+, Safari 16.4+, Firefox 89+) can ship only the SIMD build.
