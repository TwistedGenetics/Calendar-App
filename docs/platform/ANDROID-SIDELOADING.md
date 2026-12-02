# Installing SYNC LIFE on Android from an APK

**Status:** written from the Android tooling documentation; **not yet tried on a device or in CI**. Google's developer-verification rules re-checked on 2 December 2026 (section 5). Nothing is published to Google Play. Overview of all options and costs: [DISTRIBUTION.md](DISTRIBUTION.md).

The workflow `.github/workflows/platform-candidates.yml` (job *Android APK*) builds one of two APKs:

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

How the workflow treats them: only two steps receive them, as environment variables; passwords reach `apksigner` through `env:` (never the command line or the log); the keystore is decoded with owner-only permissions into the runner's temp folder and deleted when the step ends. The workflow runs only on a push to a `candidate/**` branch or a manual run, so only people with write access can start it, and it has no pull-request trigger (secrets are never given to forks). A push build signs and verifies the APK but uploads only the manifest, never the APK.

## 3. Build

GitHub > *Actions > Platform candidates > Run workflow*, tick **upload_installers** (`android_variant` *release*). Linux runner minutes: free for public repositories on standard runners. The run's manifest (artifact `candidate-manifest`, also on the run's summary page) lists the signing certificate's SHA-256; it must match your keystore fingerprint from step 1, every time.

Download the artifact `installer-android` (kept 3 days; GitHub delivers it as a zip, unzip it) to get `SyncLife-release-<run>.apk`. Check: `sha256sum SyncLife-release-<run>.apk` must print the SHA-256 listed for *android* in the manifest.

## 4. Install on the phone

- **From the phone:** copy the APK to the phone (cable, or your own cloud drive), open it in *Files*. Android asks to allow that app to install apps: *Settings > Apps > Special app access > Install unknown apps >* (Files or your browser) *> Allow*. Google Play Protect may warn about an unknown developer; choose *More details > Install anyway*. Afterwards switch *Install unknown apps* off again.
- **From a computer:** enable *Developer options > USB debugging*, then `adb install -r SyncLife-release-<run>.apk`.
- **Updates:** install the newer APK the same way. Same key and a higher `versionCode`: Android updates in place and keeps the data. "App not installed" or "package conflicts with an existing package" means a different key (for example a debug APK over a release one): uninstall first.

## 5. Android developer verification (rules checked 2 December 2026)

Google now requires apps on **certified Android devices** to be registered by verified developers, "regardless of your app's download source" ([developer guide](https://developer.android.com/developer-verification/guides)):

- **When:** enforcement started on **30 September 2026** in the first countries (the guide lists Brazil, Indonesia, Singapore and Thailand; the [support page](https://support.google.com/android-developer-console/answer/16561738?hl=en) lists Indonesia, Singapore and Thailand). It expands "globally for all apps on certified Android devices in **2027**". The UK is not named and no UK date is given, so it is expected in 2027.
- **`adb install` stays open:** "ADB workflow and experience stays the same" (guide); "Developers and power users can still use Android Debug Bridge (ADB) to build, test, and install modified or unverified apps" on their own devices (support page). This is the zero-sign-up route for two phones.
- **Free limited-distribution account (students, hobbyists, personal use):** no fee and no government ID. The users "accept invitation to install from a developer you know". Device cap: **20** per the [19 March 2026 announcement](https://developer.android.com/blog/posts/android-developer-verification-balancing-openness-and-choice-with-safety?hl=en) and the support page, **50** per the developer guide. Either covers a household. This is an Android Developer Console account (an external service: owner approval), and the app's signing key gets registered there, so keep using the same owner keystore.
- **Full-distribution account:** US$25 one-off plus identity verification. Not needed here.
- **Advanced flow for unverified apps** (available from August 2026, per the announcement): a one-time setup on the phone. Enable developer mode, confirm that nobody is coaching you, restart and re-authenticate, wait one day, then confirm with fingerprint, face or PIN. Installs from unverified developers can then be allowed for 7 days or indefinitely; each install still shows a warning with *Install Anyway*.

**For SYNC LIFE (owner decides before UK enforcement in 2027):**

1. **`adb install -r SyncLife-release-<run>.apk`** from a computer for every install and update. No account, but it needs a computer and USB debugging each time.
2. **Free limited-distribution account**, register the package name and the owner keystore's certificate, and invite both phones. Taps-only installs and updates continue. Needs the real app ID (ISS-023) first.
3. **Advanced flow** on each phone (one-time, one-day wait), then install the APK from Files as in section 4.

Until enforcement reaches the UK, section 4 works as written.

## Unverified until run in CI or on a phone

`cap add android` with Capacitor 8 (minSdk 24, target 36), the native OCR registration (`dist/web/native-ocr.js` finding `TextRecognition` through `Capacitor.PluginHeaders`; tested with a mocked bridge only), the debug and release Gradle builds, `zipalign -P 16` on the runner's build-tools, `apksigner` signing and verification, installation and in-place update on a real device, Keystore token storage across updates, exact-alarm reminders, and the ML Kit OCR plugin.
