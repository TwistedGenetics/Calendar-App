# @synclife/desktop

**Owner:** Stream E (Platform), branch `feature/platform`.

Electron macOS shell (Apple Silicon first) around the built `apps/ui` bundle. Design, security checklist and verification status: [docs/platform/REPORT.md](../../docs/platform/REPORT.md).

No Developer ID signing, notarisation, store submission, public installer or paid service without owner approval (ROADMAP Phase 6 gate). The DMG produced here holds an **ad-hoc signed** app (no certificate or Apple account), for the owner's own Macs only, and is never published.

## Layout

| Path | Purpose |
| --- | --- |
| `src/main.ts` | Main process entry: wires the modules below into Electron |
| `src/preload.ts`, `src/preload-bridge.ts` | Sandboxed preload exposing one frozen, validated bridge (`window.synclifeDesktop`) |
| `src/ipc.ts` | Fixed IPC channel set; sender, argument-count and argument validation; result envelopes |
| `src/protocol.ts` | `app://synclife/` protocol serving `dist/ui` with path-traversal protection and security headers |
| `src/security/*.ts` | Pure policies: window options, CSP, navigation, window.open, permissions, request filter, IPC sender trust |
| `src/secure-store.ts` | Token storage encrypted with Electron `safeStorage` (macOS Keychain), atomic 0600 file writes |
| `src/notification-center.ts` | Reminder timers and native notifications, privacy re-applied in main |
| `src/file-dialog.ts` | Native open dialog; type, size and content checks before bytes cross IPC |
| `src/electron-api.ts` | Narrow local types for the Electron APIs used (Electron is not installed in the build environment) |
| `src/electron-compat.check.ts` | Type check of those narrow types against real Electron, once installed |
| `scripts/build.mjs` | esbuild bundles `dist/main.cjs` and `dist/preload.cjs`, copies `apps/ui/dist` to `dist/ui`; refuses a UI entry page with inline code (the CSP is hash-free: `script-src 'self'; style-src 'self'`) |
| `scripts/verify-bundle.mjs` | Loads the built bundles against a fake `electron` module and checks the wiring end to end; `--browser` renders the UI in headless Chromium under the real CSP |
| `electron-builder.json` | Unsigned macOS arm64 DMG, `publish: null`, hardening fuses |

## Commands (from the repository root)

```sh
npm run build                                        # UI bundle -> apps/ui/dist
node apps/desktop/scripts/build.mjs                  # desktop bundle -> apps/desktop/dist
node apps/desktop/scripts/verify-bundle.mjs --browser
node --import tsx --test "apps/desktop/tests/**/*.test.ts"
node_modules/.bin/tsc --noEmit -p apps/desktop/tsconfig.json
```

After the lead installs the dev dependencies (`electron`, `electron-builder`, see `package.json`):

```sh
node_modules/.bin/tsc --noEmit -p apps/desktop/tsconfig.electron-check.json   # narrow types vs real Electron
cd apps/desktop && npx electron .                                            # run (macOS)
cd apps/desktop && npm run dist:mac                                          # release/SYNC-LIFE-0.1.0-arm64-adhoc.dmg
```

## Opening the ad-hoc signed build on macOS

The app is ad-hoc signed (`mac.identity: "-"`, hardened runtime off, not notarised): Apple Silicon only runs arm64 code with a valid signature, and an ad-hoc one needs no certificate. Gatekeeper still blocks it on first launch when it was downloaded (for example the CI artifact). Steps, the `xattr` alternative and caveats: [docs/platform/MACOS-INSTALL.md](../../docs/platform/MACOS-INSTALL.md). Do not distribute this build. The app ID `com.example.synclife` is a placeholder; the owner chooses the real reverse-DNS ID.

## On-device OCR (ADR-014)

`scripts/build.mjs` ships on-device rota OCR by default: `dist/ui/ocr/` (bundled worker, vendored SIMD Tesseract core and `.wasm`, language data, licence texts; SHA-256 checked), the `synclife-ocr` meta tag in the copied `index.html` (the UI's `app.js` is not changed) and `'wasm-unsafe-eval'` in the CSP, nothing else. `--no-ocr` builds the strict variant (`script-src 'self'`, no `ocr/`). `--connect-src https://sync.example.org` compiles in the household server: it is added to the CSP's `connect-src` and to the main process's request filter, and checked again at start-up (bare https origins only). Without it the app can reach only itself, so it shows the demo and cannot sign in to a server. The `app://` handler serves `.wasm` (`application/wasm`) and `.traineddata` only directly inside `ocr/` and only in OCR builds. `verify-bundle.mjs --browser` checks both variants and reads a synthetic rota photo through the UI in Chrome (the real protocol handler bridged to `http://127.0.0.1`).
