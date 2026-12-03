# Stream E (Platform) report

Written by the lead from the Stream E agent's hand-back report, because the agent's tool environment did not allow it to write report files. Figures marked "lead re-run" were reproduced independently.

| | |
| --- | --- |
| Branch | `feature/platform` (from integration `087056e`) |
| Scope | `packages/platform`, `apps/desktop` (Electron), `apps/mobile` (Capacitor), `.github/workflows/platform-build.yml` |
| Status | Implemented and unit-tested. **Nothing has run in real Electron, Capacitor or on devices** (packages cannot be installed in the build environment). |

## Commits
`1a8b960` web, Electron and Capacitor PlatformServices adapters · `d97009b` hardened Electron macOS shell with tested security policies · `384b3ce` Capacitor config, permission drafts and native patcher · `c3caddb` manual-only build workflow (unsigned DMG, debug APK) · `aab24ff` contract proposals 001-003

## Tests
| Command (worktree root) | Result |
| --- | --- |
| `tsc --noEmit -p tsconfig.json`, `-p apps/desktop/tsconfig.json`, `-p apps/mobile/tsconfig.json` | 0 errors each (lead re-run) |
| `node --import tsx --test "packages/platform/tests/**/*.test.ts" "apps/desktop/tests/**/*.test.ts" "apps/mobile/tests/**/*.test.ts"` | **90 passed, 0 failed** (platform 43, desktop 40, mobile 7; lead re-run) |
| `node apps/ui/scripts/build.mjs && node apps/desktop/scripts/build.mjs && node apps/desktop/scripts/verify-bundle.mjs --browser` | **14 checks passed** (lead re-run): loads the built `main.cjs`/`preload.cjs` against a fake `electron` module, drives renderer -> bridge -> IPC -> services (including a real encrypted file in a temp folder), then renders the UI in headless Chromium under the real CSP headers: 0 violations, tokens applied, 38 px title bar reserved, injected inline script blocked |

Screenshot: `docs/platform/screenshots/desktop-csp-dark-1440x900.png`.

## Architecture
- **`packages/platform`** (no dependencies): shared validation, file-type allow-list with content sniffing, notification privacy and a timer queue.
  - `createWebPlatform`: hidden file input, `capture="environment"` where supported, memory-only secure storage, Notification API plus an in-page timer.
  - `createElectronPlatform(bridge)`: result envelopes; hidden notification details are removed before crossing IPC.
  - `createCapacitorPlatform(plugins)`: injected minimal plugin interfaces; refuses to run on the web.
  - `createDefaultPlatform`: Electron when the preload bridge is present, otherwise web.
- **`apps/desktop`**: `main.ts` wires pure, tested modules (`src/security/*`, `protocol.ts`, `ipc.ts`, `secure-store.ts`, `notification-center.ts`, `file-dialog.ts`). The sandboxed preload exposes one frozen bridge, `window.synclifeDesktop`. Electron is reached through narrow local types (`electron-api.ts`). esbuild bundles everything (no runtime `node_modules`) and copies the UI into `dist/ui`.
- **`apps/mobile`**: `capacitor.config.ts`, permission drafts (`native/permissions.json`), an idempotent native-config patcher, `createMobilePlatform`.
- **`.github/workflows/platform-build.yml`**: manual trigger only, read-only permissions, no secrets; a Linux checks job gates the macOS DMG and Android debug APK jobs; artifacts kept 7 days; nothing published. **Never run; needs owner approval before first run.**

## Security checklist (implemented and unit-tested; runtime unverified)
- **Window:** `contextIsolation` on; `nodeIntegration` off (workers and subframes too); `sandbox` on plus `app.enableSandbox()`; `webSecurity` on; no insecure content; webviews off; DevTools off in packaged builds; no remote module (asserted); single-instance lock.
- **Navigation:** `app://synclife` only; `window.open` always denied; allow-listed https links open in the system browser (allow-list currently empty).
- **CSP:** `default-src 'none'`; `script-src 'self'`; `style-src 'self'` plus one SHA-256 hash; `connect-src 'self'`; frames, objects and media blocked; `base-uri`, `form-action`, `frame-ancestors 'none'`; plus nosniff, `X-Frame-Options: DENY`, COOP, CORP, Permissions-Policy, no-store.
- **Permissions:** everything denied except `clipboard-sanitized-write` from the app origin; requests to other origins cancelled.
- **`app://` protocol:** host/port/credential checks; rejects decode errors, NUL, backslash, `..` and dot-files; containment in `dist/ui`; MIME allow-list; GET and HEAD only.
- **IPC:** 9 fixed channels; sender must be our window's top frame on the app origin; exact argument counts; every argument validated in preload and main; internal error messages never forwarded.
- **Tokens:** Electron `safeStorage` (Keychain) with atomic 0600 writes, refusing to store when encryption is unavailable or the Linux backend is `basic_text`; web memory-only (tested with storage traps and a source scan); Capacitor Keychain/Keystore with iCloud sync off and `ThisDeviceOnly`, failing closed; Capacitor Preferences not used.
- **Notifications:** `hide-details` text replaced before reaching IPC or the OS; unknown privacy values treated as hidden; main re-applies the rule.
- **Files:** accept-list, MIME must match extension, 25 MiB cap before reading, binary content sniffing.
- **Electron fuses:** `runAsNode`, `NODE_OPTIONS` and inspect arguments off; asar integrity on; load only from asar; cookie encryption on.
- **Capacitor:** logging off, https scheme, no cleartext, no external navigation, native HTTP and cookie patching off, Android backup off.
- **Not done:** Trusted Types; pinning Actions to commit SHAs; hardened runtime (needs signing).

## Bug found in the UI
The UI injects its design tokens as an inline `<style>` (`apps/ui/src/main.tsx`). A strict CSP silently blocks it and the palette disappears. The desktop build adds the SHA-256 of exactly that stylesheet (computed at build time from `tokensToCss()`) to `style-src` instead of allowing `'unsafe-inline'`. Proposal 002 asks the UI to emit tokens as static CSS so the hash can go.

## Unverified until dependencies are installed or tested on devices
Real Electron APIs (protocol, sandboxed preload, `safeStorage`/Keychain, macOS notifications, dialogs); traffic-light alignment `{x:14, y:12}`; `tsc -p apps/desktop/tsconfig.electron-check.json`; electron-builder schema (`identity: null`, fuses, `resetAdHocDarwinSignature`); DMG launch and Gatekeeper on Apple Silicon; Capacitor plugin shapes (`tsconfig.plugins-check.json`); cancel detection (`/cancel/i`); `cap add`, the patcher on real generated projects, and Gradle; the web adapter in real browsers (input `cancel` event needs Chrome 113+ / Safari 16.4+).

## Limitations
Web and Electron reminders fire only while the app runs; web sessions end on reload; Electron cannot query macOS notification permission (reports `granted` when supported); iOS keeps 64 pending notifications; Android notification IDs are a 31-bit hash; no desktop camera.

## Dependency requests (lead to pin in the lockfile)
- Desktop: `electron` 45.5.0, `electron-builder` 26.18.1 (latest stable reported by the agent on 1 Dec 2026).
- Mobile: `@capacitor/core`, `@capacitor/cli`, `@capacitor/ios`, `@capacitor/android` ^8.5.0; `@capacitor/camera` ^8.1.0; `@capacitor/local-notifications` ^8.0.0; `@capawesome/capacitor-file-picker` ^8.1.0; `@aparajita/capacitor-secure-storage` ^8.0.0. Capacitor 9 deferred (needs Node 24 and Xcode 27). Licences of the two third-party plugins not yet checked.

## Decisions needed from the owner
- **App ID:** placeholder `com.example.synclife` is used everywhere. It should be the reverse of a domain the owner controls.
- **Workflow minutes:** first estimate (sprint 1) roughly 5-8 min (Linux checks), 10-15 (Android) and 10-15 (macOS) per run, superseded by the measured figures under Sprint 4; macOS minutes are billed at a multiplier on private repositories.

## Contract proposals
- 001: typed `PlatformErrorCode` and a `deliversWhenClosed` flag on notifications.
- 002: UI emits tokens as static CSS and adds a meta CSP for mobile.
- 003: how the UI obtains `PlatformServices` (root provider plus a mobile entry that imports the plugins).

---

# Sprint 2 (2 Dec 2026)

Written by the lead from the agent's hand-back; "lead re-run" figures were reproduced independently.

Branch `feature/platform` from `9ea9369`. Commits: `52c43f2` hash-free desktop CSP · `c658bc0` contract v0.2 platform-001 · `53acc1a` PWA shell (`apps/web`) · `0834db4` on-device rota OCR bridges (Apple Vision, ML Kit) · `06b5f61` workflows (unsigned IPA, owner-signed or debug APK, PWA checks) · `eb0a480` iOS free signing, Android sideloading, distribution docs; proposals 004-005.

**Tests (lead re-run):** typecheck 0 errors for root, `apps/desktop`, `apps/mobile`, `apps/web`; platform/desktop/mobile/web suites **134/134**; `node --import tsx apps/web/scripts/build.ts && node --import tsx apps/web/scripts/verify-pwa.ts` **18/18** in headless Chromium (manifest and icons, installability via CDP, service worker, offline reload, API calls and images never cached, update flow, install hook, Day/Night theme-color, 0 CSP violations); desktop `verify-bundle.mjs --browser` **14/14** with a hash-free CSP. Appearance vs `docs/design/approved` (agent): 0-47 differing pixels of 1.296 M on the compared screens.

**Unverified until run on a Mac, phone or CI:** none of the three workflows has ever run; Xcode/Capacitor 8 `cap add`; re-signing tools accepting the unsigned IPA; the first-party Swift Vision plugin (written without Xcode; one manual Xcode step to register it); ML Kit and Filesystem plugin shapes; Safari/iOS PWA behaviour; Android install and in-place update.

**Dependency requests:** `@capacitor-mlkit/text-recognition` ^8.2.0 (Apache-2.0; ML Kit SDK is free but closed source and sends usage metrics, not images); `@capacitor/filesystem` ^8.0.0; `sharp` 0.35.4 dev-only for regenerating icons (icons are committed). Nothing vendored.

**Decisions:** first-party iOS Vision plugin (no permissively licensed plugin returns Vision word boxes with confidence); Android confidence fixed at 0.5 with `reportsConfidence: false`; manifest uses the Night colour, two theme-color tags follow the in-app theme; updates never auto-reload (user calls `applyUpdate()`); CSP `worker-src 'self'`, `'wasm-unsafe-eval'` only with `--allow-wasm`; Android job in `platform-android.yml`, `versionCode` = run number; one SecureStorage conformance suite (web, Electron, Capacitor, real desktop IPC) confirms the contract used by `createRemoteConnection`.

**Limitations:** PWA sign-in is lost on relaunch (memory-only tokens on the web; proposal 004 suggests an HttpOnly refresh cookie); PWA reminders only while open; no iOS launch images; iPad standalone layout may sit under the status bar (device check); desktop Permissions-Policy still lists `bluetooth`.

**Owner actions:** approve PWA hosting and choose a host; choose the real app ID; create an Android keystore and add the four `ANDROID_*` secrets; approve and run the workflows; pick an iOS re-signing tool (ideally a separate Apple ID); before 2027 choose between `adb install` and Google's free limited-distribution account for sideloading.

**Proposals:** platform-004 (install/update service, HttpOnly refresh cookie for PWA sessions, wasm for browser OCR); platform-005 (move `OcrEngine`/`OcrImage` into the contract with coordinate, `reportsConfidence` and HEIC rules).

---

# Sprint 3 (2 Dec 2026)

Written by the Stream E agent. Branch `feature/platform` from integration `70eda15`. Scope: ADR-014 local OCR in the PWA and desktop shells (ISS-028), native OCR registration prepared (ISS-029), installable builds prepared (ISS-045). Nothing was published, hosted, signed up for or run in CI. No dependency was added, and no `package.json` dependency entry was changed.

## Commits
`5df5e03` platform: shell OCR engine from a build meta tag or a native mobile engine · `d5d0338` web: on-device OCR in the default PWA build; --no-ocr strict build · `aa99e82` web: verify-pwa runs real OCR in the built PWA under its own CSP · `2442705` desktop: on-device OCR by default; app:// serves ocr/ under the same CSP · `2c9e4a8` desktop: verify-bundle checks both variants, real OCR via the built handler · `51f18be` tooling: shared esbuild plugin keeps OCR and zod out of shell-side bundles · `d12b1d5` mobile: register native OCR (Vision / ML Kit) with the UI, feature-detected · `842f044` desktop: ad-hoc signed arm64 .app in the DMG (no Apple account); signature checked · `fd28b07` docs: installable builds prepared (ISS-045) · `436a0f1` docs: OCR build flags, service-worker OCR cache and shell engine selection · `37d41ca` docs: screenshots of real OCR in the built PWA.

## Tests (run by the agent at `436a0f1`; later commits change only docs and screenshots. Chrome for Testing 158.0.8127.88, Node 22.23.5)
| Command (worktree root) | Result |
| --- | --- |
| `npm run typecheck` | 0 errors (root, desktop, mobile, web, backend) |
| `node --import tsx --disable-warning=ExperimentalWarning --test "packages/platform/tests/**/*.test.ts" "apps/desktop/tests/**/*.test.ts" "apps/mobile/tests/**/*.test.ts" "apps/web/tests/**/*.test.ts"` | **163 passed**, 0 failed, 0 skipped (sprint 2: 134) |
| `npm test` | **608 passed**, 0 failed, 0 skipped |
| `npm run build && npm run build:web && npm run test:pwa` | **36 passed**, 0 failed (sprint 2: 18) |
| `npm run build && node apps/desktop/scripts/build.mjs && node apps/desktop/scripts/verify-bundle.mjs --browser` | **30 checks passed** (sprint 2: 14) |

Screenshots: `docs/platform/screenshots/pwa-ocr-rota-upload-desktop-dark-1440x900.png`, `pwa-ocr-review-desktop-dark-1440x900.png` (`verify-pwa --screenshots`).

## Design
- **Detection at run time.** `app.js` stays byte-identical in every shell. Builds with OCR add `<meta name="synclife-ocr" content="version=1; path=./ocr/; builds=simd">`. `createDefaultPlatform()` (`packages/platform/src/ocr.ts`) then exposes `ocrEngine` = rota-import's `createTesseractWorkerEngine`. It parses strictly, requires every asset URL inside that folder on the page's own origin (`https:`/`http:`/`app:` only), and needs Worker, WebAssembly, fetch and, for the SIMD build, WebAssembly SIMD. Nothing loads until the first photo. A native engine on `window.synclifeNativeOcr` (mobile) wins. The UI already picks up `PlatformServices.ocrEngine`, so no UI change was needed.
- **Assets.** `packages/platform/tooling/ocr-assets.ts` (used by both builds) runs rota-import's `verifyVendor()` and `bundleWorker()`, re-hashes exactly the bytes it writes against the pinned manifest, and writes `ocr/`: `rota-ocr-worker.js`, `tesseract-core-simd-lstm.js`/`.wasm`, `eng.traineddata`, plus licence texts and `THIRD-PARTY-NOTICES.txt`. 7.1 MB runtime.
- **SIMD only.** The non-SIMD core is dropped. The UI bundle targets Chrome 111 / Safari 16.4, at or above every WebAssembly-SIMD threshold (Chrome 91, Safari 16.4, Firefox 89; Electron 45 is Chromium 142), so no browser that runs the UI would load it (2.9 MB). Without SIMD, or with WebAssembly disabled (Lockdown Mode), no engine is offered and the UI shows its existing "sample only" text.
- **Default ON, explicit opt-out** (`--no-ocr` in both builds). The owner asked for local OCR. ADR-014 is approved with conditions, all met and tested below. Users who never read a photo download nothing extra, and processing never leaves the device.
- **PWA caching.** OCR files are not precached. The service worker fetches them on first use with SRI, keeps only verified copies in `synclife-ocr-<hash>` (separate from the shell cache), re-hashes on every hit (a mismatch is evicted and refetched), and deletes stale OCR caches (all of them in a `--no-ocr` build). `--allow-wasm` is removed.
- **Desktop.** `buildContentSecurityPolicy({ ocr })`; `__SYNCLIFE_DESKTOP_OCR__` is defined in `main.cjs` only. The `app://` handler serves `.wasm` (`application/wasm`) and `.traineddata` only directly inside `ocr/` (case-insensitive), only in OCR builds, with the page's security headers, so the worker runs under the same CSP. An esbuild plugin keeps rota-import and zod out of `main.cjs`/`preload.cjs` (preload 7.8 KB, as before). Permissions-Policy drops the unrecognised `bluetooth` (Chrome warned; sprint 2 limitation).

## CSP per build variant (exact)
- **PWA, OCR (default):** meta `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'`; header (`_headers`) = same + `; frame-ancestors 'none'`.
- **PWA, `--no-ocr`:** as above with `script-src 'self'`.
- **Desktop, OCR (default):** `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- **Desktop, `--no-ocr`:** the same with `script-src 'self'`.

## ADR-014 conditions
| Condition | How it is met | Tested by |
| --- | --- | --- |
| `'wasm-unsafe-eval'` only where required | Coupled to OCR in both builds (`ocr` option); `--allow-wasm` removed; strict variants keep `script-src 'self'` | unit (`pwa.test.ts`, `build.test.ts`, `security.test.ts`); verify-pwa and verify-bundle check every delivered policy token by token (`ocrPolicyProblems`) |
| `worker-src` only trusted local assets | `worker-src 'self'` and `child-src 'none'` everywhere; worker from `./ocr/` on the page origin; engine URLs checked to stay in that folder | Chrome: blob: worker refused with a `worker-src` violation; foreign-origin worker refused (SecurityError); exactly one worker, `/ocr/rota-ocr-worker.js` |
| No general `'unsafe-eval'` | Never emitted | Token checks; a same-origin probe script (not DevTools, which skips eval checks) gets EvalError for `eval` and `new Function` in both builds |
| No remote executable code | All assets on the app origin; worker refuses a foreign core script; worker's own CSP (headers, desktop handler) blocks foreign `importScripts` | Chrome: foreign core `init-error`; `importScripts` from another origin NetworkError; the foreign server got 0 hits; every request on the app origin (page, worker, service worker) |
| CSP and real OCR under the packaged shells | See next section | REAL OCR of a synthetic rota through the UI's own Rota Import: all 28 printed words recognised (about 1 s), review reached ("We found 5 shifts"), 0 violations; PWA also offline, with a tampered cache entry refused, and with meta-only delivery |
| Processing local by default | WebAssembly in a Web Worker on the device; no network path exists; native engines on device only | No request left the origin during OCR |
| Strict build still blocks WebAssembly | `--no-ocr` | Chrome: `WebAssembly.compile` CompileError plus a `script-src` (`wasm-eval`) violation; UI shows "sample only"; `ocr/` 404 |

## What "packaged shell" means here
- **PWA:** the real `apps/web/dist` build output (three variants built by the verifier), served from 127.0.0.1 with the build's `_headers` (and once without headers, as GitHub Pages would), in Chrome 158, including the service worker. **Not verified:** Safari/iOS and Android Chrome on devices (WebAssembly OCR speed and memory on phones), a real static host.
- **Desktop:** the built `dist/main.cjs`, loaded with a fake `electron` module. Its own registered `app://` handler answers every browser request (bridged to `http://127.0.0.1`, because Chrome cannot load a custom scheme), so the renderer gets exactly the CSP and headers Electron would. Both variants are built and checked. **Not verified (needs a Mac and Electron 45):** the `app://` scheme itself with dedicated Workers and `importScripts` (`isLocalScriptUrl` accepts same-host `app:` and is unit-tested), sandboxed-renderer WebAssembly, the file picker through IPC (the browser test uses the web picker), the electron-builder output, Gatekeeper and the Keychain prompt after updates.

## Native OCR registration (ISS-029, prepared)
`apps/mobile/src/native-ocr-entry.ts`, bundled by `apps/mobile/scripts/build-web.ts` into `dist/web/native-ocr.js` (9.8 KB, loaded before `app.js`; the UI bundle is copied byte for byte; Capacitor `webDir` is now `dist/web`; the iOS and Android workflows run it before `cap sync`). It registers an engine only inside the native bridge on iOS/Android when `Capacitor.PluginHeaders` declares `Filesystem` (`writeFile`, `deleteFile`) and `VisionTextRecognition.recognizeText` (iOS) or `TextRecognition.processImage` (Android). Otherwise it does nothing and the UI stays sample-only. Calls go through the bridge's own `nativePromise` (Capacitor 9 `core/native-bridge.ts` and `core/src/runtime.ts` read on 2 Dec: `Plugins`/`registerPlugin` come only from `@capacitor/core` JS, while `PluginHeaders`/`nativePromise` come from the injected bridge), so it does not depend on bundling the plugin JS. Scratch purge runs after install, before the first photo. 8 tests with a mocked bridge; **not run on a device**.

## Distribution (ISS-045; terms checked 2 Dec 2026)
New: `PWA-HOSTING.md` (GitHub Pages, Cloudflare Pages, Netlify Free, Vercel Hobby; Cloudflare Pages recommended), `MACOS-INSTALL.md`. Updated: `IOS-SIDELOADING.md` (SideStore: iOS 15+, LocalDevVPN, Wi-Fi, computer once with iloader, pairing file as a credential; 7-day refresh, 3 apps including SideStore, 10 App IDs a week, LiveContainer), `ANDROID-SIDELOADING.md` (verification: first countries 30 Sep 2026, global 2027; ADB unchanged; free limited distribution, no fee or ID, 20 devices per Google's announcement and support page, 50 per the developer guide; advanced flow with a one-day wait), `DISTRIBUTION.md`. macOS: `mac.identity` is now `"-"` (ad-hoc; Apple Silicon needs a valid signature, electron-builder 26 never ad-hoc signs by itself), and the workflow checks `Signature=adhoc`. Pages that could not be fetched on 2 Dec: Netlify's headers docs and Apple's "open an app from an unknown developer" support article (permission requests not answered).

## Open issues
- **Rota Import copy with OCR on:** the PWA/desktop OCR builds show the UI's existing "On this device" and "On-device reading" copy instead of the approved "(sample only)" text. Measured: 7,937 px, all inside the Import details card. Under ADR-017 a copy-only revision needs a recorded baseline revision (lead / Stream A). The e2e baseline (UI without a shell) is unchanged.
- The UI creates its rota adapter without an image decoder, so photos reach OCR unprocessed. Clean synthetic images read perfectly, but real photos need `createCanvasImageDecoder()` (Stream A / ISS-028 UI side).
- Mobile has no CSP yet (Capacitor's Android bridge injects inline script; needs a device test).
- Without response headers (GitHub Pages) the OCR worker runs without its own CSP. It still only loads same-origin code.
- `tooling/shell-ocr-checks.ts` imports the UI's synthetic `sampleRota` to draw the test image. If Stream A renames the demo member, the review check fails visibly (the OCR check does not).

# Sprint 4 (2 Dec 2026)

Written by the Stream E agent. Branch `feature/platform`, from integration `26a345d`, merged with integration `36010a1` (contract v0.3.0). Scope: mobile CSP (ISS-053), persistent secure storage per platform (ISS-058, ADR-020), native OCR ready for device tests (ISS-029), first build candidates (ISS-063), v0.3 adoption. Nothing was pushed, published, hosted, signed up for or run in CI. No dependency, lockfile or `package.json` dependency entry was changed.

## Commits
`d1b5174` platform: persistent secure storage per platform with v0.3 protection · `66e12d5` desktop: secure-storage protection reaches the sandboxed preload · `9d9b28b` mobile: native OCR engines adopt the v0.3 OCR boundary from contracts · `66fbd22` mobile: CSP for the Capacitor shell, Keychain/Keystore storage, verify-mobile · `8f6b706` platform: PlatformServices.install for the PWA · `b9ad34c` verifiers: PWA persists nothing at start-up; desktop passes protection to the preload · `295a5bd` mobile: content-free diagnostics for device tests · `0311326` ci: build candidates; installers only on the owner's request · `357180c` docs: device test plan with synthetic printouts · `dcf2442` desktop: packaged app is named SYNC LIFE for its data folder and Keychain item · `48fba4b` docs: INSTALL.md · `8ec284f` docs: platform and mobile READMEs for v0.3 · `e451d2c` test: workflow test passes the strict desktop typecheck.

## Tests (run by the agent at `e451d2c`; Chrome for Testing 158.0.8127.88, Node 22)
| Command (worktree root) | Result |
| --- | --- |
| `npm run typecheck` | 0 errors (root, desktop, mobile, web, backend) |
| `node --import tsx --disable-warning=ExperimentalWarning --test "packages/platform/tests/**/*.test.ts" "apps/desktop/tests/**/*.test.ts" "apps/mobile/tests/**/*.test.ts" "apps/web/tests/**/*.test.ts"` | **196 passed**, 0 failed, 0 skipped (sprint 3: 163) |
| `npm test` | **782 passed**, 0 failed, 2 skipped (rota-import `OCR-TOOLS-SKIP: missing pdfjs`, allowed by ci.yml), 1 todo (ISS-031, waits for Stream C) |
| `npm run build && npm run build:web && npm run test:pwa` | **37 passed**, 0 failed (new: nothing persisted at start-up) |
| `node apps/desktop/scripts/build.mjs && node apps/desktop/scripts/verify-bundle.mjs --browser` | **30 checks passed** (now also: protection `os` passed to the preload) |
| `node --import tsx apps/mobile/scripts/verify-mobile.ts` (new) | **19 passed**, 0 failed |
| `tsc -p apps/desktop/tsconfig.electron-check.json`, `tsc -p apps/mobile/tsconfig.plugins-check.json` | Not runnable here (`electron` and the Capacitor packages are not installed in this environment); the candidate workflow runs both after `npm ci` |

The PWA job's zip and check steps of the candidate workflow were also run locally on the built `apps/web/dist` (7 checks ok; the same folder zipped twice gave the same SHA-256; a tampered file and a missing server origin were reported as failures). The macOS, iOS and Android jobs have not run anywhere.

## CSP per shell (exact)
- **PWA and desktop:** unchanged from sprint 3 (above).
- **Mobile (Capacitor), default build** (meta tag, first element after `<meta charset>`): `default-src 'none'; script-src 'self' capacitor://localhost 'wasm-unsafe-eval'; style-src 'self' capacitor://localhost; img-src 'self' capacitor://localhost data: blob:; font-src 'self' capacitor://localhost; connect-src 'self' capacitor://localhost https://localhost; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'self' capacitor://localhost; manifest-src 'none'; base-uri 'none'; form-action 'none'`.
- **Mobile, `--no-ocr`:** the same with `script-src 'self' capacitor://localhost`.
- **Mobile, `--connect-src https://host`:** the household server is appended to `connect-src` (build time; workflow variable `SYNCLIFE_SERVER_ORIGIN`).
- **No `'unsafe-inline'`, hash or nonce:** in Capacitor 8.6.3 the bridge is a native user script (iOS `WKUserScript`; Android `addDocumentStartJavaScript`). Old Android WebViews without document-start scripts get an inline `<script>` inserted right after `<head>`, before the meta policy, which therefore does not apply to it yet. `verify-mobile` runs both Android paths with a stand-in bridge: 0 violations, and an inline script added after the policy is blocked.
- Not possible in a meta policy: `frame-ancestors`, `sandbox`, `report-to`. The OCR worker has no policy of its own on mobile; it loads only same-origin scripts (`isLocalScriptUrl`).

## What still needs a device (DEVICE-TEST-PLAN.md)
1. iOS WKWebView at `capacitor://localhost`: the policy, worker and `fetch` from that scheme, `'wasm-unsafe-eval'` in WebKit.
2. Android System WebView: the real bridge injection under the policy, 0 violations.
3. Apple Vision (first-party Swift plugin; needs one-off Xcode wiring) and ML Kit: plugin headers as the bridge reports them, and real recognition of the synthetic printouts.
4. Keychain/Keystore through `@aparajita/capacitor-secure-storage` 8.0.1: survives restart, `clear()` wipes, no iCloud sync.
5. The WebAssembly fallback on phones: time and memory.
6. Camera, photo library and Files pickers; HEIC from the iPhone camera.
7. Desktop (a Mac with Electron 45): `safeStorage` availability and the Keychain prompt, `app://` workers, the electron-builder output, Gatekeeper.

## Secure storage per platform (ISS-058, ADR-020)
| Shell | `protection` | How |
| --- | --- | --- |
| iOS | `'hardware'` | Keychain, `afterFirstUnlockThisDeviceOnly`, iCloud sync off, keys prefixed `synclife_`, through the bridge (`native-shell.js`) |
| Android | `'os'` | Android Keystore (AES-GCM) via the same plugin |
| macOS desktop | `'os'` when `safeStorage.isEncryptionAvailable()`, else `'memory'` | Main process; the value reaches the sandboxed preload as `--synclife-secure-protection=` in `additionalArguments` |
| PWA / browser | `'non-extractable-key'` (secure context with IndexedDB and WebCrypto), else `'memory'` | Only `persist:` keys persist, as AES-GCM ciphertext (key name as additional data) under a non-extractable AES key in IndexedDB `synclife-secure`; every other key, including the current bearer session, stays in memory. Plus an ES256 device key (non-extractable) with `sign`, `publicJwk`, `thumbprint` (RFC 7638) and `reset`, for Stream C's proof-of-possession sessions |

Tests: conformance suite for every adapter; Chrome (`web-secure-storage.browser.test.ts`): only ciphertext in IndexedDB, `exportKey` refused (InvalidAccessError) for the AES key (raw, jwk) and the private device key (pkcs8, jwk), values and the device key survive a reload, another origin sees nothing, `clear()` wipes everything, 0 violations; verify-pwa: nothing is persisted at start-up; verify-mobile: values reach the native plugin with the prefix and options; desktop: memory fallback when `safeStorage` cannot encrypt.

## Build candidates (ISS-063)
`.github/workflows/platform-candidates.yml` replaces the three manual workflows. Push to `candidate/**`: checks, then the four builds and their checks (macOS: `codesign --verify --deep --strict`, `Signature=adhoc`, no Team ID, arm64, `app.asar`, fuses, `hdiutil verify`; iOS: unsigned, bundle id, minimum iOS, CSP meta, pinned OCR core; Android: `apksigner verify`, certificate SHA-256, `aapt2` badging, `allowBackup` false, CSP meta, pinned OCR core; PWA: zip, `SHA256SUMS.txt`, shell files, CSP tokens, pinned OCR core), and a manifest job; only the manifest (30 days) and logs (14 days) are uploaded. Installers (3 days) only on a manual run started by the repository owner with `upload_installers`. `contents: read`; actions pinned to commit SHAs (tags checked with `git ls-remote` on 2 Dec 2026); no token kept; Android secrets in two step environments only.

Measured on the first run (46902191639, 2 Dec 2026, `candidate/sprint4-1` at `a22d167`, no server, no installers uploaded): checks 2 min 9 s, PWA 21 s, DMG 56 s (macOS), IPA 1 min 43 s (macOS), APK 3 min 13 s, manifest 13 s; 5 min 41 s from start to finish. Billed per job, rounded up: 12 minutes, 3 of them macOS.

## Open issues
- `docs/ISSUES.md` ISS-024 still names `platform-build.yml` (lead's file).
- The guard "only the owner uploads installers" is inside the workflow (`github.actor` and `github.triggering_actor` must be the repository owner); anyone with write access could change the workflow on a branch. A protected environment with the owner as required reviewer would make it a repository setting (owner decision).
- `npm ci` on macOS runners relies on the lockfile containing the darwin-arm64 optional packages (esbuild, Playwright not needed there); not checked without a run.
- Wiring sign-out to `secureStorage.clear()` and a "stay signed in" choice is Stream C/A work; the platform side is ready.

## Sprint 4 follow-up: first beta candidates (lead, 2 Dec 12:22)

**Lockfile and macOS runners.** `package-lock.json` (lockfile v3, 447 entries, unchanged on integration) records every platform package that `npm ci` needs on darwin-arm64: `@esbuild/darwin-arm64` 0.28.2 (the only esbuild), `@img/sharp-darwin-arm64` 0.35.4 and `@img/sharp-libvips-darwin-arm64` 1.3.3 (apps/web dev), and `fsevents` 2.3.3 (optional, via tsx). Every `dependencies`/`optionalDependencies` entry resolves inside the lockfile. electron-builder 26.18.1 has no darwin-only npm dependencies (no `dmg-license`); it downloads Electron 45.5.0 and its DMG tools at build time. Install scripts on the runner: esbuild (checks its binary), fsevents (optional) and electron-winstaller (already runs on the Linux CI jobs). Nothing to add.

**Dry check against integration `304e64f`** (exported to a temporary folder; nothing in integration was changed). Every path, script and pinned value the workflow uses exists. UI build, verify-pwa 37/37, verify-bundle 30/30, verify-mobile 19/19. The PWA job's zip and checks were run on the real build (7/7), and the iOS/Android web-folder checks on the mobile build (APK checks on an APK-shaped zip). Stream C's SQLite schema v2 is server-only (`node:sqlite`); the shells' bundles gain no new files or policy needs. The UI's server mode keeps its cache in IndexedDB `synclife-sync-<ns>` and device keys in `synclife-keys-<ns>`, both already allowed. `npx --no-install` finds the root bins from `apps/desktop` and `apps/mobile`. Capacitor 8.6.3 `cap add ios` uses Swift Package Manager by default (CLI source). Camera 8.2.7, Filesystem 8.1.6, Local Notifications 8.3.1, File Picker 8.1.1 and Secure Storage 8.0.1 ship a `Package.swift`; `@capacitor-mlkit/text-recognition` 8.2.2 ships only a podspec, so `cap sync ios` warns and leaves it out of the iOS app. That is fine: ML Kit is the Android engine; the iPhone uses Vision once wired, the WebAssembly fallback until then.

**Beta readiness.** Without `SYNCLIFE_SERVER_ORIGIN`, every shell's `connect-src` allows only the app itself. A phone (or the DMG, or the PWA) then opens the synthetic demo household (in memory, reset at each launch), and a server address typed on the Account screen is accepted by the form but every request is refused by the policy, so sign-in cannot connect. The desktop build could not take a server at all (fixed below). Recommendation for the first beta candidate: build with `SYNCLIFE_SERVER_ORIGIN` set to the household server's https origin (trusted certificate; server started with `--allow-origin capacitor://localhost --allow-origin https://localhost --allow-origin app://synclife`), Android signed with the owner's keystore (debug APKs cannot update each other), iOS Release, diagnostics off. Device tests of OCR, policy and storage may use a demo-only diagnostics build.

**Changes:** `a5129aa` desktop `--connect-src` (CSP and request filter; checked again at start-up; verify-bundle 31); `78be098` the candidate workflow checks the server setting first (bare https origin; upload_installers without diagnostics and without a server fails at once with instructions), builds the normalised origin into all four shells, checks each built `connect-src`, records it in the manifest, and runs the never-run Electron/Capacitor type checks as advisory; `2a019d5` verifiers updated for ISS-050 (below).

**ISS-050 (Stream A `849c802`, merged locally as `fafc119`).** The UI now starts a second instance of `/ocr/rota-ocr-worker.js` to prepare photos (rota-import `createBrowserImagePreparer`). Measured in Chrome: PWA, desktop and mobile fallback start exactly two workers (one sent only `prepare`, one `init` + `recognize`), both the pinned URL; the mobile native path starts exactly one (`prepare` only) and loads no OCR core or language data. Neither worker ends after a read: by design both are kept for the next photo and end only on cancel, time-out or failure. A second photo on the same page starts no new worker (verify-pwa 38/38).

**Open: PWA "stay signed in" will not survive a reload.** Stream C stores the session as `synclife.session.v1:<ns>` in `SecureStorage`; the PWA store persists only keys that start with `persist:` (sprint 4 interim rule), so the session stays in memory although `protection` is `'non-extractable-key'` and the UI offers "stay signed in". Native shells and the desktop persist every key, so phones and the Mac are not affected. Either C writes persistent sessions under `persist:`, or E drops the prefix rule and persists every key encrypted, as `docs/sync/SESSIONS.md` §6 describes (then verify-pwa's "nothing persisted at start-up" check needs revising because the demo session would be written). Lead's decision.

## First candidate run (46902191639, 2 Dec 2026) and ISS-073

All six jobs succeeded on `candidate/sprint4-1` (`a22d167`): PWA zip 3,445,945 bytes (7/7 checks), DMG 121,688,047 (9/9), IPA 4,384,534 (9/9), debug APK 57,828,746 (10/10). Xcode 26.3; `cap add ios` used Swift Package Manager and left `@capacitor-mlkit/text-recognition` out of the iPhone app with the expected warning.

**The IPA is 4.4 MB and complete.** The job's checks read `App.app/public` in the archive that was zipped: meta CSP, `native-shell.js`, and the OCR core with the pinned SHA-256. The size fits: the web folder is 8 MB unpacked (3.4 MB as the PWA zip) and the native part is a thin WKWebView shell. The workflow now also checks the IPA file itself (web files present, OCR core hash read from inside the zip).

**ISS-073 (advisory type checks failed).** Only the Electron check ran (the plugin check came after it in the same command): `dialog.showOpenDialog` takes Electron's own window type, which the narrow `BrowserWindowLike` cannot stand in for. `ElectronMainModule`, `BrowserWindowConstructorLike` and `DialogLike` are now generic in the window type (default unchanged, so `main.ts` and the tests are as before), and the check uses `Electron.BrowserWindow`. Reproduced and fixed against Electron 45.5.0's published `electron.d.ts`. The plugin check then showed one mismatch: `@capacitor/filesystem` types `directory` as its `Directory` enum where the local interface said `string`. `FilesystemLike` is generic in the directory type; the check proves the real plugin takes our calls with `Directory` and that `'CACHE'`, the string sent over the bridge, is one of its values. That check was run here against the plugins' TypeScript sources at the pinned tags (the built packages are not installable here), so the next candidate run is its first run against the real packages. Both checks are required again: no `continue-on-error` is left in the workflow. No tsconfig was loosened.

## Beta 1 preparation (owner authorisation of 3 Dec 2026)

**Facts for the ADR on the beta upload path.**
- Trigger: `push` to `beta/**` (added beside `candidate/**`); `BETA = github.event_name == 'push' && startsWith(github.ref, 'refs/heads/beta/')`. A manual run can never be a beta run, and a beta run can never satisfy the owner-run condition.
- Who can cause an upload: anyone who can push a branch named `beta/...` to the repository (write access). The owner-only condition of the manual run does not apply to this mode; that is the change being authorised.
- Who can download: the repository is public, so **any signed-in GitHub user who opens the run can download its artifacts** for 14 days. "Personal testing" therefore relies on the packages being demo-only (no server address, no secrets, fictional data) rather than on secrecy.
- What is uploaded: `installer-pwa`, `installer-macos`, `installer-ios`, `installer-android` (each only after every check of that job passed: the upload step has no status function, so a failed check stops it), and `SyncLife-Beta-<branch name after beta/>`, assembled in the manifest job only when the merged manifest is fully verified; each file is re-hashed against the size and SHA-256 its build job recorded, then `SHA256SUMS.txt`, the manifest and `INSTALL.md` are added. Retention 14 days. `candidate/**` uploads no installer; the manual owner run is unchanged (3 days).
- Demo-only: the first step of the checks job fails a beta run when `SYNCLIFE_SERVER_ORIGIN` is set, so every shell's `connect-src` allows only the app itself; each job checks the built policy.
- Signing in a beta run: DMG ad-hoc; IPA unsigned; APK with the owner's keystore if the four secrets exist, otherwise a per-run debug key (cannot update another run's APK).
- Not used in any mode: releases, tags, Pages, stores, `contents: write`, any token.
- Tested: workflow test (three modes, exact conditions), tool tests (settings, package assembly refuses an unverified manifest or a swapped file). **Not tested:** a real beta run; `actions/download-artifact` with `pattern: installer-*` in the manifest job; the DMG job's new `asar extract-file` check (syntax from @electron/asar's CLI, never run).

**On-device OCR is on by default in all four packages.** Web, desktop and mobile builds default to OCR and the workflow never passes `--no-ocr`. Run 46902191639 proved the pinned OCR core inside the PWA zip, the IPA and the APK; the DMG job gains the same proof (meta tag and core hash inside `app.asar`). Each part of the manifest now states how its package reads photos: PWA, Mac and iPhone use the WebAssembly engine (Apple Vision is not wired yet); Android uses ML Kit with the WebAssembly engine as fallback.

**Dependencies, licences, security:** [DEPENDENCIES.md](DEPENDENCIES.md). 18 production npm packages, all MIT, ISC, 0BSD or Apache-2.0. For attention: Google ML Kit's terms and usage metrics (Android), LGPL parts inside Electron's Chromium (Mac), and no licence notices for React, Lucide and zod in the UI bundle (`legalComments: 'none'`). `npm audit --omit=dev --audit-level=high` now gates the checks job; it has not run yet.

**Inter (self-hosted fonts).** Stream A's bundle has not landed (no font file or `@font-face` on integration `840e509` or feature/ui). The shells are ready for either layout: font and licence files next to `app.css`, or in one `fonts/` folder (`.woff2` and `.txt` only; anything else stops the build). PWA: precached with the shell. No policy change: `font-src 'self'` (mobile: plus `capacitor://localhost`) already allows them and refuses other origins. Each verifier checks the bundle's own `@font-face` families (none today) and a build with a font shipped that way: loads from the app origin, licence present, a font from another origin refused before any request; the PWA also offline. The fixture is the baseline machine's Inter-Regular.otf under a `.woff2` name, so a real WOFF2 file has not been through the shells yet. For Stream A: relative `url(./fonts/...)` in `app.css`, WOFF2 only, licence as `fonts/OFL.txt`; no `<link rel=preload>` to another origin.

**INSTALL.md** now starts with plain steps per device. Checked on the web on 3 Dec 2026: Apple's "Open a Mac app from an unknown developer" (System Settings > Privacy & Security > Open Anyway, available for about an hour), SideStore's and iloader's GitHub pages (LocalDevVPN, background refresh, iloader installs SideStore and places the pairing file; Windows, macOS, Linux). **Not reachable from here:** docs.sidestore.io (prerequisites, install, FAQ pages), so the 3-app limit and the Wi-Fi requirement rest on the 2 Dec reading recorded in IOS-SIDELOADING.md. The local web-app route (`python3 -m http.server` on localhost) was tried here in Chrome: page loads, service worker takes control, no console errors.
