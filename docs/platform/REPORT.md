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
- **Workflow minutes:** agent estimate roughly 5-8 min (Linux checks), 10-15 (Android) and 10-15 (macOS) per run; macOS minutes are billed at a multiplier on private repositories.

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
