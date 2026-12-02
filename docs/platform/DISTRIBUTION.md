# Distribution options for SYNC LIFE (two-person household use)

Owner instruction (2 Dec 2026): native iOS IPA and Android APK sideloading, with free iOS signing and the PWA as alternatives; **no Apple Developer membership and no paid service without approval**. Nothing below has been published, hosted or bought, and no workflow has been run. All installers come from one workflow, `.github/workflows/platform-candidates.yml` (ISS-063): a push to a `candidate/**` branch builds and verifies everything and uploads only a manifest; installers are uploaded (kept 3 days) only when the owner runs it by hand with *upload_installers*. Owner-facing steps: [docs/INSTALL.md](../INSTALL.md). Third-party terms were re-checked on **2 December 2026** (ISS-045). Device steps: [IOS-SIDELOADING.md](IOS-SIDELOADING.md), [ANDROID-SIDELOADING.md](ANDROID-SIDELOADING.md), [MACOS-INSTALL.md](MACOS-INSTALL.md), [PWA-HOSTING.md](PWA-HOSTING.md), [apps/web/README.md](../../apps/web/README.md).

| Option | Devices | Money | Renewal | Reminders when the app is closed | Stays signed in | On-device rota OCR | Owner actions and approvals | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **PWA** (install from the browser) | iPhone (Safari: Share > Add to Home Screen), Android (Chrome: Install), Mac (Chrome/Edge install; Safari Add to Dock) | Free host; Cloudflare Pages recommended ([PWA-HOSTING.md](PWA-HOSTING.md)); a domain only if wanted | None; updates arrive through the in-app update flow | No (only while open) | **Not yet**: the non-extractable device key is ready (ADR-020, `protection: 'non-extractable-key'`); a remembered sign-in needs the sync server's proof-of-possession sessions (Stream C). Until then, sign in at each launch | **Yes, by default** (WebAssembly Tesseract on the device, ADR-014; `--no-ocr` for the strict build). About 7 MB loaded on the first photo, then cached | **Approve hosting** (a public HTTPS deployment) and the host; then deploy `apps/web/dist` | Built and verified in headless Chrome 158, including real OCR of a synthetic photo; not on devices |
| **iOS: Xcode + free Personal Team** | iPhone | Free (needs a Mac with Xcode 26+) | Every **7 days** (reconnect, Run) | Yes (local notifications) | Yes (Keychain) | Yes (Apple Vision, after the one-off plugin wiring) | Pick the real bundle ID; enable Developer Mode; trust the profile | Documented; unverified |
| **iOS: unsigned IPA + SideStore** (or AltStore / Sideloadly) | iPhone (iOS 15+) | Free; macOS Actions minutes (free on public repositories with standard runners) | Every **7 days**, refreshed by SideStore on the phone over Wi-Fi with LocalDevVPN on (AltStore: AltServer on the same Wi-Fi) | Yes | Yes, while the same Apple ID and tool are used | Yes (Apple Vision; registration prepared, plugin dependency approval pending) | **Run the candidate workflow** (*upload_installers*); a computer once for iloader and the pairing file; ideally a separate Apple ID for signing; 3 apps per free account (SideStore counts as one), 10 App IDs a week | Candidate workflow written; never run |
| **Android: owner-signed APK** (recommended for Android) | Android | Free | None; new APKs update in place | Yes (exact alarms if allowed) | Yes (Keystore) | Yes (ML Kit, bundled model; registration prepared, plugin dependency approval pending) | **Create the keystore, add 4 repository secrets**, run the candidate workflow (*upload_installers*); allow "Install unknown apps". Developer verification is expected in the UK in 2027: `adb install`, a free limited-distribution account (20 devices, no fee, no ID) or the one-time advanced flow | Candidate workflow written; never run |
| Android: debug APK | Android | Free | None | Yes | Yes | Yes | Run the candidate workflow (*android_variant* debug, or no keystore secrets); each run's APK must replace the last by uninstalling (local data lost) | Candidate workflow written; never run |
| macOS: ad-hoc signed app in a DMG | Mac (Apple Silicon) | Free | None (each new version needs Open Anyway once) | Only while running (stays in the Dock) | Yes (Keychain via safeStorage; may ask again after an update) | **Yes, by default** (same WebAssembly engine, served by `app://`; `--no-ocr` for the strict build) | Approve `electron` 45.5.0 and `electron-builder` 26.18.1; run the candidate workflow (*upload_installers*); *System Settings > Privacy & Security > Open Anyway* or `xattr -dr com.apple.quarantine` ([MACOS-INSTALL.md](MACOS-INSTALL.md)) | Config and candidate workflow written; never built |

## Future paid options (not approved; listed for completeness)

| Option | Cost | What it adds | Approval |
| --- | --- | --- | --- |
| Apple Developer Program | US$99 a year (local price varies) | Year-long signing, TestFlight for both phones, notarised macOS DMG without warnings, push notifications | Owner, before any purchase |
| Google Play developer account | US$25 once | Play internal testing track, automatic updates | Owner |
| Push for the PWA (Web Push) | Free protocol, but needs the sync server to send pushes | Reminders while closed on web | With server hosting (Phase 3) |

## Suggested path (for the owner to decide)

1. **Android phone:** owner-signed APK (one-off keystore setup, then no renewals).
2. **iPhone:** start with the **PWA** if hosting is approved (no renewals, identical look) for viewing and planning; use the **unsigned IPA with SideStore or AltStore** when reliable reminders, a remembered sign-in or Vision OCR on the phone are needed. Xcode is the fallback when a Mac is at hand.
3. **Mac:** the ad-hoc signed DMG (Open Anyway once per version), or the PWA.

## Decisions needed

1. Approve PWA hosting and pick the host (recommendation: Cloudflare Pages, see PWA-HOSTING.md) and whether to use a custom domain. Confirm on-device OCR on by default in the PWA and desktop builds (ADR-014 conditions), or ship `--no-ocr`.
2. Choose the real app ID (reverse-DNS of a domain the owner controls) to replace `com.example.synclife` before any iOS signing.
3. Create the Android keystore and add the secrets (or accept debug APKs and uninstall-on-update).
4. Approve running the candidate workflow (free on public repositories; minutes are listed in each run's manifest) and pick the iOS re-signing tool (recommendation: SideStore).
5. Whether to pursue platform-004 (a remembered sign-in for the PWA through an HttpOnly cookie from the sync server).
6. Before Android developer verification reaches the UK (2027): `adb install`, a free limited-distribution account (external service), or the advanced flow on each phone.
7. Approve the native OCR plugin dependencies (`@capacitor-mlkit/text-recognition`, `@capacitor/filesystem`; versions pinned by the lead) and a device test of Vision/ML Kit registration.
