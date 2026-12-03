# What ships in the Beta 1 packages: dependencies, licences, security

**For:** the lead and the owner (owner's condition of 3 Dec 2026: "required software dependencies, subject to licence and security validation"). Written by Stream E on 3 Dec 2026 from `package-lock.json` (lockfile v3) and the first candidate run (46902191639). Vendored files and their provenance are in [docs/THIRD-PARTY.md](../THIRD-PARTY.md). No version or lockfile entry was changed for this document.

## 1. npm packages that are production dependencies

Every lockfile entry that is not development-only. The table is generated (`node packages/platform/tooling/dependency-report.mjs`) and a unit test fails when the lockfile and this table differ, when a package is not classified, or when a licence is outside the accepted list (MIT, ISC, 0BSD, BSD-2/3-Clause, Apache-2.0, OFL-1.1, MPL-2.0, BlueOak-1.0.0, Unlicense, CC0-1.0).

<!-- generated:begin -->
| Package | Version | Licence | Where it ships | Review |
| --- | --- | --- | --- | --- |
| `@aparajita/capacitor-secure-storage` | 8.0.1 | MIT | iPhone and Android apps: native plugin (Keychain / Keystore) | ok |
| `@capacitor-mlkit/text-recognition` | 8.2.2 | Apache-2.0 | Android app only: native plugin; pulls in Google ML Kit (see below). Left out of the iPhone app (no Swift package) | ok |
| `@capacitor/android` | 8.6.3 | MIT | Android app: native Capacitor runtime | ok |
| `@capacitor/app` | 8.1.2 | MIT | Dependency of the secure-storage plugin's JavaScript; not a dependency of the phone app, so cap sync does not link it (6 plugins found in run 46902191639) and nothing bundles it | ok |
| `@capacitor/camera` | 8.2.7 | MIT | iPhone and Android apps: native plugin | ok |
| `@capacitor/core` | 8.6.3 | MIT | Not bundled today (the phone shell calls the native bridge directly); JavaScript side of the plugins | ok |
| `@capacitor/filesystem` | 8.1.6 | MIT | iPhone and Android apps: native plugin (scratch copy for native OCR) | ok |
| `@capacitor/ios` | 8.6.3 | MIT | iPhone app: native Capacitor runtime (Swift package) | ok |
| `@capacitor/keyboard` | 8.0.6 | MIT | Dependency of the secure-storage plugin's JavaScript; not a dependency of the phone app, so cap sync does not link it (6 plugins found in run 46902191639) and nothing bundles it | ok |
| `@capacitor/local-notifications` | 8.3.1 | MIT | iPhone and Android apps: native plugin | ok |
| `@capacitor/synapse` | 1.0.4 | ISC | Dependency of @capacitor/filesystem (JavaScript only; not bundled today) | ok |
| `@capawesome/capacitor-file-picker` | 8.1.1 | MIT | iPhone and Android apps: native plugin | ok |
| `react` | 19.2.8 | MIT | UI bundle (app.js) in all four packages | ok |
| `react-dom` | 19.2.8 | MIT | UI bundle (app.js) in all four packages | ok |
| `react-icons` | 5.7.0 | MIT | UI bundle (app.js): only the Lucide icons used (react-icons/lu; Lucide is ISC) | ok |
| `scheduler` | 0.27.0 | MIT | UI bundle (app.js), with react-dom | ok |
| `tslib` | 2.9.1 | 0BSD | Dependency of @capacitor/core JavaScript (not bundled today) | ok |
| `zod` | 3.25.76 | MIT | UI bundle (app.js), through @synclife/contracts; also the sync server | ok |
<!-- generated:end -->

**Result: nothing to review.** All 18 are MIT, ISC, 0BSD or Apache-2.0. The workspace's own packages (`@synclife/*`) are the project's code.

Development-only packages (TypeScript, esbuild, tsx, Playwright, sharp, Electron's npm wrapper, electron-builder, the Capacitor CLI and their dependencies) build and test the packages; none of their code is copied into a package, except Electron itself, below.

## 2. Parts that are not npm production dependencies

| Part | Version | Licence | Ships in | Notes |
| --- | --- | --- | --- | --- |
| tesseract.js-core (WebAssembly Tesseract, SIMD build) | 7.0.0, commit `acffef2` | Apache-2.0; compiled-in Tesseract (Apache-2.0), Leptonica (BSD-2-Clause style), libpng, zlib, IJG libjpeg, libtiff, libwebp (BSD-3-Clause), giflib (MIT), openlibm | All four (`ocr/`), with its licence text and `THIRD-PARTY-NOTICES.txt` | SHA-256 pinned and checked at build, in every candidate job and at run time |
| `eng.traineddata` (tessdata_fast English model) | upstream `8741641` | Apache-2.0 | All four (`ocr/`), with its copyright file | Same pinning |
| Electron (Chromium, Node.js, V8) | 45.5.0 | Electron MIT; Chromium and its parts under BSD-style and other licences, including **LGPL** components (for example FFmpeg) | Mac app only | **For attention.** electron-builder 26.18.1 moves Electron's `LICENSE` (as `LICENSE.electron.txt`) and `LICENSES.chromium.html` into `SYNC LIFE.app/Contents/Resources` (read in its source, `ElectronFramework.ts`); the DMG job now checks both are there, which is how the LGPL notices are met. We link nothing into Electron. Security fixes arrive only with Electron updates (a new DMG) |
| Capacitor native runtime and plugins | 8.6.3 and the plugin versions above | MIT, Apache-2.0 | iPhone and Android apps | Fetched by Swift Package Manager / Gradle at build time from the versions in the lockfile |
| Google ML Kit Text Recognition v2, bundled Latin model (through `@capacitor-mlkit/text-recognition`) | Whatever the plugin's Gradle file selects at build time (not pinned by us; not read from the APK yet) | **Not open source: Google's ML Kit Terms of Service / Google APIs Terms** | Android app only | **For attention.** Recognition runs on the phone and images are not uploaded, but Google documents that ML Kit sends usage metrics (device, app id, timings, SDK version) to Google. The WebAssembly engine can replace it (leave the plugin out) at the cost of slower reads; owner's decision |
| AndroidX, Kotlin and Google Play services base libraries pulled in by Capacitor and ML Kit | Selected by Gradle | Apache-2.0 (AndroidX, Kotlin); Play services libraries under the Android SDK licence | Android app | Not enumerated: the list exists only in the Gradle build on the runner. A per-APK listing (`./gradlew :app:dependencies`) can be added to the Android job's log |
| Inter typeface | 4.0, subsetted OpenType (Stream A) | OFL-1.1 | All four (`fonts/*.otf` with `fonts/OFL.txt`), once Stream A's bundle lands | The shells copy `fonts/` (`.otf`, `.woff2`, `.txt` only); the PWA precaches it |
| Lucide icons (inside `react-icons`) | as packaged by react-icons 5.7.0 | ISC | UI bundle | Only `react-icons/lu` is imported |

## 3. Licence notices inside the packages (gap, for the lead)

- OCR parts: licence texts and notices ship in `ocr/` in every package.
- **The UI bundle carries no licence notices.** `apps/ui/scripts/build.mjs` builds `app.js` with `legalComments: 'none'`, so the MIT/ISC copyright lines of React, react-dom, scheduler, react-icons/Lucide and zod are not in any package. MIT and ISC ask for the notice to accompany copies. Being fixed: Stream A emits `THIRD-PARTY-NOTICES.txt` next to `app.js`, and every shell ships it.
- The shells add `SHELL-NOTICES.txt`: Capacitor and the plugins with their licence texts and the ML Kit terms (phone apps), Electron with a pointer to its licence files in the app (Mac).

## 4. Security validation

- `npm audit` cannot run here (the registry is reachable only in CI). The candidate workflow's checks job now runs it on every candidate and beta run: the full report goes to the `candidate-logs-checks` artifact (`npm-audit-all.json`, `npm-audit-production.json`, `npm-audit-production.txt`), and a **high or critical** advisory in a production dependency fails the run before anything is built. **It has not run yet**, so there is no result to report; the next candidate run is the first.
- `npm audit` covers npm packages only. It does not cover Electron's bundled Chromium, the Capacitor native runtimes, ML Kit or the Tesseract core. For those the control is the pinned version (lockfile, SHA-256 for OCR) and updating when upstream publishes fixes.
- Integrity: `npm ci` installs exactly the lockfile (with its integrity hashes) in every job; actions are pinned to commit SHAs; the OCR core's SHA-256 is checked inside each built package.
