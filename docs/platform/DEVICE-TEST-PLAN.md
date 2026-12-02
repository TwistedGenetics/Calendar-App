# Device test plan: native OCR, mobile CSP and secure storage (ISS-029, ISS-053, ISS-058)

**Status:** prepared on 2 Dec 2026; **not run**. Everything here uses the SYNTHETIC printouts in [`device-test/printouts/`](device-test/printouts/). **Never photograph a real rota** for these tests (Phase 4 gate). Running it needs the owner's approval: only the owner's manual run of `.github/workflows/platform-candidates.yml` uploads installers. The plugin dependencies are already pinned by the lead in `apps/mobile/package.json`.

## What only a device can confirm

The Chrome checks (`apps/mobile/scripts/verify-mobile.ts`, 19 checks) cover the built web folder at the Android origin with a stand-in bridge. They cannot show:

1. **iOS WKWebView with the `capacitor://localhost` origin:** the CSP's `'self'` and the listed `capacitor://localhost`; scripts, the OCR worker and `fetch` of `capacitor://localhost/...`; `'wasm-unsafe-eval'` in WebKit.
2. **Android System WebView:** the real bridge injection (`addDocumentStartJavaScript`, or the inline fallback on old WebViews) under our meta policy, with 0 violations.
3. **Apple Vision** (first-party Swift plugin, `VisionTextRecognition`) and **ML Kit** (`@capacitor-mlkit/text-recognition` 8.2.2, `TextRecognition`): plugin names and method headers as the bridge reports them, and real recognition of the printouts.
4. **Keychain / Keystore** through `@aparajita/capacitor-secure-storage` 8.0.1: values survive an app restart, `clear()` removes them, iOS items are not synced to iCloud.
5. **The WebAssembly fallback** on phones: Web Workers from `capacitor://`/`https://localhost`, time and memory for a photo.
6. **Camera, photo library and Files** pickers delivering the image; HEIC from the iPhone camera.

## Builds for the test

| | iPhone | Android phone |
| --- | --- | --- |
| Workflow (one run builds both) | *Actions > Platform candidates > Run workflow*: `upload_installers` **ticked**, `diagnostics` **ticked**, `ios_configuration` **Debug** | Same run: `android_variant` **debug** |
| What it adds | `build-web.ts --diagnostics` (content-free events on `window.synclifeDiagnostics`); a Debug app is inspectable with Safari Web Inspector | Same; a debug APK is inspectable at `chrome://inspect` |
| Install | SideStore with a free Apple ID ([IOS-SIDELOADING.md](IOS-SIDELOADING.md)) | `adb install -r SyncLife-debug-<run>.apk` ([ANDROID-SIDELOADING.md](ANDROID-SIDELOADING.md)) |
| Native OCR | Vision needs the one-off Xcode wiring of `apps/mobile/native/ios/*.swift` (apps/mobile/README.md) and the `ios/` project committed. **Until then the iPhone uses the WebAssembly fallback**; test both when possible | ML Kit is a normal Capacitor plugin: present after `cap sync` |

Diagnostics builds are for these tests only; do not use them day to day. They may be built without `SYNCLIFE_SERVER_ORIGIN`: the apps then show the demo household, which is all these tests need (no sign-in, no server). A run that uploads installers *without* `diagnostics` needs the server origin and stops at once without it.

## Printouts (synthetic)

Print the PDFs on A4 (or show the PNGs full screen on another device). `expected.json` lists every printed cell.

| Printout | Who to view as | Expected review |
| --- | --- | --- |
| `rota-a-jamie-week` (week of Mon 7 Dec 2026) | Jamie (default) | 5 days: Mon 7 Dec **Day 08:00-16:00**; Tue 8 Dec **Night 22:00-06:00**; Wed 9 Dec **Night 22:00-06:00**; Thu 10 Dec **Off (rest day)**; Fri 11 Dec **Day 08:00-16:00** |
| `rota-b-sam-fortnight` (Mon 28 Dec 2026 to Sun 10 Jan 2027) | Sam (*Settings > Viewing as > Sam*) | Sam's row only ("SAM R."): OFF, L, OFF, OFF, D, OFF, N, D, **D\* with "08:00-?"** (handwritten change: end time unknown, must be flagged, never guessed), L, **AL** (annual leave), N, OFF, N. No colleague's row imported. The year change in January is read correctly. |

"Already added" or "Changed" labels depend on the demo calendar and the phone's date, so judge only dates, codes and times.

## Test cases

Record each result in the table at the end. The device's own date is fine.

| ID | Steps | Pass when |
| --- | --- | --- |
| DT-01 Launch | Install, open. Switch Day/Night in Settings. | The approved look (as `docs/design/approved` mobile screens); no blank or unstyled screen. |
| DT-02 Policy in force | Inspector console: `document.querySelector('meta[http-equiv="Content-Security-Policy"]').content`; then `eval('1')`; read the console from launch. | The policy is the one in [platform REPORT](REPORT.md) (sprint 4); `eval` throws EvalError; **no** "Content Security Policy" message from launch to the end of the tests. |
| DT-03 Shell registration | Inspector: `synclifeDiagnostics.events()` | First event: `platform` ios/android; `storage` `native hardware` (iOS) or `native os` (Android); `ocr` = the engine name (`apple-vision (accurate)`, `google-mlkit-text-v2 (latin)`) or `plugin-missing` (then the WebAssembly fallback is used). |
| DT-04 Secure storage | Inspector: `await synclifeNativeSecureStorage.set('persist:device-test','synthetic')`. Force-quit the app, reopen, run `await synclifeNativeSecureStorage.get('persist:device-test')`, then `await synclifeNativeSecureStorage.clear()` and `get` again. | `'synthetic'` after the restart; `null` after `clear()`. iPhone: no iCloud Keychain sync of the item (it is written with sync off; check *Settings > Passwords* does not show it). |
| DT-05 Printout A, good light | *Rota Import > Take photo*, flat, filling the frame, daylight. | The review lists the 5 expected days with codes and times; any value the app is unsure of is marked *Check this*; nothing wrong is presented as certain. |
| DT-06 Printout A, hard conditions | Repeat at about 30 degrees, in dim light, with a shadow across the page. | Either correct, or the uncertain cells are flagged, or "couldn't be read". **Fail:** a wrong code, date or time shown as certain. |
| DT-07 Printout B | View as Sam, photograph printout B. | Sam's 14 days as expected; the `D*`/`08:00-?` day flagged with the end time unknown; AL as leave; no other row. |
| DT-08 From a file | Save the PNG of printout A to Photos/Files (from this repository, not a camera photo of a real rota); *Choose file*. | As DT-05. |
| DT-09 HEIC (iPhone) | Camera set to *High Efficiency*; repeat DT-05. | As DT-05 (Vision reads HEIC itself). |
| DT-10 Offline | Airplane mode; repeat DT-05. | As DT-05: reading never needs the network. |
| DT-11 Fallback engine | If DT-03 shows `plugin-missing`: repeat DT-05 and DT-06. | As DT-05/06 under the policy (no violation), within about 15 s. |
| DT-12 Time and memory | From `synclifeDiagnostics.events()` after DT-05...DT-11: `ms` of each `ocr` event. | Native engine under 5 s per photo; fallback under 15 s; the app never closes itself. |
| DT-13 No copies left | Android debug build: `adb shell run-as <app id> ls cache/synclife-ocr` after a read. | Empty (the scratch copy is deleted after every call). iPhone: not checkable without Xcode; skip. |

## Collecting results without personal data

- Only the synthetic printouts are used, so screenshots of the review screen are fine to share.
- Diagnostics: in Safari Web Inspector (Mac: *Develop > [iPhone] > SYNC LIFE*) or `chrome://inspect` (Android: *Inspect*), run `copy(JSON.stringify(synclifeDiagnostics.events(), null, 2))` and paste it into the results. These events contain no words, images, file paths, keys, values or tokens (enforced by `apps/mobile/tests/shell.test.ts`).
- Do not enable Capacitor's own logging (`loggingBehavior` stays `none`): it would log plugin arguments, including secure-storage values. Do not share `adb bugreport` output, the SideStore pairing file, or screenshots that show notifications or the Apple ID.
- Without a Mac (iPhone): record what the review screen shows (DT-05...DT-11) and skip DT-02...DT-04 and DT-12; say so in the results.

## Pass / fail

- **Pass (release candidate):** DT-01...DT-05, DT-07, DT-08 and DT-10 pass on both phones; DT-06 never shows a confident wrong value; DT-02 shows no CSP violation; DT-04 persists and clears.
- **Blocking failure:** any CSP violation that stops the app, a plugin that crashes the app, a confident wrong value, a token or value visible outside the Keychain/Keystore, or a scratch copy left behind.
- **Not blocking (record and continue):** slow reads within the limits, flagged cells that a human resolves in the review.

## Results template

| ID | iPhone (model, iOS) | Android (model, version, WebView) | Notes |
| --- | --- | --- | --- |
| DT-01 | | | |
| DT-02 | | | |
| ... | | | |
