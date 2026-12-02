# Distribution options for SYNC LIFE (two-person household use)

Owner instruction (2 Dec 2026): native iOS IPA and Android APK sideloading, with free iOS signing and the PWA as alternatives; **no Apple Developer membership and no paid service without approval**. Nothing below has been published, hosted or bought. Device steps: [IOS-SIDELOADING.md](IOS-SIDELOADING.md), [ANDROID-SIDELOADING.md](ANDROID-SIDELOADING.md), [apps/web/README.md](../../apps/web/README.md).

| Option | Devices | Money | Renewal | Reminders when the app is closed | Stays signed in | On-device rota OCR | Owner actions and approvals | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **PWA** (install from the browser) | iPhone (Safari: Share > Add to Home Screen), Android (Chrome: Install), Mac (Chrome/Edge install; Safari Add to Dock) | Free host (for example GitHub Pages for a public repository, Cloudflare Pages free tier); a domain only if wanted | None; updates arrive through the in-app update flow | No (only while open) | **No**: memory-only tokens, sign in at each launch (proposal platform-004) | Browser OCR from Stream D (needs `--allow-wasm`) | **Approve hosting** (a public HTTPS deployment) and the host; then deploy `apps/web/dist` | Built and verified in headless Chromium; not on devices |
| **iOS: Xcode + free Personal Team** | iPhone | Free (needs a Mac with Xcode 26+) | Every **7 days** (reconnect, Run) | Yes (local notifications) | Yes (Keychain) | Yes (Apple Vision, after the one-off plugin wiring) | Pick the real bundle ID; enable Developer Mode; trust the profile | Documented; unverified |
| **iOS: unsigned IPA + Sideloadly / AltStore / SideStore** | iPhone | Free; macOS Actions minutes (free on public repositories with standard runners) | Every **7 days**, by the tool (AltServer on the same Wi-Fi; SideStore on the phone) | Yes | Yes, while the same Apple ID and tool are used | Yes | **Run `platform-ios.yml`**; choose a tool; ideally a separate Apple ID for signing; max 3 sideloaded apps (the tool counts as one) | Workflow written; never run |
| **Android: owner-signed APK** (recommended for Android) | Android | Free | None; new APKs update in place | Yes (exact alarms if allowed) | Yes (Keystore) | Yes (ML Kit, bundled model) | **Create the keystore, add 4 repository secrets**, run `platform-android.yml`; allow "Install unknown apps"; developer verification reaches the UK in 2027 (ADB or a free limited-distribution account) | Workflow written; never run |
| Android: debug APK | Android | Free | None | Yes | Yes | Yes | Run the workflow; each run's APK must replace the last by uninstalling (local data lost) | Workflow written; never run |
| macOS: unsigned DMG (existing) | Mac (Apple Silicon) | Free | None | Only while running (stays in the Dock) | Yes (Keychain via safeStorage) | Via the rota importer | Run `platform-build.yml`; open past Gatekeeper (*System Settings > Privacy & Security > Open Anyway*) | Workflow written; never run |

## Future paid options (not approved; listed for completeness)

| Option | Cost | What it adds | Approval |
| --- | --- | --- | --- |
| Apple Developer Program | US$99 a year (local price varies) | Year-long signing, TestFlight for both phones, notarised macOS DMG without warnings, push notifications | Owner, before any purchase |
| Google Play developer account | US$25 once | Play internal testing track, automatic updates | Owner |
| Push for the PWA (Web Push) | Free protocol, but needs the sync server to send pushes | Reminders while closed on web | With server hosting (Phase 3) |

## Suggested path (for the owner to decide)

1. **Android phone:** owner-signed APK (one-off keystore setup, then no renewals).
2. **iPhone:** start with the **PWA** if hosting is approved (no renewals, identical look) for viewing and planning; use the **unsigned IPA with SideStore or AltStore** when reliable reminders, a remembered sign-in or Vision OCR on the phone are needed. Xcode is the fallback when a Mac is at hand.
3. **Mac:** the unsigned DMG, or the PWA.

## Decisions needed

1. Approve PWA hosting and pick the host (and whether to use a custom domain).
2. Choose the real app ID (reverse-DNS of a domain the owner controls) to replace `com.example.synclife` before any iOS signing.
3. Create the Android keystore and add the secrets (or accept debug APKs and uninstall-on-update).
4. Approve running the workflows (macOS minutes) and pick the iOS re-signing tool.
5. Whether to pursue platform-004 (a remembered sign-in for the PWA through an HttpOnly cookie from the sync server).
