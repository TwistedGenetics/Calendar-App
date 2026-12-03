# Installing SYNC LIFE (Beta 1)

**For:** the owner and partner, no developer knowledge needed. **Status (3 Dec 2026):** the four packages have been built and checked by the build workflow (first candidate run, 2 Dec); **none has been installed on a real Mac or phone yet**, so the steps below come from the build configuration and each tool's own documentation. Tell the lead where a step does not match what you see. No paid Apple or Google account is needed, and nothing is published to a store.

**Beta 1 uses demo data.** The apps open a fictional household (made-up people and shifts) so you can try everything safely. It is not connected to a server: nothing you enter is shared between devices, and **the demo starts again from scratch each time you close and reopen the app** (only your display choices, such as Day/Night, are remembered). Rota photos are read on the device and never uploaded. Use only the synthetic printouts in `docs/platform/device-test/printouts/` for photo tests, not a real rota.

## Step 1: download the packages (once, on a computer)

1. Open the link the lead sends you. It is a page on github.com for one *Platform candidates* run on a `beta/...` branch. (Or: https://github.com/TwistedGenetics/Calendar-App/actions/workflows/platform-candidates.yml and click the newest run with a green tick whose branch starts with `beta/`.)
2. Sign in to GitHub if asked. Downloads are only offered when you are signed in.
3. Scroll to **Artifacts** at the bottom and click **SyncLife-Beta-1** (the name ends with the beta's name). Your browser downloads one zip, about 190 MB. It is kept for 14 days.
4. Unzip it (double-click on a Mac). Inside:

| File | For |
| --- | --- |
| `SYNC-LIFE-0.1.0-arm64-adhoc.dmg` | Mac with Apple Silicon (M1 or later) |
| `SyncLife-debug-<number>.apk` (or `SyncLife-release-<number>.apk`) | Android phone |
| `SyncLife-unsigned-Release.ipa` | iPhone |
| `SyncLife-pwa.zip` | The web app, to try in a browser on the Mac |
| `SHA256SUMS.txt`, `candidate-manifest.md`, `INSTALL.md` | Checksums, what the build checked, and this guide |

5. Optional check that nothing was damaged in the download. Mac: open *Terminal*, type `cd ` (with a space), drag the unzipped folder into the window, press Return, then run `shasum -a 256 -c SHA256SUMS.txt`. Every line should end with `OK`.

## Mac

1. Double-click the `.dmg`. Drag **SYNC LIFE** onto **Applications**. Eject the disk image.
2. Open **SYNC LIFE** from Applications. macOS says it cannot check the app (it is not from the App Store and not notarised, because that needs a paid Apple membership). Click **Done**. Do not move it to the Bin.
3. Open **System Settings > Privacy & Security** and scroll down to **Security**. Next to the message about SYNC LIFE, click **Open Anyway**, confirm, and enter your Mac password. Apple's guide: [Open a Mac app from an unknown developer](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unidentified-developer-mh40616/mac); the button is there for about an hour after step 2, so repeat step 2 if it has gone.
4. From then on it opens normally. A new version needs steps 2 and 3 once more.

Right-click > Open no longer gets past this on macOS 15 and later ([Apple, 6 Aug 2024](https://developer.apple.com/news/?id=saqachfa)); use System Settings as above. If macOS says the app is "damaged", the download is broken: download again. More: [MACOS-INSTALL.md](platform/MACOS-INSTALL.md).

## Android phone

1. Get the `.apk` onto the phone: connect the phone by USB cable and copy it to *Downloads*, or put it in your own cloud drive and download it on the phone.
2. On the phone open the **Files** app, go to *Downloads*, tap the `.apk`.
3. Android asks whether Files may install apps: tap **Settings**, switch on **Allow from this source**, go back, tap **Install**.
4. If Play Protect says it does not recognise the developer: **More details > Install anyway**.
5. Open **SYNC LIFE**. Afterwards you can switch *Allow from this source* off again (*Settings > Apps > Special app access > Install unknown apps*).

**Good to know:** to read rota photos, the Android app uses Google's ML Kit text recognition. It runs on the phone and the photo is not uploaded, but ML Kit is Google's own software under [Google's ML Kit terms](https://developers.google.com/ml-kit/terms), and Google documents that it sends usage metrics (such as device model, app and timings) to Google. The Mac, iPhone and web packages do not include it.

A `debug` APK cannot be installed over one from a different build: uninstall the old one first (demo data only, so nothing is lost). More: [ANDROID-SIDELOADING.md](platform/ANDROID-SIDELOADING.md).

## iPhone

Apple only lets apps from outside the App Store run when they are signed with an Apple ID. With a **free** Apple ID that works, with three things to know first:

- **A computer is needed for the first set-up** (either route below).
- **The app stops opening after 7 days** unless it is refreshed. Refreshing means signing it again for another 7 days; it takes a moment and **keeps the app and its data**. If it lapses, refresh and it opens again.
- A free Apple ID can keep 3 such apps on a phone at a time. No paid membership is needed or used.

### Route A (recommended): SideStore, refreshes on the phone itself

SideStore is a free, open-source app that signs and refreshes other apps on the phone. It signs apps with your own Apple ID's development certificate, talks to the phone through a small VPN app (LocalDevVPN), and refreshes your apps in the background from time to time ([SideStore's own description](https://github.com/SideStore/SideStore); SideStore needs iOS 14 or later, SYNC LIFE needs iOS 15 or later).

1. **On the computer (once):** install **iloader** from [github.com/nab138/iloader](https://github.com/nab138/iloader) (Windows, macOS or Linux; on Windows install iTunes first). Connect the iPhone by cable, unlock it and tap *Trust*. Open iloader, sign in with your Apple ID, and choose **Install SideStore**. iloader also places the pairing file SideStore needs.
2. **On the iPhone (once):** install **LocalDevVPN** from the App Store. In *Settings > General > VPN & Device Management*, tap your Apple ID under *Developer App* and **Trust** it. If iOS asks, switch on *Settings > Privacy & Security > Developer Mode* (the phone restarts).
3. Get `SyncLife-unsigned-Release.ipa` onto the iPhone (AirDrop from the Mac, or iCloud Drive / Files).
4. On Wi-Fi, switch **LocalDevVPN** on, open **SideStore**, sign in with the same Apple ID, go to **My Apps**, tap **+** and choose the `.ipa`.
5. Open **SYNC LIFE**.
6. **Every few days:** on Wi-Fi with LocalDevVPN on, open SideStore and tap **Refresh All** (it also tries by itself in the background). SideStore shows the days left for each app.

The pairing file is a key to your phone's developer features: do not share it. Detail and limits: [IOS-SIDELOADING.md](platform/IOS-SIDELOADING.md).

### Route B: Xcode on a Mac, from the source code

For someone comfortable with a Mac and Terminal. Needs Xcode 26 or later (free, large download) and your free Apple ID added in *Xcode > Settings > Accounts*. Build the project from this repository and press **Run** with the iPhone connected: the exact commands are in [IOS-SIDELOADING.md](platform/IOS-SIDELOADING.md), section A. To refresh after 7 days, connect the phone and press **Run** again.

## Web app (in a browser on the Mac)

`SyncLife-pwa.zip` is the complete web app, made to be put on a web address (hosting is a later decision: [PWA-HOSTING.md](platform/PWA-HOSTING.md)). For Beta 1 you can try it on the Mac without hosting:

1. Unzip `SyncLife-pwa.zip` (you get a folder).
2. Open *Terminal*, type `cd ` (with a space), drag that folder into the window, press Return.
3. Run `python3 -m http.server 8080 --bind 127.0.0.1` and leave the window open. (The first time, macOS may offer to install Apple's command line tools: accept.)
4. In Chrome, Edge or Safari on the same Mac open **http://localhost:8080**.
5. To stop: press Control-C in Terminal.

A phone cannot install it from there: phones need a real `https://` address, and `localhost` means "this same computer". On the Mac, Chrome and Edge show an install icon in the address bar if you want it in the Dock.

## Signing out and removing

- **Sign out first** (*Settings > Account and household > Sign out*). Signing out ends this device's session on the server and wipes what the app stored on the device: Keychain items on the iPhone, Keystore-protected entries on Android, the encrypted file on the Mac, and the browser's stored keys for the PWA (ADR-020). This is tested in a browser against the real server (`scripts/ci/integrated-e2e.mjs`), but not yet on a phone or a Mac.
- **Remove:**
  - Mac: drag SYNC LIFE from *Applications* to the Bin, then delete `~/Library/Application Support/SYNC LIFE` (the encrypted store). Its key stays in *Keychain Access* as "SYNC LIFE Safe Storage" until you delete it there. (Both names follow the configured product name; to be confirmed on the first build.)
  - iPhone: delete the app (and remove it from SideStore). iOS can keep an app's Keychain items after the app is deleted, which is another reason to sign out first.
  - Android: uninstall; Android deletes the app's data and its Keystore keys.
  - PWA: remove it like any home-screen app, then clear the site's data in the browser settings.

## If something goes wrong

- Collect what the screen shows and, for the phones, the steps in the device test plan's *Collecting results without personal data*. Do not share screenshots that show other notifications, your Apple ID or real calendar entries.
- Checksum mismatch, "damaged" app, "App not installed": do not retry with a different file; download the artifact again from the same run.

## Reference: how the packages are built (three ways)

All installers come from one GitHub workflow, *Platform candidates* (`.github/workflows/platform-candidates.yml`). It never publishes anything (no release, tag, page or store). It has three modes:

- **Beta (how Beta 1 is made):** a push to a branch named `beta/<name>`, for example `beta/1`, runs every check, builds the four packages and uploads them as artifacts kept **14 days**, plus the combined `SyncLife-Beta-<name>` download used above. A package is uploaded only if every check of its platform passed. Beta packages are demo-only: the run stops if a server address is set.
- **Verify only:** a push to `candidate/<name>` (item 1 below).
- **Owner's manual run:** for packages that talk to the household server, later (items 2 to 5 below).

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

