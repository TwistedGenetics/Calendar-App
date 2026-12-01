# platform-002: emit design tokens as static CSS (CSP)

**Stream:** E (Platform), for Stream A (UI) · **Status:** proposal, not merged

## Problem
`apps/ui/src/main.tsx` creates a `<style id="synclife-tokens">` at start-up with `tokensToCss()`. A strict Content-Security-Policy (`style-src 'self'`) blocks it, and the app then renders without its palette. This was found by rendering the built UI under the desktop CSP in headless Chromium (`apps/desktop/scripts/verify-bundle.mjs --browser`).

Current workaround (desktop only): `apps/desktop/scripts/build.mjs` bundles `apps/ui/src/theme/tokens.ts`, hashes the `tokensToCss()` output and adds that one `'sha256-…'` to `style-src`. No `'unsafe-inline'`. This couples the desktop build to a UI-internal module and must be recomputed whenever tokens change (it is, on every desktop build).

## Proposed change (UI-owned)
Write the token CSS into `app.css` (or a `tokens.css` linked from `index.html`) at build time in `apps/ui/scripts/build.mjs`, and remove the runtime `<style>` injection. Runtime per-calendar colours already use `style.setProperty`, which CSP allows.

Optional: add a `<meta http-equiv="Content-Security-Policy">` to `apps/ui/index.html` matching the desktop policy, so the Capacitor web view and any web deployment get the same protection (Capacitor serves files without custom headers).

## Impact
- UI: small build change; visuals unchanged.
- Platform: delete `computeUiStyleHashes()` from the desktop build once landed.
