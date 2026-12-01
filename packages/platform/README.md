# @synclife/platform

**Owner:** Stream E (Platform), branch `feature/platform`. Only this stream edits this folder.

`PlatformServices` implementations (contract `@synclife/contracts` v0.1): file picker, camera, secure storage and notifications. Shells live in `apps/desktop` (Electron) and `apps/mobile` (Capacitor). Full design notes and the security checklist: [docs/platform/REPORT.md](../../docs/platform/REPORT.md).

| Factory | Runtime | Secure storage | Notifications | Camera |
| --- | --- | --- | --- | --- |
| `createWebPlatform()` | Browser / PWA | Memory only (never localStorage, sessionStorage, IndexedDB, cookies) | Notification API + in-page timer (only while the tab is open) | `<input capture="environment">` where supported |
| `createElectronPlatform(bridge)` | Electron renderer | Main process, Electron `safeStorage` (macOS Keychain) | Main-process timer + native notification (only while the app runs) | Not offered |
| `createCapacitorPlatform(plugins)` | iOS / Android | Keychain / Android Keystore plugin (not Capacitor Preferences) | OS-scheduled local notifications | Camera plugin |
| `createDefaultPlatform()` | Auto | Electron bridge if present, otherwise web | | |

Rules shared by every adapter:

- Accept filters are validated and limited to supported types (images, PDF, CSV, XLSX). Picked files must match their accept filter, are capped at 25 MiB by default and, for binary formats, their content must match the declared type.
- `privacy: 'hide-details'` replaces the title and body with a generic message before anything reaches the operating system (or crosses Electron IPC). Unknown privacy values fail closed.
- Errors are `PlatformError` with a `code`; messages never contain tokens, file contents or notification text. Nothing in `src` logs.

```sh
node --import tsx --test "packages/platform/tests/**/*.test.ts"   # from the repository root
```

Synthetic data only. No network calls, cloud services or real personal data.
