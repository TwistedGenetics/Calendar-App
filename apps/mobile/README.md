# @synclife/mobile

**Owner:** Stream E (Platform), branch `feature/platform`.

Capacitor iOS/Android shell around the built `apps/ui` bundle. Design notes and verification status: [docs/platform/REPORT.md](../../docs/platform/REPORT.md).

No signing, store submission, TestFlight, public installer or paid service without owner approval (ROADMAP Phase 6 gate). Only local debug builds are described here.

## Files

| Path | Purpose |
| --- | --- |
| `capacitor.config.ts` | App id (placeholder `com.example.synclife`), `webDir: dist/web`, logging off, https scheme, no cleartext, no external navigation, native HTTP/cookie patching off |
| `scripts/build-web.ts` | Builds `dist/web`: the UI bundle byte for byte, `native-shell.js` (loaded before `app.js`), the meta CSP, and the WebAssembly OCR fallback in `ocr/` (`--no-ocr` leaves it out). `--connect-src https://host` adds the household server; `--diagnostics` makes a device-test build |
| `src/native-shell.ts` | Entry of `native-shell.js`: registers native secure storage and native OCR when the bridge declares the plugins; content-free diagnostics in device-test builds |
| `src/native-storage-entry.ts` | Keychain/Keystore store through the bridge (`SecureStorage` plugin), installed on `window.synclifeNativeSecureStorage` |
| `src/native-ocr-entry.ts` | Registers the on-device recogniser (Vision on iOS, ML Kit on Android) with the UI when the native plugins exist; feature-detected (see below) |
| `src/native-bridge.ts` | Reads the Capacitor bridge (`isNativePlatform`, `PluginHeaders`, `nativePromise`) without bundling `@capacitor/core` |
| `src/csp.ts` | `buildMobileCsp()`: the shell's Content-Security-Policy (below) |
| `scripts/verify-mobile.ts` | Chrome checks of the built `dist/web` at `https://localhost` with a stand-in bridge (19 checks) |
| `scripts/make-printouts.ts` | Synthetic rota printouts for the device tests ([DEVICE-TEST-PLAN.md](../../docs/platform/DEVICE-TEST-PLAN.md)) |
| `native/permissions.json` | **Draft** iOS usage strings, Android permissions and in-app rationale text (plain English, owner to approve wording) |
| `src/native-config.ts`, `scripts/apply-native-config.ts` | Idempotent patcher that writes those strings/permissions into the generated projects and disables Android backup |
| `src/mobile-platform.ts` | `createMobilePlatform(modules)`: Capacitor adapter on device, web adapter in a browser |
| `src/plugin-compat.check.ts` | Type check of the plugin interfaces against the real packages, once installed |

## Plugins (requested versions in `package.json`)

| Need | Package | Why |
| --- | --- | --- |
| Runtime | `@capacitor/core`, `@capacitor/cli`, `@capacitor/ios`, `@capacitor/android` 8.5.x | Capacitor 8 supports the repository's Node 22. Capacitor 9 needs Node 24 and Xcode 27; upgrade later. |
| Camera | `@capacitor/camera` ≥ 8.1 | Uses `takePhoto` (`getPhoto` is deprecated from 8.1). Never saves to the photo library. |
| Files | `@capawesome/capacitor-file-picker` ≥ 8.1 | System document picker; `webPath` (8.1+) lets bytes load lazily instead of as one large base64 string. |
| Tokens | `@aparajita/capacitor-secure-storage` 8 | iOS Keychain / Android Keystore (AES-GCM). Configured with iCloud sync **off** and `afterFirstUnlockThisDeviceOnly`. **Not** `@capacitor/preferences`, which is plain UserDefaults/SharedPreferences. |
| Reminders | `@capacitor/local-notifications` 8 | OS-scheduled, so reminders fire when the app is closed. |

| On-device OCR (Android) | `@capacitor-mlkit/text-recognition` ^8.2.0 (Capawesome, Apache-2.0) | Google ML Kit Text Recognition v2 with the **bundled** Latin model: offline, no model download, image never uploaded. Gives word boxes in pixels; per-word confidence is not documented in 8.2, so a fixed 0.5 is reported (`reportsConfidence: false`). ML Kit itself is Google's free, closed-source SDK under the ML Kit terms; Google documents that it sends usage metrics (device model, app id, latency), not images. |
| On-device OCR (iOS) | First-party plugin `native/ios/VisionTextRecognitionPlugin.swift` | Apple Vision `VNRecognizeTextRequest`. No permissively licensed Capacitor plugin returns Vision word boxes **and** confidence: `@capacitor-community/image-to-text` is Hippocratic-licensed (not permissive) and returns lines without confidence; `@jcesarmobile/capacitor-ocr` returns text and confidence without boxes; `@capacitor-mlkit/text-recognition` uses ML Kit, not Vision, on iOS. |
| OCR scratch copy | `@capacitor/filesystem` ^8.0.0 | Writes the image to the app's private cache for the native call; deleted after every call, leftovers purged at start. |

The plugins' web fallbacks store data in `localStorage`; `createCapacitorPlatform` refuses to run outside iOS/Android and `createMobilePlatform` falls back to the memory-only web adapter in a browser.

## Wiring the adapter into the UI bundle (integration step, lead + UI stream)

Capacitor plugins are reached through their JavaScript packages, so the web bundle that Capacitor loads must import them. Proposal [platform-003](../../docs/contract-proposals/platform-003-platform-injection.md) describes the injection point. In the mobile entry:

```ts
import { Capacitor } from '@capacitor/core';
import { Camera } from '@capacitor/camera';
import { FilePicker } from '@capawesome/capacitor-file-picker';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { LocalNotifications } from '@capacitor/local-notifications';
import { createMobilePlatform } from './src/mobile-platform';

const platform = createMobilePlatform({ Capacitor, Camera, FilePicker, SecureStorage, LocalNotifications });
```

## On-device text recognition (rota photos)

**Registration with the UI (ISS-029, prepared behind dependency approval).** `dist/web/native-shell.js` runs before `app.js` and calls `registerNativeOcr(window)`. It registers an engine only when all of these hold, and otherwise does nothing (the UI then offers the sample rota only, as in a browser):

- `window.Capacitor` is the native bridge and `isNativePlatform()` is true, on `ios` or `android`;
- the native side declares the plugins in `Capacitor.PluginHeaders`: `Filesystem` (`writeFile`, `deleteFile`; `rmdir` used when present) and `VisionTextRecognition.recognizeText` (iOS, first-party Swift plugin) or `TextRecognition.processImage` (Android, `@capacitor-mlkit/text-recognition`).

Plugins are called through the bridge's own `nativePromise`, so it works whether or not `@capacitor/core`'s JavaScript is bundled, and only declared methods are used. The engine is published once, frozen, on `window.synclifeNativeOcr`; `createDefaultPlatform()` in the unchanged UI bundle exposes it as `PlatformServices.ocrEngine` (native wins over WebAssembly). Leftover scratch copies are purged at start, before the first photo. No network and no cloud OCR. Tested with a mocked bridge (`tests/native-ocr-entry.test.ts`); **not yet run on a device** (needs the plugin dependencies, `cap add` and a phone).

`src/ocr/` maps the native results to the contract `OcrDocument` (words, confidence 0..1, pixel boxes with a top-left origin on the upright image) and returns `Result<OcrDocument>` with the same shape as the rota importer's `OcrEngine` (Stream D), so it can be passed in directly:

```ts
const ocr = await createMobileOcrEngine({ Capacitor, Filesystem, TextRecognition, VisionTextRecognition });
// ocr?.recognize({ bytes, mimeType }) -> Result<OcrDocument>; undefined in a browser
```

- iOS: JPEG, PNG, HEIC, WebP, TIFF; Vision reports the upright size; language correction is off so codes such as `E`, `L`, `OFF` and times are read literally; one confidence per line, applied to its words.
- Android: JPEG, PNG, WebP; the upright size is read from the file header (EXIF orientation applied), and a plugin that ignored EXIF is detected from the boxes.
- Errors never include recognised text. The native call cannot be interrupted; an aborted call's result is discarded.
- Wiring the iOS plugin (one-off, on a Mac, after `npx cap add ios`): add `native/ios/VisionTextRecognitionPlugin.swift` and `native/ios/SyncLifeBridgeViewController.swift` to the **App** target in Xcode, set the Bridge View Controller's custom class in `Main.storyboard` to `SyncLifeBridgeViewController`, build, then commit `ios/`. **Unverified**: the Swift was written without Xcode.

## Creating the native projects (not run in this stream)

Prerequisites: dependencies installed by the lead; for iOS a Mac with the Xcode version the Capacitor 8 update guide requires (not verified here) and CocoaPods or Swift Package Manager; for Android, Android Studio with JDK 21.

```sh
npm run build                                   # repository root: UI bundle -> apps/ui/dist
node --import tsx apps/mobile/scripts/build-web.ts   # -> apps/mobile/dist/web (webDir)
cd apps/mobile
npx cap add ios                                 # creates apps/mobile/ios
npx cap add android                             # creates apps/mobile/android
node --import tsx scripts/apply-native-config.ts   # usage strings, permissions, backup off
npx cap sync                                    # copies dist/web and plugins into both projects
npx cap open ios                                # or: npx cap open android
```

Then, by hand (one-off, after `cap add`):

- Android: add a monochrome status-bar icon `res/drawable/ic_stat_synclife` (referenced by `LocalNotifications.smallIcon`).
- iOS: leave signing set to a personal team for device testing only; nothing is uploaded.
- Commit the generated `ios/` and `android/` folders once reviewed (Capacitor treats them as source).

Debug APK without Android Studio: `cd apps/mobile/android && ./gradlew assembleDebug` (output `app/build/outputs/apk/debug/app-debug.apk`, signed with the local debug key only).

## Content-Security-Policy (ISS-053)

`build-web.ts` writes the policy as the first element after `<meta charset>` in `index.html` (Capacitor serves local files without response headers, so a meta policy is the only one). Default build (on-device OCR fallback included, no server configured):

```
default-src 'none'; script-src 'self' capacitor://localhost 'wasm-unsafe-eval'; style-src 'self' capacitor://localhost; img-src 'self' capacitor://localhost data: blob:; font-src 'self' capacitor://localhost; connect-src 'self' capacitor://localhost https://localhost; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'self' capacitor://localhost; manifest-src 'none'; base-uri 'none'; form-action 'none'
```

- No `'unsafe-inline'`, hash or nonce is needed: Capacitor 8.6.3 injects its bridge as a native user script (iOS `WKUserScript`; Android `addDocumentStartJavaScript`), not as page script. On old Android WebViews without document-start scripts it inserts an inline script right after `<head>`, **before** the meta policy, so the policy does not apply to it yet. Both paths are exercised by `verify-mobile.ts` with a stand-in bridge.
- `--no-ocr` drops `'wasm-unsafe-eval'` (strict build). `--connect-src https://sync.example.org` adds the household server to `connect-src` (build-time; `https:` origins only). `frame-ancestors` and `sandbox` are ignored in meta policies and are not used.
- The OCR worker has no policy of its own (meta policies do not reach workers); it loads only same-origin scripts (`isLocalScriptUrl`).

## Secure storage (ISS-058, ADR-020)

`native-shell.js` installs a Keychain/Keystore store on `window.synclifeNativeSecureStorage` when the bridge declares the `SecureStorage` plugin (`@aparajita/capacitor-secure-storage` 8.0.1): keys prefixed `synclife_`, iCloud sync off, `afterFirstUnlockThisDeviceOnly`. `createDefaultPlatform()` uses it in place of the browser store, with `protection: 'hardware'` on iOS and `'os'` on Android. Without the plugin (or outside iOS/Android) it uses the WebView's browser store, as the PWA does: `protection: 'non-extractable-key'`, only `persist:` keys kept, in IndexedDB inside the app's sandbox.

## Diagnostics for device tests

`build-web.ts --diagnostics` (the candidate workflow's `diagnostics` input) adds `<meta name="synclife-diagnostics" content="1">`. The shell then records up to 50 content-free events (platform, storage protection, OCR engine name, timings, failure reasons; never words, images, file paths, keys, values or tokens) on the frozen `window.synclifeDiagnostics.events()`, read with Safari Web Inspector or `chrome://inspect`. Normal builds record nothing.

## Commands (from the repository root)

```sh
node_modules/.bin/tsc --noEmit -p apps/mobile/tsconfig.json
node --import tsx --test "apps/mobile/tests/**/*.test.ts"
npm run build && node --import tsx apps/mobile/scripts/verify-mobile.ts      # Chrome checks of dist/web
node_modules/.bin/tsc --noEmit -p apps/mobile/tsconfig.plugins-check.json   # after the plugins are installed
```
