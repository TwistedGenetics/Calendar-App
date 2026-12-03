# Architecture decision log

Each entry records a decision, why it was made and what would change it. Entries marked **Proposed** need independent review and owner approval before they are treated as settled (CLAUDE.md: no stack change without a documented proposal).

## ADR-001 Bundler: esbuild instead of Vite (Proposed)
- **Context:** The approved stack is React + TypeScript with Electron (macOS) and Capacitor (iOS/Android). The bundler is not specified. The Phase 1 build environment had no access to the npm registry, so Vite could not be installed or verified; esbuild was available.
- **Decision:** Use esbuild directly through two small scripts (`scripts/build.mjs`, `scripts/dev.mjs`). Output is a static `dist/` with a classic IIFE script, so it opens from `file://`, inside Electron and inside Capacitor's WebView without a server.
- **Consequences:** Fewer dependencies and every build step in this phase was actually executed. There is no hot module replacement (the dev server reloads the page instead) and no Vite plugin ecosystem.
- **Revisit:** Swapping to Vite is low cost (same `src/`, same `index.html`). Recommended to decide before Phase 6 packaging.

## ADR-002 Styling: plain CSS with design tokens defined in TypeScript
- **Decision:** `src/theme/tokens.ts` holds both themes and is injected as CSS custom properties at start-up. Component styles are plain CSS files that use those variables. No CSS framework.
- **Why:** One source of truth that the contrast tests read directly (`tests/unit/contrast.test.ts`), so a token change that breaks WCAG AA fails the test suite.
- **Note:** Uses `color-mix()`; requires Safari/WKWebView 16.2+ for iOS (see ISS-014).

## ADR-003 Icons: react-icons (Lucide set)
- **Decision:** `react-icons/lu`, tree-shaken by the bundler. MIT licensed, no runtime network access.

## ADR-004 Client-side permission helpers are presentation only
- **Decision:** `src/domain/permissions.ts` decides what the UI enables (for example, Edit is disabled on the other partner's work calendar). It is explicitly not a security boundary.
- **Why:** The specification requires enforcement in database row-level policies, storage policies and server operations (Phase 3). The UI mirrors those rules so the owner can judge the experience now.

## ADR-005 Overlapping timed events cascade rather than split
- **Decision:** In Week and Day views, overlapping events are indented by 0.85 rem per overlap level and later-starting events are drawn on top.
- **Why:** With both partners' 8-hour work blocks plus family plans, splitting a ~115 px week column three ways left titles one letter wide. Cascading keeps every title readable.

## ADR-006 Month pills use an owner flag
- **Decision:** Each month pill starts with a small coloured tab carrying the owner's initial (J or S) or a house icon for Family, followed by time and title.
- **Why:** DESIGN.md asks for pills showing time, owner and title, with labels supplementing colour. A trailing owner dot left only ~35 px for the title at 1440 × 900 with both side panels; the flag frees about 20 px.

## ADR-007 Prototype state model
- **Decision:** A single React `useReducer` store with synthetic events regenerated on every load. Only viewer preferences (theme, text size, colours, visibility, Together Time rules, privacy toggles, demo user) are saved, in `localStorage`, with every access wrapped in `try/catch`.
- **Why:** Phase 1 must not include a database or sync. Phase 2 defines the real event schema; Phase 3 adds the local cache and operation queue.

## ADR-008 Synthetic data is generated relative to the current week
- **Decision:** `src/data/demo.ts` builds events around the Monday of the current week, so the prototype always looks populated. Screenshots and tests freeze the clock at Tue 1 Dec 2026 10:30 Europe/London for reproducible output.

## ADR-009 Monorepo layout and package resolution
- **Decision:** npm workspaces (`apps/*`, `packages/*`) with the paths from PARALLEL.md, plus TypeScript `paths` in `tsconfig.base.json` that point `@synclife/*` at each package's `src/index.ts`. esbuild and tsx both honour these paths, so packages resolve without a build step or installed symlinks.
- **Why:** Works offline (the build environment cannot reach the npm registry) and keeps one typecheck and one test command for the whole repository.

## ADR-010 Contract v0.1 shape
- **Decision:** `packages/contracts` defines the discriminated `CalendarEvent` union (`timing: 'timed'` with UTC instants plus zone, `timing: 'all-day'` with local dates, exclusive end), `Calendar` (work calendars require `ownerId`; family has `ownerId: null`), `RepositoryAdapter` (revision-checked writes with operation IDs, atomic batches, change feed with cursor, sync state and explicit conflict resolution), `CalendarEngine` (pure functions; "now" is always passed in), `RotaAdapter` (extract, compare, approve, undo) and `PlatformServices`. Availability reasons are structured codes, not strings, so the UI owns wording.
- **Why:** Mirrors docs/INTERFACES.md one to one so streams can work against the same types.

## ADR-011 Runtime validation with zod (strict objects)
- **Decision:** zod 3.25 schemas at trust boundaries; objects are strict, so unknown or server-managed fields (for example a smuggled `role` or `createdBy`) are rejected.
- **Why:** The specification requires role-escalation prevention and validated OCR output; strict parsing makes both testable.

## ADR-012 Shared fixtures are verified against the platform tz database
- **Decision:** Contract tests check every DST, recurrence and overnight expectation in `fixtures.ts` against `Intl` time-zone data, so a wrong fixture fails before any stream relies on it.

## ADR-013 First integration: real engine behind the UI seam
- **Decision:** All five streams were merged into `integration` after independent re-runs of each stream's tests, and the UI's engine seam now points at `@synclife/calendar-engine`. The UI keeps its own mock repository until the sync client is wired in (next integration step), so the UI and sync streams could proceed independently.
- **Evidence:** typecheck clean; 364 unit and contract tests; 59 end-to-end checks; all 39 Phase 1 reference screens pixel-identical with the real engine.

## ADR-014 On-device OCR in the browser and desktop shells (APPROVED in review 02 for continued local development under the restricted CSP)
- **Context:** Owner instruction (2 Dec): implement intelligent rota photo recognition. Rota photos must never leave the device before the Phase 4 gate, so recognition runs on the device. On iOS and Android that is Apple Vision and ML Kit (ISS-029). In the PWA and Electron the only on-device option is the vendored WebAssembly Tesseract (`docs/THIRD-PARTY.md`). WebAssembly compilation needs `'wasm-unsafe-eval'` in `script-src`. Today both shells use `script-src 'self'`.
- **Proposal:** Add `'wasm-unsafe-eval'` (never `'unsafe-eval'`) to `script-src` in the PWA and desktop CSPs, and keep `worker-src 'self'`. Serve the OCR worker and its `.wasm` and language data from the app's own origin. Load them only when Rota Import first reads a photo, rather than precaching about 7-10 MB in the service worker. Keep the SHA-256 pins: the engine refuses any `.wasm` or model file that does not match, and refuses a core script from another origin. The PWA build already has `--allow-wasm` (off by default); the desktop `buildContentSecurityPolicy` needs the same opt-in. Ship only the SIMD build (Safari 16.4+, Chrome 91+).
- **Risk:** `'wasm-unsafe-eval'` lets any script the page already runs compile WebAssembly. It does not allow JavaScript `eval`, and script sources stay `'self'`, so injected inline script is still blocked (verify-pwa and verify-bundle check this).
- **Status:** implemented in sprint 3 (OCR builds only) and approved in review 02 (below). Sprint 4 kept the same CSP: preparing photos in a worker reuses `rota-ocr-worker.js`. The mobile shells use the native engines instead (ISS-029, ISS-053).

## ADR-015 rota-import owns rota day markers
- **Decision:** `@synclife/rota-import` proposes rest/leave markers (additions, and updates when a shift replaces a marker), and `approve()` writes them in its single atomic batch. The UI's interim `planRestMarkers` now only plans what a proposal does not cover. With today's package that is nothing. It never deletes a marker the proposal updates. An OFF entry over a shift the user keeps is excluded, so no marker is written over a kept shift.
- **Why:** After both streams merged, every rest day was written twice (18 events instead of 12 in the controller test). Lead fix `3678021`; unit, controller and e2e tests pass.

## ADR-016 "Longest windows" stays longest-first
- **Decision:** The approved Together Time panel "Longest windows" keeps listing the longest qualifying windows. The engine's `rankTogetherWindows` prefers weekends and evenings. Using it would put a 5 h 30 Saturday above 14 h 30 weekdays under that heading, which changes what an approved screen means. The ranking is exported as `rankWithEnginePreferences` for a possible "Best times" panel (ISS-033, owner decision). Next-window search uses the engine's `findNextTogetherWindow`, which gives the same window as before (tested).

## ADR-017 Baseline revisions without re-approval for copy and functional content
- **Decision:** Following the owner's 2 Dec 00:36 instruction ("Do not request further visual approval unless a significant design change is necessary"), the lead promotes baseline changes that alter only copy, data or newly working controls in existing component styles. Examples: stale prototype text, an export button in the existing outline style, sign-in screens in the approved visual language. Each promotion is recorded in `docs/design/approved/MANIFEST.json` `revisions` with its reason and the replaced or added files. Layout, colour, type or component changes are significant and go back to the owner.
- **Evidence:** two revisions on 2 Dec (15 promoted proposals; six copy/export rebaselines). Each was reviewed side by side by the lead. Strict visual check: 58/58.

### Review 01 rulings (ChatGPT, `fb58de2`, 2 Dec 2026)
- **ADR-014:** conditionally approved. `'wasm-unsafe-eval'` only where required; `worker-src` limited to trusted local assets; no general `'unsafe-eval'` or remote executable code; CSP and real OCR tested under the actual packaged shells; processing local by default (ISS-028).
- **ADR-016:** confirmed. Longest windows is duration-first; unknown coverage stays unknown. A timed absence counts as free only with confirmed coverage and explicit absence semantics (ISS-043).
- **ADR-017:** amended. Copy-only changes in the approved visual language are allowed; no automatic rebaseline of unintended differences; every rebaseline records its source and diff. Significant visual changes need owner approval (ISS-046).
- **Contract v0.3:** drafting approved, not accepted. Deduplicate platform-005 and rota-003; version and test migrations (ISS-035).
- **CI:** Tesseract CLI installed in CI; mandatory OCR tests must not skip silently; dependencies pinned, lockfile committed, `npm ci` (ISS-002, ISS-037).
- **Native OCR:** approved in principle, pending dependency approval and real-device testing. No cloud OCR uploads (ISS-029).

## ADR-018 Visual regression runs on a pinned renderer, not a tolerance
- **Context:** CI had been red since `79b6cd8`. All 58 visual checks failed in CI by 2-15% of pixels, while 114/114 functional e2e checks passed. CI rendered with Playwright's headless shell 153, no Inter font, and Ubuntu's default subpixel text. The baselines were captured with Chrome for Testing 158.0.8127.88, `fonts-inter` 4.0 and a fontconfig rule for greyscale, unhinted text (`12-unhinted-grayscale.conf`). The lead compared all 58 CI renders, recovered from the public log of run 46801898154, with the approved files: layout and glyphs were identical, and the remaining desktop difference was subpixel colour fringing.
- **Decision:** CI reproduces the baseline renderer exactly (`.github/actions/baseline-renderer`):
  - the official Chrome for Testing 158.0.8127.88 zips, pinned by SHA-256 and version-checked;
  - the same Ubuntu font packages, with Inter verified by SHA-256;
  - the identical fontconfig rule;
  - a renderer fingerprint in every run.

  The 0.02% threshold is unchanged and nothing was rebaselined (review 01: no automatic rebaseline of unintended differences).
- **Evidence:** runs 46802557481 and 46802941958 on `ci/repair`:
  - e2e 172/172, with 58/58 screens matching `docs/design/approved`;
  - PWA 18/18.
- **Consequence:** changing the renderer (a Chrome version, a font or this rule) is a deliberate change. It needs a recorded side-by-side review of all screens before any baseline is regenerated.

## ADR-019 Server deployment modes fail closed; two new error reasons (sprint 3, Stream C)
- **Decision:** the server has two modes.
  - `local` (default): loopback, plain HTTP.
  - `production`: exactly one HTTPS edge, either its own TLS or trusted proxy addresses.

  Inconsistent configuration stops the process before it opens the database or binds a port. New `ContractError.reason` values:
  - `server_busy` (503, password hashing saturated);
  - `https_required` (403, plain HTTP in production).

  Both use `code: 'unknown'`, so client queues are kept: a misconfigured proxy must never make a device drop edits.
- **Breaking CLI change:** a non-loopback `--host` needs `--mode production`, or `--insecure-local-network` for testing. The old `--trust-proxy` and `--hsts` are refused, with their replacements named.
- **Tombstones cached whole** for exact restores (SL-DATA-001). The privacy trade-off is ISS-051.
- **Status:** implemented; for ChatGPT review with ISS-038..041.

### Review 02 rulings (ChatGPT, sprint 3 review of `0baf5ad`, CI run 46812298079 verified; relayed by the owner, 2 Dec 2026 10:39)
- **ADR-014:** approved for continued local OCR development under the restricted CSP.
- **ADR-018:** approved. Keep the pinned visual renderer and the strict visual regression tests.
- **Contract v0.3:** conditionally approved for implementation, with backward compatibility and migration testing.
- **sync-004:** implement offline restore and revision-aware restore conflicts.
- **ui-008:** consolidate transport errors, OCR errors and per-server credential namespaces.
- **Availability semantics stay conservative.** All-day leave overrides shifts only when explicitly confirmed; unknown coverage stays unknown.
- **Restore fidelity** is kept in full, with bounded, documented deleted-event retention.
- **All five workstreams** stay active.

## ADR-020 Persistent sign-in (IMPLEMENTED in sprint 4; for ChatGPT review; lifetimes are an owner decision)
Requirements set by the lead:
- **No long-lived bearer secret readable by page script.** In the PWA, refresh credentials are sender-constrained to a non-extractable WebCrypto device key (DPoP-style proof per refresh), or carried in an `HttpOnly; Secure; SameSite=Strict` cookie when the PWA and server share a site. On iOS, Android and desktop they live in Keychain, Keystore and Electron `safeStorage`.
- **Rotation and reuse detection.** Refresh tokens rotate on every use; reuse of an old token revokes that device's session family.
- **Lifetimes.** Access tokens are short-lived. Refresh validity is bounded by an idle period and an absolute period, both server-configurable. The defaults are conservative and listed as an owner decision.
- **Revocation.** Sign-out, removing a partner and leaving a household revoke the session family. The UI can show the active devices if it fits the approved baseline; otherwise this is deferred.
- **Opt-in.** "Stay signed in" is offered only when `SecureStorage.protection` is not `memory`.

**As implemented (protocol: `docs/sync/SESSIONS.md`):**
- **Session families.** A session family is bound to a P-256 device key. The server stores the key's RFC 7638 thumbprint and only hashes of tokens.
- **Tokens.** Access tokens (`slt_`) last 15 minutes. Refresh tokens (`slr_`) are single-use and rotate on every refresh.
- **Proof.** Each refresh carries a `synclife-refresh+jwt` proof signed by the device key, with `jti`, `iat`, `htm`, `htu` and the refresh-token hash.
- **Reuse.** A rotated token presented again outside a 30-second grace (meant for two tabs refreshing at once) revokes the whole family. So do a missing or forged proof (a stale one is treated as clock skew), sign-out, removing a partner and leaving the household.
- **Lifetimes.** "Stay signed in": 14 days idle, 30 days absolute. Otherwise: 12 hours idle, 24 hours absolute. The owner can set these on the server, and they are checked before start.
- **Storage** (Stream E):
  - iOS Keychain, after first unlock, this device only (`hardware`);
  - Android Keystore AES-GCM (`os`);
  - desktop `safeStorage` (`os`);
  - PWA AES-GCM with a non-extractable key in IndexedDB, plus a non-extractable ES256 device key (`non-extractable-key`).
- **UI** (Stream A):
  - "Stay signed in" is shown only when storage protection is not `memory`;
  - the session resumes at start-up;
  - sign-out revokes the session and wipes the device's stored data.
- **Known duplication.** Two device-key stores exist (ISS-065). Consolidation is planned for v0.4.

## ADR-021 Deleted-event retention (sprint 4)
- **Rule:** tombstones are kept whole, which full restore fidelity requires (ISS-051), for a bounded period. Default **30 days**, server-configurable within 7-365 days (the owner may choose). Purged on the server, in PostgreSQL and in client caches.
- **After the period:** `restoreEvent` returns `not_found` with reason `restore_expired`, and undo of a rota import older than the period is unavailable, with a clear message.
- **Pull safety:** sync must never resurrect a purged event. A client whose cursor is older than the retention period re-pulls in full.
- **Documentation:** the period is stated in the server README and in `Session.retention`.
- **Status:** implemented in sprint 4 (Stream C core, SQLite and PostgreSQL; Stream D undo; Stream A UI). For ChatGPT review; the owner confirms the 30 days (ISS-059).

## ADR-022 Beta installer uploads from `beta/**` branches (IMPLEMENTED 3 Dec 2026 on the owner's Beta 1 authorisation; for ChatGPT review)

- **Context.** The owner authorised "preparation and distribution of Beta 1 installation packages for personal testing" (3 Dec 2026) and asked for downloadable packages. Until now installers were uploaded only on the owner's own manual workflow run. The lead cannot start manual runs or download artifacts, only push branches.
- **Decision.** A push to a branch named `beta/<name>` runs the Platform candidates workflow in a third mode. It builds and checks all four packages and uploads each one as a run artifact for 14 days, plus a combined `SyncLife-Beta-<name>` artifact with `SHA256SUMS.txt`, the manifest and `INSTALL.md`.
- **Limits.**
  - A package is uploaded only when every check of its job passed. The combined artifact is assembled only from a fully verified manifest, and each file is re-hashed first.
  - Beta builds are demo-only: the run fails at its first step if a household server origin is set.
  - No GitHub Release, tag, Pages site or store is used, and the workflow has no write permission.
  - `candidate/**` stays verify-only. The owner's manual run is unchanged.
- **What this weakens.** Anyone with write access can cause an upload by pushing a `beta/**` branch; the owner-only condition does not apply to this mode. The repository is public, so any signed-in GitHub user who finds the run can download the artifacts while they exist. "Personal testing" therefore rests on the packages holding only the app and fictional demo data, not on secrecy.
- **Signing.** The APK uses the owner's keystore when its four secrets exist, otherwise a per-run debug key. The DMG is ad-hoc signed and not notarised. The IPA is unsigned, for SideStore or Xcode with a free Apple ID. No paid Apple membership is involved.
- **Revisit** when a household server is configured: server-connected builds must not use this mode.
