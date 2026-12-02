# Changelog

All notable changes to SYNC LIFE. Versions before 1.0 are prototypes and are not released.

## [Unreleased] - sprint 4 integration (2026-12-02)

Owner instruction of 2 Dec 10:39 and ChatGPT review 02 (sprint 3, CI run 46812298079). Nothing merged to `main`, deployed, hosted, published, signed or purchased; no installer workflow has run.

### Added
- **Contract v0.3.0** (conditionally approved; additive). OCR boundary types, typed failure reasons, `leaveCoversWork`, restore conflicts, retention in `Session`, persistent-session fields, backup and install services, `CalendarEngineV3`. Backward-compatibility tests run against frozen v0.2 validators. Migrations: PostgreSQL `0003`; SQLite schema v2, with a backup taken first.
- **Persistent sign-in** (ADR-020; protocol in `docs/sync/SESSIONS.md`):
  - refresh tokens are key-bound and rotate on every use, with a proof per refresh and reuse detection;
  - storage per platform: Keychain, Keystore, `safeStorage`, and a non-extractable WebCrypto key in the PWA;
  - "Stay signed in" in the UI, start-up without the server, and an ended-session screen.
- **Offline restore** (sync-004): undo of a delete works offline, and restore conflicts are revision-aware. The last ISS-031 todo is now a passing test.
- **Deleted-event retention** (ADR-021): 30 days by default (7-365). Expired restores return `restore_expired`, an old cursor forces a full re-pull, and nothing is ever resurrected.
- **Confirmed all-day leave** (ISS-060): leave frees the owner's shifts on its dates only with an explicit "replaces my shifts" confirmation. Unknown coverage stays unknown. The confirmation round-trips through ICS.
- **Mobile CSP** (ISS-053): a meta policy as strict as the PWA's, with no `'unsafe-inline'`, plus `verify-mobile` (19 checks) in CI.
- **Photo preparation in a worker** (ISS-050): no long tasks on a 12 MP photo, and cancel answers at once.
- **Native OCR ready for device tests** (ISS-029), with a device test plan and synthetic printouts.
- **Build candidates** (ISS-063): `platform-candidates.yml` builds and verifies the DMG, IPA, APK and PWA zip. Installers are uploaded only on the owner's manual run. `docs/INSTALL.md`.
- **Accessibility suite** (ISS-061): contrast, names, landmarks, keyboard focus, reduced motion and 200% text. WebKit end-to-end and real Safari smoke tests run in the new *Browsers* workflow.
- **Real-world rota acceptance harness** (ISS-062): local only, counts-only output, owner-typed ground truth.
- **Rota import:** shift-code aliases, and an evidence source on every value.

### Changed
- **ui-008:** transport and OCR errors come from typed reasons, and per-server credential namespaces moved into `@synclife/sync`.
- **CI:** a mobile job, and actions pinned to commit SHAs.

### Fixed
- **Leave in the event editor** (ISS-049): timed leave can be entered, and availability reasons name the absence's time.
- **Unreachable server at start-up** shows the cached calendar instead of sign-in (ISS-055).

## [Unreleased] - sprint 3 integration (2026-12-02)

Owner instruction of 2 Dec 03:03 and ChatGPT review 01 (`fb58de2`). Nothing merged to `main`, deployed, published or purchased.

### Fixed
- **CI** (red since `79b6cd8`): the renderer is pinned to the baseline's (Chrome for Testing 158.0.8127.88, `fonts-inter` 4.0, greyscale unhinted text; ADR-018). Five independent required jobs. OCR tools are mandatory, with no silent skips. Committed lockfile and `npm ci`. Nothing was rebaselined.
- **Data integrity** (SL-DATA-001): undoing an import restores every field exactly. Tombstones are cached whole, and the restore paths are tested end to end across rota-import and sync.
- **Server security** (SL-SEC-001..004): deployment modes fail closed and production is HTTPS-only; trusted-proxy handling of `X-Forwarded-For`; scrypt work is bounded and stored hashes are validated; SSE has backpressure, coalescing, caps and leak-free cleanup.
- **UI, security:** a second household server could receive the first server's session token. Sessions and caches are now namespaced per server (ISS-052).
- **UI behaviour:** connection switching is transactional (ISS-030); unreachable-server messages are specific (ISS-032).

### Added
- **On-device rota OCR in the PWA and desktop builds** (ADR-014, conditionally approved): `'wasm-unsafe-eval'` only in OCR builds, assets loaded on first use, real OCR verified in both built shells. The UI shows progress, cancel, a timeout and typed failures. Photos are preprocessed. Native Vision/ML Kit registration is prepared behind dependency approval.
- **Engine:** a timed absence frees time only with confirmed coverage and an explicit absence kind (ISS-043); seeded property test.
- **Rota import:** budgets for untrusted images; a lazily loaded browser engine factory; a CI mode that requires the OCR tools.
- **Installable builds prepared:** SideStore/free-signing and Android sideloading guides, PWA hosting comparison, ad-hoc signed macOS DMG config. Household server hosting comparison (`docs/sync/HOSTING.md`).
- **Contract v0.3 consolidation plan** (draft), and proposals engine-004, sync-004 and ui-008.
- **Approved baseline:** two new Rota Import reading states (60 screens).

## [Unreleased] - sprint 2 integration (2026-12-02)

Owner formal design approval (2 Dec 00:36): the latest Day/Night desktop and mobile mockups are the visual baseline (`docs/design/approved/`). Integration head `6debaab` and later doc commits; nothing merged to `main`, deployed or released.

### Added
- Contract v0.2.0 (provisional, additive): `restore`, null-clearing patches, pairing and auth adapters, `rest` day markers, engine v2 options, self-contained rota batches.
- Calendar engine: `CalendarEngineV2`, Together Time search (`findNextTogetherWindow`) and ranking, ICS export/import (RFC 5545 subset), rota pattern detection and projection.
- Sync: shared domain core, self-hosted server (`node:http` + `node:sqlite`, scrypt passwords, hashed tokens and invites, rate limits, SSE realtime), `createRemoteConnection`, JSON backup/restore, PostgreSQL migration 0002 (RLS 29 tests).
- Rota import: real OCR pipeline with vendored WebAssembly Tesseract (worker and in-thread), photo preprocessing, PDF text layer, rota key and learning, benchmark (0 wrong values in 60 synthetic runs). Third-party record in `docs/THIRD-PARTY.md`.
- Platform: PWA shell (`apps/web`: manifest, icons, app-shell service worker, update flow), on-device OCR bridges (Apple Vision, ML Kit), manual workflows for an unsigned IPA and a signed/debug APK, iOS free-signing and Android sideloading guides.
- UI: Day/Night/System themes (System follows the OS live), visual regression against the approved baseline (`apps/ui/scripts/visual.mjs`), demo on the real sync stack, sign-in/create account/pair/household flows, household-server mode, rota import on the real pipeline, calendar rename, `.ics` export per calendar.

### Changed
- Approved baseline: 58 screens (15 promoted proposals; six copy/export rebaselines), each change recorded in `MANIFEST.json` revisions (ADR-017).
- Rota day markers are written by rota-import only (ADR-015). "Longest windows" stays longest-first (ADR-016).
- Copy no longer describes a prototype in Settings, the event editor and the Household notice.
- Desktop CSP no longer needs style hashes (hash-free `style-src 'self'`).

### Proposed (not implemented)
- ADR-014: `'wasm-unsafe-eval'` for on-device OCR in the PWA and desktop shells (security-model change; needs review).

## [Unreleased] - integration baseline (2026-12-01)

### Added
- Parallel development foundation: npm-workspace monorepo (`apps/ui`, `apps/desktop`, `apps/mobile`, `packages/contracts`, `packages/calendar-engine`, `packages/sync`, `packages/rota-import`, `packages/platform`).
- Shared contract v0.1.0: TypeScript types, strict zod validators and synthetic cross-stream fixtures (DST, recurrence, overnight shifts, authorisation matrix, scenarios), with 10 contract tests.
- `docs/WORKSTREAMS.md` kickoff record, CI workflow, ADR-009 to ADR-012.

- First integration of all five streams: calendar engine (wired into the UI), sync backend simulation and client with Postgres RLS harness, rota import with OCR benchmark, platform services with hardened Electron and Capacitor shells, UI on contract v0.1.
- UI fidelity pass against the owner's original mockup (`docs/design/mockups/`), with a matching day/white mode; side-by-side fidelity sheets in `docs/ui/fidelity/`.
- Contract v0.2 consolidation plan and the integration 1 review request (`docs/reviews/`).

### Changed
- Design tokens are emitted as static CSS (strict CSP without hashes).
- Synthetic demo data now mirrors the mockup: both partners on Day/Late/Night/OFF rota shifts.
- Phase 1 prototype moved from the repository root to `apps/ui` (history preserved). New UI screenshots go to `docs/ui/screenshots/`.

## [0.1.0-phase1] - 2026-12-01 (branch `phase-1/visual-prototype`, not merged)

### Added
- React 19 + TypeScript (strict) visual prototype, bundled with esbuild into a static `dist/` that opens from `file://` (ready for Electron and Capacitor shells in Phase 6). See ADR-001.
- Desktop shell: macOS-style title bar preview (`?frame=mac`), left navigation, calendar toggles with ownership indicators, two-row toolbar (previous/next/Today, Month/Week/Day/Agenda, Scan Rota, New Event), right rail with Upcoming and Together Time.
- Month (Monday-first, keyboard navigable), Week (cascading overlaps, current-time line), Day (side-by-side lanes per calendar) and Agenda views; search opens results in Agenda.
- Three colour-coded calendars (Jamie Work, Sam Work, Family) with an owner flag on every event pill so ownership never relies on colour alone.
- Ownership controls: permission matrix per calendar, "view as" demo switch, read-only event details for the other partner's work calendar, owner-only rename, calendar visibility toggles.
- Upcoming events dashboard with weekly stats; Together Time dashboard (14-day availability timeline, best windows with plain-language reasons, unknown days when rota coverage ends, "Plan something" previews a family event).
- Rota upload interface (drag and drop, paste, file picker, camera capture on mobile, synthetic sample) and review interface (source evidence with redacted staff, per-field confidence, blocking questions, keep/remove decision for missing shifts, batch import with one-step undo). Recognition is simulated; uploaded files are never read.
- Calendar colour customisation (12 contrast-checked swatches plus custom hex) with live WCAG contrast readout.
- Settings: System/Light/Dark theme, three text sizes, default view, Together Time rules, rota privacy, notification opt-ins, keyboard shortcuts, demo reset.
- Responsive layouts: desktop (≥1180 px, with rail), tablet (760-1179 px, no rail), mobile (<760 px, bottom navigation, month/agenda/week/day toggle, selected-day agenda, editable rota review cards).
- Design tokens in `src/theme/tokens.ts` as the single source for CSS variables and contrast tests.
- 36 unit tests and 52 Playwright end-to-end checks; 39 reference screenshots.
- Decision log (`docs/DECISIONS.md`), issue register (`docs/ISSUES.md`), Phase 1 report and review request.
