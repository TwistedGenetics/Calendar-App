# platform-004: PWA install/update hook, PWA sign-in persistence, WebAssembly for browser OCR

**Stream:** E (Platform) · **Contract:** v0.2.0 → proposed v0.3 (additive) · **Status:** proposal, not merged

## Problem
1. **Install and update.** `apps/web` exposes `window.synclifePwa` (state, `subscribe`, `promptInstall`, `applyUpdate`, `checkForUpdate`, `shellVersion`; see `apps/web/src/client.ts`). The UI needs a typed way to reach it without importing from `apps/web`, and it needs to show two things the approved screens do not have yet: an *Install* affordance (Chromium) or the iOS hint "Share, then Add to Home Screen", and an *Update available* prompt. A new version never activates on its own, so without UI support an update waits until every tab is closed.
2. **PWA sessions do not persist.** By the security model the web `SecureStorage` is memory only (tokens never in localStorage, IndexedDB, cookies readable by script or the Cache API). In an installed PWA this means signing in at every launch.
3. **Browser OCR.** The PWA CSP is `script-src 'self'` with `worker-src 'self'`. On-device OCR in the browser (for example Tesseract compiled to WebAssembly) needs `'wasm-unsafe-eval'`, a same-origin worker file (no `blob:` workers) and same-origin language data.

## Proposed change
1. Additive, optional member of `PlatformServices`, implemented by `createWebPlatform` when the PWA hook is present and absent elsewhere:
   ```ts
   export interface AppInstallState {
     standalone: boolean;
     installAvailable: boolean;
     manualInstallHint: 'ios-share-menu' | null;
     offlineReady: boolean;
     updateAvailable: boolean;
   }
   export interface AppInstallService {
     getState(): AppInstallState;
     subscribe(listener: (state: AppInstallState) => void): () => void;
     promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'>;
     applyUpdate(): Promise<boolean>; // reloads the page once the new version takes over
   }
   export interface PlatformServices { /* ... */ install?: AppInstallService }
   ```
   UI (Stream A): a Settings row and a non-blocking update banner, designed within the approved baseline rules (DESIGN.md: a significant visual change needs the baseline update in the same commit).
2. Keep memory-only tokens in the browser. When the self-hosted sync server is approved, the server (Stream C) issues the **refresh token as an `HttpOnly; Secure; SameSite=Strict` cookie** scoped to the refresh endpoint and rotated on use; the access token stays in memory. Script (and therefore XSS) can never read the refresh token; the PWA signs in silently at launch. Requires the PWA and the API on the same site (or credentialed CORS restricted to the PWA origin) and a CSRF check on the refresh endpoint. Native shells keep using Keychain/Keystore/safeStorage.
3. Stream D confirms whether browser OCR ships. If yes: the lead builds the PWA with `--allow-wasm` (adds only `'wasm-unsafe-eval'`, never `'unsafe-eval'`); the OCR worker is a same-origin file; language data ships as same-origin files. Note: the service worker precaches the app shell only, so OCR data would need an explicit, versioned addition to the precache list to work offline.

## Impact
- Contracts (lead): add `AppInstallService` and `PlatformServices.install?`.
- UI: install and update affordances (baseline rules apply).
- Sync (C): refresh-cookie endpoint, rotation, CSRF; documented in the server's threat model.
- Rota import (D): decision on browser OCR and its worker/data packaging.
- Platform (E): wire `install` into `createWebPlatform`; add `connect-src` for the approved server.
