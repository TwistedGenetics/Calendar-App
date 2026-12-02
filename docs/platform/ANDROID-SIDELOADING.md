# Installing SYNC LIFE on Android from an APK

**Status:** written from the Android tooling documentation; **not yet tried on a device or in CI**. Nothing is published to Google Play. Overview of all options and costs: [DISTRIBUTION.md](DISTRIBUTION.md).

The workflow `.github/workflows/platform-android.yml` (manual only) builds one of two APKs:

| | Owner-signed release (recommended) | Debug (fallback) |
| --- | --- | --- |
| When | The four keystore secrets exist and *release* is chosen | No secrets, or *debug* chosen |
| Signed with | **Your own** key, the same every time | A debug key created on that runner, different every run |
| Updates | Each new APK installs over the last one and **keeps the data** | Cannot update an APK from another run: uninstall first (local data lost) |
| Web view debugging | Off | On (Capacitor default for debug builds) |

Each run sets `versionCode` to the workflow run number, so updates never go "down" a version (Android refuses downgrades).

## 1. Create your signing key (once)

On any computer with a JDK (Android Studio includes one):

```sh
keytool -genkeypair -v -storetype PKCS12 -keystore synclife-release.keystore \
  -alias synclife -keyalg RSA -keysize 4096 -validity 10000
```

Pick a strong password; with PKCS12 the key password is the same as the store password. Then:

- **Back up** `synclife-release.keystore` and the password together, offline (for example in a password manager). If the key is lost, later builds can no longer update the installed app: it must be uninstalled and its local data is lost.
- **Never commit** the keystore or put the password in any file in the repository.
- Note its fingerprint for later checks: `keytool -list -v -keystore synclife-release.keystore -alias synclife` (line *SHA256*).

## 2. Add the repository secrets (once)

GitHub > repository *Settings > Secrets and variables > Actions > New repository secret*:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The keystore as one base64 line: macOS `base64 -i synclife-release.keystore \| tr -d '\n'`, Linux `base64 -w0 synclife-release.keystore` |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore password |
| `ANDROID_KEY_ALIAS` | `synclife` (or the alias you chose) |
| `ANDROID_KEY_PASSWORD` | Optional; only if the key password differs (not with PKCS12) |

Or with the GitHub CLI: `base64 -w0 synclife-release.keystore | gh secret set ANDROID_KEYSTORE_BASE64`, then `gh secret set ANDROID_KEYSTORE_PASSWORD` (it prompts).

How the workflow treats them: only two steps receive them, as environment variables; passwords reach `apksigner` through `env:` (never the command line or the log); the keystore is decoded with owner-only permissions into the runner's temp folder and deleted when the step ends. The workflow is manual, so only people with write access can run it, and secrets are never given to pull requests from forks.

## 3. Build

GitHub > *Actions > Platform Android (manual APK) > Run workflow* (variant *release*). Linux runner minutes: free for public repositories on standard runners. The log prints the signing certificate's SHA-256; it must match your keystore fingerprint from step 1, every time.

Download the artifact (kept 7 days): `SyncLife-release-<run>.apk` and `SHA256SUMS.txt`. Check: `sha256sum -c SHA256SUMS.txt`.

## 4. Install on the phone

- **From the phone:** copy the APK to the phone (cable, or your own cloud drive), open it in *Files*. Android asks to allow that app to install apps: *Settings > Apps > Special app access > Install unknown apps >* (Files or your browser) *> Allow*. Google Play Protect may warn about an unknown developer; choose *More details > Install anyway*. Afterwards switch *Install unknown apps* off again.
- **From a computer:** enable *Developer options > USB debugging*, then `adb install -r SyncLife-release-<run>.apk`.
- **Updates:** install the newer APK the same way. Same key and a higher `versionCode`: Android updates in place and keeps the data. "App not installed" or "package conflicts with an existing package" means a different key (for example a debug APK over a release one): uninstall first.

## 5. Coming change: Android developer verification

Google is requiring apps on certified Android devices to come from **verified developers**, also outside Google Play: enforcement starts on 30 September 2026 in Indonesia, Singapore and Thailand, and is planned **globally in 2027** ([Google support](https://support.google.com/android-developer-console/answer/16561738?hl=en)). Installs with **ADB stay possible**, a free *limited distribution* account (no fee, no government ID) covers up to 20 devices, and Google describes an advanced flow for users to install unverified apps after a one-time setup. Before enforcement reaches the UK the owner should decide between `adb install` and registering the signing key in a free limited-distribution account (an external service: owner approval needed).

## Unverified until run in CI or on a phone

`cap add android` with Capacitor 8 (minSdk 24, target 36), the debug and release Gradle builds, `zipalign -P 16` on the runner's build-tools, `apksigner` signing and verification, installation and in-place update on a real device, Keystore token storage across updates, exact-alarm reminders, and the ML Kit OCR plugin.
