# @synclife/mobile

**Owner:** Stream E (Platform), branch `feature/platform`.

Capacitor iOS/Android shell around the built `apps/ui` bundle. Design notes and verification status: [docs/platform/REPORT.md](../../docs/platform/REPORT.md).

No signing, store submission, TestFlight, public installer or paid service without owner approval (ROADMAP Phase 6 gate). Only local debug builds are described here.

## Files

| Path | Purpose |
| --- | --- |
| `capacitor.config.ts` | App id (placeholder `com.example.synclife`), `webDir: ../ui/dist`, logging off, https scheme, no cleartext, no external navigation, native HTTP/cookie patching off |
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

## Creating the native projects (not run in this stream)

Prerequisites: dependencies installed by the lead; for iOS a Mac with the Xcode version the Capacitor 8 update guide requires (not verified here) and CocoaPods or Swift Package Manager; for Android, Android Studio with JDK 21.

```sh
npm run build                                   # repository root: UI bundle -> apps/ui/dist
cd apps/mobile
npx cap add ios                                 # creates apps/mobile/ios
npx cap add android                             # creates apps/mobile/android
node --import tsx scripts/apply-native-config.ts   # usage strings, permissions, backup off
npx cap sync                                    # copies apps/ui/dist and plugins into both projects
npx cap open ios                                # or: npx cap open android
```

Then, by hand (one-off, after `cap add`):

- Android: add a monochrome status-bar icon `res/drawable/ic_stat_synclife` (referenced by `LocalNotifications.smallIcon`).
- iOS: leave signing set to a personal team for device testing only; nothing is uploaded.
- Commit the generated `ios/` and `android/` folders once reviewed (Capacitor treats them as source).

Debug APK without Android Studio: `cd apps/mobile/android && ./gradlew assembleDebug` (output `app/build/outputs/apk/debug/app-debug.apk`, signed with the local debug key only).

## Commands (from the repository root)

```sh
node_modules/.bin/tsc --noEmit -p apps/mobile/tsconfig.json
node --import tsx --test "apps/mobile/tests/**/*.test.ts"
node_modules/.bin/tsc --noEmit -p apps/mobile/tsconfig.plugins-check.json   # after the plugins are installed
```
