# @synclife/web (installable web app, PWA)

**Owner:** Stream E (Platform), branch `feature/platform`.

Wraps the built UI (`apps/ui/dist`) as an installable web app: manifest, icons, a service worker that caches **only the app shell**, iOS web-app tags, a strict CSP and an install/update hook for the UI. The UI bundle is copied byte for byte, so the approved appearance is unchanged (verified against `docs/design/approved`). Electron and Capacitor never load any of this. Distribution options and approvals: [docs/platform/DISTRIBUTION.md](../../docs/platform/DISTRIBUTION.md).

Nothing here hosts or publishes anything. Hosting the output on a public URL is an owner decision.

## Commands (repository root)

```sh
npm run build                                            # UI bundle -> apps/ui/dist
node --import tsx apps/web/scripts/build.ts              # PWA -> apps/web/dist
node --import tsx apps/web/scripts/verify-pwa.ts         # headless Chrome checks (Playwright's Chromium, else $SYNCLIFE_CHROME or /usr/bin/google-chrome)
node --import tsx --test "apps/web/tests/**/*.test.ts"   # unit tests
node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json
```

Build flags: **on-device rota OCR is on by default** (ADR-014): the build writes `ocr/` and the `synclife-ocr` meta tag and adds `'wasm-unsafe-eval'` (never `'unsafe-eval'`) to `script-src`. `--no-ocr` builds the strict variant (`script-src 'self'`, no `ocr/`, no tag). `--allow-wasm` was removed, so WebAssembly can no longer be enabled without OCR. `--connect-src https://sync.example.org` allows an approved sync server; `--ui-dist`, `--out` change folders. Hosting options: [docs/platform/PWA-HOSTING.md](../../docs/platform/PWA-HOSTING.md).

To try it on a phone you need **HTTPS** (service workers and installation need a secure origin; `localhost` counts only on the same machine). See DISTRIBUTION.md.

## Output (`apps/web/dist`)

| File | Purpose |
| --- | --- |
| `index.html` | UI page plus: CSP `<meta>` first; in OCR builds `<meta name="synclife-ocr" content="version=1; path=./ocr/; builds=simd">` (read at run time by `@synclife/platform`, so `app.js` stays identical in every shell); manifest link; Day (`#F3F5F9`) and Night (`#101622`) `theme-color` by `prefers-color-scheme`; `apple-mobile-web-app-capable`, `black-translucent` status bar (the UI pads with `env(safe-area-inset-*)`, same as the Capacitor shell), title; icons; `pwa.js` before `app.js` |
| `app.js`, `app.css` | The UI bundle, unchanged |
| `pwa.js` | Registration, update flow, install hook (`window.synclifePwa`), theme-color sync |
| `sw.js` | Service worker; app-shell list with SHA-256 SRI baked in; version = hash of that list |
| `manifest.webmanifest` | `id`/`start_url`/`scope` `./` (works from a sub-path), `display: standalone`, Night background and theme colour, icons |
| `icons/` | 192/512 `any`, 192/512 `maskable`, `apple-touch-icon.png` (180), `favicon-32.png`, `icon.svg` |
| `_headers` | Optional response headers for hosts that read this format (CSP with `frame-ancestors 'none'`, nosniff, no-cache for the page, worker, manifest and `ocr/`) |
| `ocr/` | OCR builds only: `rota-ocr-worker.js` (bundled from `@synclife/rota-import`), the vendored SIMD `tesseract-core-simd-lstm.js`/`.wasm` and `eng.traineddata` (every byte SHA-256 checked against the pinned manifest before it is written), licence texts and `THIRD-PARTY-NOTICES.txt`. The non-SIMD core is not shipped: every browser that runs the UI bundle (Chrome 111+, Safari 16.4+) has WebAssembly SIMD; without it the UI says the device cannot read photos |

## Service worker rules (`src/sw-logic.ts`, unit-tested)

- **Install:** downloads exactly the build's shell list (`./`, `app.js`, `app.css`, `pwa.js`, manifest, icons) with Subresource Integrity, `cache: 'reload'`, `redirect: 'error'`. Any mismatch fails the install and the old version keeps running.
- **Fetch:** navigations to the scope root or `index.html` (any query, for example `?frame=mac`) get the cached page; same-origin GETs for an exact shell path get that file. **Everything else goes to the network and is never stored:** API calls, rota images, `blob:`/`data:`, other origins, non-GET, range requests, any query string. Nothing is cached at run time.
- **On-device OCR files** (OCR builds): never precached. The first photo read downloads them with Subresource Integrity (`fetch(..., { integrity })` rejects any mismatch). Only the verified copy is stored, in a separate versioned cache `synclife-ocr-<hash>`. Each cached file is re-hashed every time it is served; a mismatch deletes it and fetches it again. Later reads work offline. The engine also checks the `.wasm` and language data against its own pinned SHA-256s.
- **Activate:** deletes older `synclife-shell-*` caches and every `synclife-ocr-*` cache except the current build's (all of them in a `--no-ocr` build), then takes control.
- **Updates:** a new deployment changes the shell list, so `sw.js` changes and the browser installs it in the background. It **waits**; the UI shows "update available" and calls `applyUpdate()` when the user agrees, and the page reloads once. No automatic reload, so unsaved work is never interrupted.

## Hook for the UI: `window.synclifePwa` (`src/client.ts`)

Frozen, read-only, absent outside the PWA build (use `getSynclifePwa()` to detect it).

| Member | Meaning |
| --- | --- |
| `getState()` / `subscribe(fn)` | `{ standalone, installAvailable, manualInstallHint: 'ios-share-menu' or null, offlineReady, updateAvailable, serviceWorker: 'unsupported' or 'registering' or 'ready' or 'failed' }`. Subscribing tells the hook the UI shows its own install button, so Chromium's automatic banner is suppressed. |
| `promptInstall()` | Chromium's install dialog after a user gesture: `'accepted'`, `'dismissed'` or `'unavailable'`. iPhone/iPad have no prompt: show "Share, then Add to Home Screen" when `manualInstallHint` is set. |
| `applyUpdate()` | Switches to the waiting version (reloads once). `false` when nothing waits. |
| `checkForUpdate()` | Looks for a new version now (also done on navigation and when the app returns to the foreground, at most every 30 min). |
| `shellVersion()` | The shell version serving the page, or `null`. |

The hook renders nothing. Adding install or update affordances is a UI change (Stream A) and goes through the approved-baseline rules; see `docs/contract-proposals/platform-004-pwa-install-update-and-session.md`.

## Icons

`icons/*` are generated from the **approved app icon**: the UI's own `<AppIcon>` component (`apps/ui/src/components/ui.tsx`) is rendered to SVG and rasterised with sharp, on the Night canvas for the opaque (maskable, Apple) variants. They are committed, so builds do not need sharp. A unit test fails if `<AppIcon>` changes and the icons were not regenerated:

```sh
SHARP_MODULE=/path/to/node_modules/sharp node --import tsx apps/web/scripts/generate-icons.ts
```

## Known limitations

- **Sign-in does not survive a reload or relaunch**: web secure storage is memory only by the security model (tokens never in localStorage/IndexedDB). Proposal platform-004 suggests an HttpOnly refresh cookie from the sync server.
- Reminders fire only while the app is open (`deliversWhenClosed: false`); iOS web push needs a server and is out of scope.
- iOS: no install prompt; launch images (`apple-touch-startup-image`) are not generated, so iOS shows a plain screen briefly at launch; installed-app storage can be cleared by iOS after weeks without use.
- Manifest colours: one value only (Night). On Android the splash is dark even in Day mode; the browser chrome follows Day/Night through `theme-color`.
- Verified in headless Chrome only (including real OCR of a synthetic rota). Safari (iOS/macOS) and Android Chrome on real devices are unverified, including WebAssembly OCR speed and memory on phones.
