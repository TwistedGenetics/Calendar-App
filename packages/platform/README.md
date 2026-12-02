# @synclife/platform

**Owner:** Stream E (Platform), branch `feature/platform`. Only this stream edits this folder.

`PlatformServices` implementations (contract `@synclife/contracts` v0.2.0): file picker, camera, secure storage and notifications. Shells live in `apps/desktop` (Electron) and `apps/mobile` (Capacitor). Full design notes and the security checklist: [docs/platform/REPORT.md](../../docs/platform/REPORT.md).

| Factory | Runtime | Secure storage | Notifications (`deliversWhenClosed`) | Camera |
| --- | --- | --- | --- | --- |
| `createWebPlatform()` | Browser / PWA | Memory only (never localStorage, sessionStorage, IndexedDB, cookies) | Notification API + in-page timer (only while the tab is open; `false`) | `<input capture="environment">` where supported |
| `createElectronPlatform(bridge)` | Electron renderer | Main process, Electron `safeStorage` (macOS Keychain) | Main-process timer + native notification (only while the app runs; `false`) | Not offered |
| `createCapacitorPlatform(plugins)` | iOS / Android | Keychain / Android Keystore plugin (not Capacitor Preferences) | OS-scheduled local notifications (`true`) | Camera plugin |
| `createDefaultPlatform()` | Auto | Electron bridge if present, otherwise web | | |

Rules shared by every adapter:

- Accept filters are validated and limited to supported types (images, PDF, CSV, XLSX). Picked files must match their accept filter, are capped at 25 MiB by default and, for binary formats, their content must match the declared type.
- `privacy: 'hide-details'` replaces the title and body with a generic message before anything reaches the operating system (or crosses Electron IPC). Unknown privacy values fail closed.
- Errors are `PlatformError` with a contract `PlatformErrorCode` (v0.2, platform-001; the codes are imported from `@synclife/contracts`, never redefined). `toPlatformErrorShape(error)` gives the UI a plain `{ code, message }`; messages never contain tokens, file contents or notification text. Nothing in `src` logs.

## SecureStorage contract for the sync session (Stream C)

Every adapter passes the same conformance suite (`tests/secure-storage-conformance.ts`; the desktop runs it through the real preload -> IPC -> encrypted-store path), so `createRemoteConnection` can keep its session in `PlatformServices.secureStorage` without per-platform code:

- Keys: `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$` (for example `sync.session`); values: strings up to 32 KiB (`MAX_SECURE_VALUE_LENGTH`). Anything else is rejected with `invalid_argument`, and nothing is stored.
- `get` of a missing key returns `null`; the empty string is a value; `set` overwrites (token rotation); `delete` is idempotent; `clear()` removes every SYNC LIFE entry (sign-out wipe).
- Failures of the underlying store are `storage_unavailable`; the Capacitor and desktop stores fail closed rather than fall back to weaker storage.
- Persistence differs by platform: iOS Keychain (`afterFirstUnlockThisDeviceOnly`, no iCloud sync) and Android Keystore survive restarts; the macOS desktop file is `safeStorage` ciphertext; **the web/PWA store is memory only, so a browser or PWA session ends on reload** (see `docs/contract-proposals/platform-004-pwa-install-update-and-session.md`).

```sh
node --import tsx --test "packages/platform/tests/**/*.test.ts"   # from the repository root
```

Synthetic data only. No network calls, cloud services or real personal data.
