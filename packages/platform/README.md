# @synclife/platform

**Owner:** Stream E (Platform), branch `feature/platform`. Only this stream edits this folder.

`PlatformServices` implementations (contract `@synclife/contracts` v0.3.0): file picker, camera, secure storage (with `protection`), notifications, `ocrEngine` and `install`. Shells live in `apps/desktop` (Electron) and `apps/mobile` (Capacitor). Full design notes and the security checklist: [docs/platform/REPORT.md](../../docs/platform/REPORT.md).

| Factory | Runtime | Secure storage | Notifications (`deliversWhenClosed`) | Camera |
| --- | --- | --- | --- | --- |
| `createWebPlatform()` | Browser / PWA | `'non-extractable-key'`: keys starting `persist:` are AES-GCM ciphertext in IndexedDB under a non-extractable key; every other key memory only (never localStorage, sessionStorage, cookies). `'memory'` where IndexedDB or WebCrypto is missing or the page is not a secure context | Notification API + in-page timer (only while the tab is open; `false`) | `<input capture="environment">` where supported |
| `createElectronPlatform(bridge)` | Electron renderer | `'os'`: main process, Electron `safeStorage` (macOS Keychain). `'memory'` when `safeStorage` cannot encrypt (the preload is told at window creation) | Main-process timer + native notification (only while the app runs; `false`) | Not offered |
| `createCapacitorPlatform(plugins)` | iOS / Android | `'hardware'` iOS Keychain (`afterFirstUnlockThisDeviceOnly`, no iCloud) / `'os'` Android Keystore, via `@aparajita/capacitor-secure-storage` (not Capacitor Preferences) | OS-scheduled local notifications (`true`) | Camera plugin |
| `createDefaultPlatform()` | Auto | Electron bridge if present; otherwise the mobile shell's native store on `window.synclifeNativeSecureStorage` if installed; otherwise web. Plus `ocrEngine` and `install` when the shell provides them (below) | | |

## On-device OCR offered by the shell (ADR-014, ISS-028, ISS-029)

`createDefaultPlatform()` adds `ocrEngine` (the `OcrEngine` of `@synclife/rota-import`, which the UI looks for) only when the shell provides one. Detection is at run time, because `app.js` is byte-identical in every shell:

1. **Native (mobile):** an engine installed once, frozen, on `window.synclifeNativeOcr` by the mobile shell's `native-shell.js` (`installNativeOcrEngine`). It wins over WebAssembly.
2. **WebAssembly (PWA, desktop):** `<meta name="synclife-ocr" content="version=1; path=./ocr/; builds=simd">`, written by builds that ship `ocr/`. The strict parser (`parseOcrMeta`) turns OCR off for anything unexpected. Every asset URL must resolve inside that folder on the page's own origin (`https:`, `http:`, `app:` or `capacitor:`; never `file:`, `data:` or another origin, even with a `<base href>`). Workers, WebAssembly and fetch must exist, and the SIMD core is chosen only where WebAssembly SIMD is supported. The engine is `createTesseractWorkerEngine` and costs nothing until the first photo: then it starts `ocr/rota-ocr-worker.js` (classic, same origin) and fetches the `.wasm` and language data with `credentials: 'same-origin', redirect: 'error', mode: 'same-origin'`; rota-import checks their SHA-256 and refuses a core script from elsewhere.

Build-time helpers (Node only, not exported): `tooling/ocr-assets.ts` writes the verified `ocr/` folder and the meta tag for the PWA and desktop builds; `tooling/shell-ocr-checks.ts` holds the Chrome checks shared by `verify-pwa` and `verify-bundle`; `tooling/esbuild-plugins.ts` keeps rota-import and zod out of bundles that never run the engine.

Rules shared by every adapter:

- Accept filters are validated and limited to supported types (images, PDF, CSV, XLSX). Picked files must match their accept filter, are capped at 25 MiB by default and, for binary formats, their content must match the declared type.
- `privacy: 'hide-details'` replaces the title and body with a generic message before anything reaches the operating system (or crosses Electron IPC). Unknown privacy values fail closed.
- Errors are `PlatformError` with a contract `PlatformErrorCode` (v0.2, platform-001; the codes are imported from `@synclife/contracts`, never redefined). `toPlatformErrorShape(error)` gives the UI a plain `{ code, message }`; messages never contain tokens, file contents or notification text. Nothing in `src` logs.

## SecureStorage contract for the sync session (Stream C)

Every adapter passes the same conformance suite (`tests/secure-storage-conformance.ts`; the desktop runs it through the real preload -> IPC -> encrypted-store path), so `createRemoteConnection` can keep its session in `PlatformServices.secureStorage` without per-platform code:

- Keys: `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$` (for example `sync.session`); values: strings up to 32 KiB (`MAX_SECURE_VALUE_LENGTH`). Anything else is rejected with `invalid_argument`, and nothing is stored.
- `get` of a missing key returns `null`; the empty string is a value; `set` overwrites (token rotation); `delete` is idempotent; `clear()` removes every SYNC LIFE entry (sign-out wipe).
- Failures of the underlying store are `storage_unavailable`; the Capacitor and desktop stores fail closed rather than fall back to weaker storage.
- `protection` (v0.3) says honestly what protects stored values: `'hardware'` (iOS Keychain), `'os'` (Android Keystore, desktop `safeStorage`), `'non-extractable-key'` (PWA), `'memory'` (nothing survives a restart). ADR-020: offer "stay signed in" only when it is not `'memory'`.
- **PWA rule:** only keys that start with `persist:` survive a reload. They are stored as AES-GCM ciphertext (the key name is the additional data, so values cannot be swapped between keys) under a non-extractable AES key in the `synclife-secure` IndexedDB database. All other keys, including today's bearer session (`sync.session`), stay in memory: a long-lived bearer secret is never written where page script could read it back from disk. `clear()` deletes the database's keys and values, including the device key.
- Native shells keep every key (they have no `persist:` rule): the Keychain/Keystore is the protection.

### Device key for proof-of-possession sessions (PWA, ADR-020; for Stream C)

`createWebPlatform()` (and `createDefaultPlatform()` in a browser) adds `deviceKey` when IndexedDB and WebCrypto exist in a secure context. It is not in the contract yet; the format of the proofs is Stream C's (docs/sync/SESSIONS.md, to come).

| Member | Behaviour |
| --- | --- |
| `algorithm` | `'ES256'` (ECDSA P-256, SHA-256) |
| `publicJwk()` | `{ kty: 'EC', crv: 'P-256', x, y }`, public part only |
| `thumbprint()` | RFC 7638 JWK thumbprint, base64url SHA-256 |
| `sign(bytes)` | Raw `r‖s` (64 bytes) as JWS ES256 uses; input 1 byte to 64 KiB, else `invalid_argument` |
| `reset()` | Forgets the key pair; the next use makes a new one (sign-out, revocation) |

The private key is generated non-extractable and stays in IndexedDB as a `CryptoKey`: `exportKey` fails (checked in Chrome for pkcs8 and jwk, and for the AES key's raw and jwk, by `tests/web-secure-storage.browser.test.ts`), so page script can use it while the page is open but cannot copy it. Native shells do not offer `deviceKey`; their sessions use the Keychain/Keystore.

## Install and update service (PWA, contract v0.3 `PlatformServices.install`; for Stream A)

`createWebPlatform()`/`createDefaultPlatform()` include `install` only when the PWA's `pwa.js` hook (`window.synclifePwa`, version 1) is present, so it is absent in Electron, Capacitor and the plain UI build. The service is frozen; it renders nothing.

| Member | Behaviour |
| --- | --- |
| `getState()` | `{ standalone, installAvailable, manualInstallHint: 'ios-share-menu' or null, offlineReady, updateAvailable }`; anything unexpected from the hook reads as `false`/`null` |
| `subscribe(fn)` | Calls `fn` at once and on every change; returns an unsubscribe function. Subscribing tells the hook the UI shows its own install affordance, so Chromium's automatic banner is suppressed |
| `promptInstall()` | Must run in a user gesture. `'accepted'`, `'dismissed'` or `'unavailable'` (always `'unavailable'` on iPhone/iPad: show "Share, then Add to Home Screen" when `manualInstallHint` is `'ios-share-menu'`) |
| `applyUpdate()` | When `updateAvailable`: activates the waiting version and reloads once it takes over, `true`; otherwise `false`. Never reloads on its own |

```ts
const install = platform.install;          // undefined outside the PWA
install?.subscribe((s) => render(s));       // e.g. show "Update available" when s.updateAvailable
await install?.applyUpdate();               // after the user agrees
```

Any visible install or update affordance is a UI change for Stream A under the approved-baseline rules.

```sh
node --import tsx --test "packages/platform/tests/**/*.test.ts"   # from the repository root
```

Synthetic data only. No network calls, cloud services or real personal data.
