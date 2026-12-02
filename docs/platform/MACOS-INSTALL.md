# Installing the SYNC LIFE desktop app on a Mac (no Apple Developer membership)

**Status:** configuration prepared; **never built or run**: Electron and electron-builder are not installed in the build environment, and the candidate workflow has not been run. Apple's rules below were checked on **2 December 2026**. Overview of all install routes: [DISTRIBUTION.md](DISTRIBUTION.md).

## What gets built

`apps/desktop/electron-builder.json` produces `SYNC-LIFE-<version>-arm64-adhoc.dmg` for Apple Silicon:

- The **.app is ad-hoc signed** (`mac.identity: "-"`). That signature uses no certificate, Team ID or Apple account. It is still needed: on Apple Silicon "the operating system enforces that any executable must be signed before it's allowed to run ... a simple ad-hoc signature is sufficient", but such binaries "cannot pass through Gatekeeper" ([Apple, macOS 11 release notes](https://developer.apple.com/documentation/macos-release-notes/macos-big-sur-11_0_1-universal-apps-release-notes)). electron-builder 26 never applies an ad-hoc signature unless asked: "`null`: skip signing entirely. `"-"`: opt in to ad-hoc signing explicitly" ([electron-builder v26 mac](https://www.electron.build/v26/docs/mac)). Skipping signing would leave the repackaged Electron bundle with a broken signature, which macOS reports as "damaged", with no Open Anyway button.
- Hardened runtime is off. electron-builder 26 requires that, or a `disable-library-validation` entitlement, for ad-hoc signatures. It is not notarised, the DMG itself is not signed, and nothing is published (`--publish never`).
- Electron fuses: no `ELECTRON_RUN_AS_NODE`, no `NODE_OPTIONS` or inspector arguments, asar integrity on, app loaded only from the asar, cookie encryption on; `resetAdHocDarwinSignature` re-signs after the fuses are flipped.
- On-device rota OCR is included (ADR-014): `dist/ui/ocr/`, CSP `script-src 'self' 'wasm-unsafe-eval'`. Build with `node apps/desktop/scripts/build.mjs --no-ocr` for the strict variant.

**Dependencies to approve** (already listed in `apps/desktop/package.json`; the lead pins them in the lockfile): `electron` 45.5.0 and `electron-builder` 26.18.1 (dev only; nothing from `node_modules` ships in the app).

## Build

- **CI:** `.github/workflows/platform-candidates.yml`, job *macOS arm64 DMG*. It packages the DMG and checks `codesign --verify --deep --strict`, `Signature=adhoc`, no Team ID, an arm64 executable, `app.asar`, the Electron fuses and `hdiutil verify`. A push to a `candidate/**` branch uploads only the manifest (size, SHA-256, checks); the DMG is uploaded (artifact `installer-macos`, kept 3 days) only when the owner runs the workflow by hand with **upload_installers** ticked. Standard macOS runners are free for public repositories (ISS-024 applies only if the repository becomes private).
- **On a Mac:** `npm ci && npm run build && node apps/desktop/scripts/build.mjs --connect-src https://your-server.example && cd apps/desktop && npx electron-builder --config electron-builder.json --mac dmg --arm64 --publish never`. Without `--connect-src` the app can reach no server and shows the demo only (the candidate workflow passes `SYNCLIFE_SERVER_ORIGIN`).

Check the download (GitHub delivers the artifact as a zip; unzip it first): `shasum -a 256 SYNC-LIFE-*-arm64-adhoc.dmg` must print the SHA-256 listed for *macos* in the run's `candidate-manifest`.

## Install and first launch (macOS 15 Sequoia and later)

1. Open the DMG, drag **SYNC LIFE** to *Applications*, eject the DMG.
2. Double-click SYNC LIFE once. macOS refuses because it cannot check the app for malicious software. Click **Done** (not *Move to Trash*).
3. Open **System Settings > Privacy & Security**, scroll to *Security*: "SYNC LIFE was blocked to protect your Mac." Click **Open Anyway**, confirm **Open Anyway** again and enter your Mac password.

Since macOS Sequoia, Control-click > Open no longer works for this. Apple: "users will no longer be able to Control-click to override Gatekeeper when opening software that isn't signed correctly or notarized. They'll need to visit System Settings > Privacy & Security" ([Apple developer news, 6 Aug 2024](https://developer.apple.com/news/?id=saqachfa)). The three-step override (warning, *Open Anyway*, authentication) is described in [The Eclectic Light Company, 1 Oct 2024](https://eclecticlight.co/2024/10/01/living-without-notarization/). It is needed once per downloaded version.

### Alternative: remove the download quarantine (Terminal)

Only for a DMG whose checksum you have verified:

```sh
xattr -dr com.apple.quarantine "/Applications/SYNC LIFE.app"
```

This removes the "downloaded from the internet" mark, so Gatekeeper does not run its first-launch check at all. That is why it works, and also why it should be used only for a file you trust ([Eclectic Light](https://eclecticlight.co/2024/10/01/living-without-notarization/) calls it "a potentially dangerous workaround"). It does **not** fix a broken signature. Never turn Gatekeeper or System Integrity Protection off for this app.

### If macOS says the app "is damaged and can't be opened"

That means the signature does not match the bundle: a modified app, or a build made without the ad-hoc signature. Do not try to bypass it. Download the artifact again or rebuild, then check with `codesign --verify --deep --strict --verbose=2 "/Applications/SYNC LIFE.app"`.

## After installing

- **Updates:** install the new DMG over the old app. Data stays in the app's user-data folder under `~/Library/Application Support/` (exact folder name unverified until built). Each new download needs the first-launch steps again.
- **Keychain (expected, unverified):** the sync session token is encrypted with Electron `safeStorage`, which keeps its key in the login Keychain. An ad-hoc signature identifies one exact build, so after an update macOS may ask whether SYNC LIFE may use "SYNC LIFE Safe Storage". Choose *Always Allow*. If access is refused, the app signs in again; it never stores the token unencrypted.
- **Notifications:** macOS asks on first use; reminders fire while the app runs (it stays in the Dock).

## Unverified until run on a Mac

The electron-builder output (ad-hoc seal over the whole bundle, fuse flip then re-sign), Gatekeeper's exact dialogs on macOS 15 and 26 for this app, the Keychain prompt after updates, `app://` with Web Workers and WebAssembly OCR inside real Electron 45 (verified in Chrome 158 through the same protocol handler, not in Electron), notifications, and the window chrome.
