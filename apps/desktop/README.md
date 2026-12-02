# @synclife/desktop

**Owner:** Stream E (Platform), branch `feature/platform`.

Electron macOS shell (Apple Silicon first) around the built `apps/ui` bundle. Design, security checklist and verification status: [docs/platform/REPORT.md](../../docs/platform/REPORT.md).

No signing, notarisation, store submission, public installer or paid service without owner approval (ROADMAP Phase 6 gate). The DMG produced here is **unsigned, for local testing only**, and is never published.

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
cd apps/desktop && npm run dist:mac                                          # release/SYNC-LIFE-0.1.0-arm64-unsigned.dmg
```

## Opening the unsigned build on macOS

Signing is skipped (`mac.identity: null`). macOS Gatekeeper blocks unsigned apps downloaded from the internet (for example the CI artifact). To test: open the DMG, drag SYNC LIFE to Applications, try to open it once, then use **System Settings → Privacy & Security → Open Anyway**. Do not distribute this build. The app ID `com.example.synclife` is a placeholder; the owner chooses the real reverse-DNS ID before any signing.
