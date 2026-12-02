# Installing SYNC LIFE

**For:** the owner. **Status (2 Dec 2026):** written from the build configuration and the tools' documentation. **No installer has been built in CI, installed or run on a device yet**; the first candidate run and the device tests ([docs/platform/DEVICE-TEST-PLAN.md](platform/DEVICE-TEST-PLAN.md)) are still to do. Nothing is published to any store or website, and no paid account is needed.

| Device | What you install | Renewal | Stays signed in | Details |
| --- | --- | --- | --- | --- |
| Mac (Apple Silicon) | `SYNC-LIFE-<version>-arm64-adhoc.dmg` | None (macOS asks once per new version) | Yes, when macOS Keychain encryption is available | [MACOS-INSTALL.md](platform/MACOS-INSTALL.md) |
| iPhone (iOS 15+) | `SyncLife-unsigned-Release.ipa`, signed on the phone with a free Apple ID | Every 7 days (SideStore refreshes it) | Yes (Keychain) | [IOS-SIDELOADING.md](platform/IOS-SIDELOADING.md) |
| Android phone | `SyncLife-release-<run>.apk` (your own key) or `SyncLife-debug-<run>.apk` | None | Yes (Android Keystore) | [ANDROID-SIDELOADING.md](platform/ANDROID-SIDELOADING.md) |
| Any browser | The web app (PWA), once it is hosted | None | Yes, with "Stay signed in" (a non-extractable key in the browser). In a Safari tab, a week without opening it signs you out (ISS-068); add it to the Home Screen to avoid that | [PWA-HOSTING.md](platform/PWA-HOSTING.md) |

Which one to choose, costs and the decisions still open: [DISTRIBUTION.md](platform/DISTRIBUTION.md).

## 1. Get the installers

All installers come from one GitHub workflow, *Platform candidates* (`.github/workflows/platform-candidates.yml`). It never publishes anything.

1. **Check a candidate (optional, nothing downloadable):** push the commit to a branch named `candidate/<anything>`, for example `candidate/2026-12-first`. The workflow runs the platform checks, builds all four candidates, verifies them and uploads only `candidate-manifest` (file names, sizes, SHA-256, signature and packaging checks, minutes) and logs.
2. **Set the household server once:** GitHub > repository *Settings > Secrets and variables > Actions > Variables > New repository variable*: name `SYNCLIFE_SERVER_ORIGIN`, value the server's address as a bare https origin, for example `https://sync.example.org` (no path). It is built into every app's network policy; the apps cannot reach any other server. The server must have a certificate that phones trust (not self-signed) and must allow the apps' origins: `capacitor://localhost` (iPhone), `https://localhost` (Android), `app://synclife` (Mac), plus the web app's address if it is hosted (Stream C's server guide). Without this variable the apps show the demo only, and a run that uploads installers stops at once with a message saying what to set (device-test runs with `diagnostics` may be demo-only).
3. **Build the installers you will install:** GitHub > *Actions > Platform candidates > Run workflow*, pick the branch, tick **upload_installers**, leave the other options as they are, *Run workflow*. Only a run started by the repository owner uploads installers; anyone else's run builds and verifies without uploading them.
   - Other options: `diagnostics` and `ios_configuration: Debug` are for the device tests only; `android_variant: debug` forces a debug-signed APK.
4. When the run is green, open it and download the artifacts within **3 days** (they are deleted after that): `installer-macos`, `installer-ios`, `installer-android`, `installer-pwa`. GitHub delivers each as a zip; unzip it.
5. **Check each file** against the run's summary page (or the `candidate-manifest` artifact): the SHA-256 must match exactly.
   - Mac: `shasum -a 256 SYNC-LIFE-*-arm64-adhoc.dmg`
   - Linux or Windows (PowerShell): `sha256sum <file>` / `Get-FileHash <file>`
   - Never install a file whose checksum differs, or one that someone sent you outside this workflow.

Runner time is free for public repositories with standard runners. The first run (2 Dec 2026) took under 6 minutes from start to finish: about 12 billed minutes counting each job rounded up, 3 of them on macOS. Each run's manifest lists its own build minutes. Sizes from that run: DMG 122 MB, APK 58 MB (debug), IPA 4.4 MB, PWA zip 3.4 MB. The IPA is small because the iPhone app is the web bundle and the 3 MB text-recognition core plus a thin native shell; it has no bundled browser engine (the Mac app does) and no ML Kit model (the Android app does).

## 2. Mac

1. Open the DMG, drag **SYNC LIFE** to *Applications*, eject the DMG.
2. Open SYNC LIFE once. macOS refuses because the app is not notarised: click **Done**.
3. *System Settings > Privacy & Security*, under *Security*: "SYNC LIFE was blocked..." > **Open Anyway**, confirm, enter your Mac password.

Needed once per new version. Do not turn Gatekeeper off. If macOS says the app is "damaged", the download is broken: download again and check the SHA-256. Details and the Terminal alternative: [MACOS-INSTALL.md](platform/MACOS-INSTALL.md).

## 3. iPhone

The IPA is unsigned; your iPhone signs it with a free Apple ID through **SideStore** (recommended), AltStore or Sideloadly. One-off setup:

1. Follow *SideStore in detail* in [IOS-SIDELOADING.md](platform/IOS-SIDELOADING.md): a computer is needed once (iloader and the pairing file), then only the phone, on Wi-Fi with LocalDevVPN switched on.
2. In SideStore: *My Apps > +*, choose `SyncLife-unsigned-Release.ipa` (Files or AirDrop).
3. First launch: *Settings > General > VPN & Device Management*, trust your Apple ID's developer profile if asked; on iOS 16+ turn on *Settings > Privacy & Security > Developer Mode* when prompted.

Free signing lasts **7 days**: SideStore refreshes the app in the background (Wi-Fi, LocalDevVPN on) or with *Refresh All*. Refreshing or installing a newer IPA with the **same Apple ID and tool** keeps the app's data. Limits of a free Apple ID (3 apps, 10 App IDs a week) are in IOS-SIDELOADING.md.

## 4. Android phone

**Once:** create your signing key and add the four repository secrets ([ANDROID-SIDELOADING.md](platform/ANDROID-SIDELOADING.md), sections 1 and 2). Back the keystore and its password up offline: without them later versions cannot update the app. Without the secrets the workflow makes a **debug** APK, which cannot update an APK from another run (uninstall first; local data is lost).

1. The run's manifest shows the APK's signing certificate SHA-256: for your own key it must be the same every time and match `keytool -list -v` from section 1.
2. Copy the APK to the phone and open it in *Files*. Allow *Install unknown apps* for that app when asked (switch it off again afterwards). If Play Protect warns about an unknown developer: *More details > Install anyway*. From a computer instead: `adb install -r SyncLife-release-<run>.apk`.
3. Updates: install the newer APK the same way; the data stays.

Google's developer verification for sideloaded apps is expected to reach the UK in 2027; the options are in ANDROID-SIDELOADING.md, section 5.

## 5. Web app (PWA)

Needs your approval of hosting first (a public HTTPS address; recommendation and steps in [PWA-HOSTING.md](platform/PWA-HOSTING.md)). The `installer-pwa` zip is the complete site, with `SHA256SUMS.txt` inside (`sha256sum -c SHA256SUMS.txt` in the unzipped folder). After it is hosted:

- **iPhone/iPad (Safari):** Share > *Add to Home Screen*.
- **Android (Chrome):** menu > *Install app* (or the install prompt).
- **Mac (Chrome or Edge):** the install icon in the address bar; Safari: *File > Add to Dock*.

Updates arrive by themselves; the app asks before reloading. Rota photos are read on the device and never uploaded.

## 6. Signing out and removing

- **Sign out first** (*Settings > Account and household > Sign out*). Signing out ends this device's session on the server and wipes what the app stored on the device: Keychain items on the iPhone, Keystore-protected entries on Android, the encrypted file on the Mac, and the browser's stored keys for the PWA (ADR-020). This is tested in a browser against the real server (`scripts/ci/integrated-e2e.mjs`), but not yet on a phone or a Mac.
- **Remove:**
  - Mac: drag SYNC LIFE from *Applications* to the Bin, then delete `~/Library/Application Support/SYNC LIFE` (the encrypted store). Its key stays in *Keychain Access* as "SYNC LIFE Safe Storage" until you delete it there. (Both names follow the configured product name; to be confirmed on the first build.)
  - iPhone: delete the app (and remove it from SideStore). iOS can keep an app's Keychain items after the app is deleted, which is another reason to sign out first.
  - Android: uninstall; Android deletes the app's data and its Keystore keys.
  - PWA: remove it like any home-screen app, then clear the site's data in the browser settings.

## 7. If something goes wrong

- Collect what the screen shows and, for the phones, the steps in the device test plan's *Collecting results without personal data*. Do not share screenshots that show other notifications, your Apple ID or real calendar entries.
- Checksum mismatch, "damaged" app, "App not installed": do not retry with a different file; download the artifact again from the same run.
