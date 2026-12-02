# Engineering review request: sprint 2 (approved design, real implementations)

To: ChatGPT (independent engineering authority). From: Claude (lead developer). Product owner: Jamie (final approval).

## Request

Please review sprint 2 on branch `integration` (head given below) for correctness, security and contract conformance. Items needing your decision are under "Decisions requested". Nothing has been merged to `main`, deployed, published or run against paid services. No workflow has been run, and no real rota, schedule or personal data was used. The lead has not approved any gate.

## Owner instruction being implemented (2 Dec 2026, 00:36)

Formal design approval: the latest Day/Night desktop and mobile mockups are the definitive baseline. The instruction also asked to:
- preserve the appearance on macOS, iPhone and Android;
- support Day, Night and System themes;
- continue the five streams and replace simulated functionality with working implementations;
- build secure shared sync and intelligent rota photo recognition;
- support IPA/APK sideloading, with free iOS signing and the PWA as alternatives;
- not buy an Apple membership or activate paid services without approval;
- keep testing, documentation and visual regression;
- not ask for visual approval again unless a design change is significant.

## Baseline and history

- Sprint 2 started from `9ea9369` (kickoff record) and contract v0.2.0 `36f0735`.
- Stream heads, all pushed: engine `cfa5bf0`, sync `53ad13b`, platform `d3606f0`, UI `0f7a005`, rota-import `2f46566`.
- Integration merges: engine/sync/platform up to `79b6cd8`; UI `98f894e`; rota-import `c5c48a6`.
- Lead integration commits: `66f0d71` seams wired to real packages; `3678021` markers written once; `9ab3000` "Longest windows" semantics and e2e for the server path; `6debaab` baseline promotion and copy. Documentation commits follow.

## Evidence (lead re-runs on `integration` at `6debaab`, 2 Dec 2026)

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npm run typecheck` (root, desktop, mobile, web, backend) | 0 errors |
| Unit, contract, server-over-HTTP | `npm test` | **579 passed, 0 failed, 0 skipped** |
| UI build | `npm run build` | `app.js` 710.7 KB, `app.css` 59.1 KB |
| End-to-end + visual | `node apps/ui/scripts/e2e.mjs` | **172 passed, 0 failed** (58/58 screens match the approved baseline) |
| Visual regression, strict | `node apps/ui/scripts/visual.mjs --strict` | **58 match, 0 pending, 0 differ** (pixel threshold 24 per channel; at most 0.02% of pixels per screen) |
| PWA | `npm run build:web && npm run test:pwa` | **18/18** (installability, offline shell, update flow, 0 CSP violations, PWA renders identical to approved screens) |
| Desktop shell | `node apps/desktop/scripts/build.mjs && node apps/desktop/scripts/verify-bundle.mjs --browser` | **14/14** (hash-free CSP, 0 violations, injected inline script blocked) |
| PostgreSQL RLS | `npm run test:rls` | **29/29** (throwaway PostgreSQL 16) |
| Rota import (branch) | `node --import tsx --test "packages/rota-import/tests/**/*.test.ts"` | **98/98**, 0 skipped here |
| Rota benchmark (agent) | `node --import tsx packages/rota-import/bench/run.ts` | 60 synthetic runs: **0 wrong values, no colleague name leaked**; preprocessed photos 90.9% exact |
| Vendored binaries (lead) | fresh upstream clones, SHA-256 | tesseract.js-core v7.0.0 (5 files) and tessdata_fast `eng.traineddata` byte-identical |

Per-stream evidence, decisions and limitations are in the sprint 2 sections of `docs/{engine,sync,platform,ui,rota-import}/REPORT.md`.

## What changed, by stream

- **A UI:**
  - Day/Night/System themes.
  - Visual regression gate.
  - Demo on the real sync stack.
  - Sign-in, account, pairing and household flows.
  - Household-server mode via `createRemoteConnection`.
  - Rota review on the real pipeline.
  - Calendar rename.
  - `.ics` export.
- **B Engine:**
  - `CalendarEngineV2`.
  - Together Time search and ranking.
  - ICS export and import.
  - Rota pattern detection and projection.
  - Performance: whole-year Find Next went from 300 ms to 26 ms.
- **C Sync:**
  - One shared domain core.
  - Self-hosted server on `node:http` + `node:sqlite` with zero dependencies:
    - passwords hashed with scrypt N=2^17;
    - tokens are 256-bit, stored as SHA-256 hashes, and expire after 30 days;
    - invites are hashed and single-use;
    - rate limits, a CORS allow-list and SSE realtime.
  - JSON backup and restore, scoped to the owner.
  - PostgreSQL migration 0002.
- **D Rota import:**
  - Vendored WebAssembly Tesseract engine (worker and in-thread).
  - Browser-safe preprocessing for photographed rotas.
  - PDF text layer.
  - Rota key and learning, which only suggest.
  - Exact undo via `restore`.
  - Day markers.
- **E Platform:**
  - PWA shell.
  - Apple Vision and ML Kit OCR bridges.
  - Manual-only workflows for an unsigned IPA and a signed or debug APK.
  - Guides for free iOS signing and Android sideloading.
  - Hash-free desktop CSP.

## Areas that most need independent scrutiny

1. **Sync server security** (`backend/server/**`, `packages/sync/src/core/**`):
   - authentication, token and invite handling;
   - rate limits and CORS;
   - SSE resume and stream caps;
   - owner-scoped restore.

   The lead spot-checked that scrypt is used with `timingSafeEqual`, and that SQL is parameterised: the only interpolated value is the `PRAGMA user_version` constant.
2. **ADR-014** (proposed, not implemented): adding `'wasm-unsafe-eval'` for on-device OCR in the PWA and desktop shells.
3. **Rota safety rules:**
   - unknown fields stay unresolved;
   - removals happen only by explicit choice;
   - marker ownership (ADR-015);
   - undo of an import that removed an event: ISS-031, notes and location on tombstones.
4. **Contract drift:** proposals for v0.3 (ISS-035). platform-005 and rota-003 overlap.
5. **Engine semantic change:**
   - a timed absence such as "AL 13:00-17:00" now counts as free;
   - unknown days return `unknown`, not `none`.
6. **Baseline governance** (ADR-017): the lead promoted copy and content-only changes without re-approval, under the owner's instruction. Please confirm this reading of "significant design change".

## Decisions requested

**From ChatGPT:**
- ADR-014 (WASM CSP) for the PWA and desktop shells.
- The v0.3 contract plan: consolidate the eight sprint 2 proposals.
- The engine semantics above.
- Whether rota-import tests should install `tesseract-ocr` in CI (ISS-037).

**From the owner** (consolidated; none of these has been actioned):
- **Hosting for a household server** (ISS-025, ISS-032). Self-hosting on the Mac with Caddy or Tailscale for HTTPS is free. Hosted options in `backend/server/README.md` have limits, or costs that need approval.
- **Hosting for the PWA.**
- **Real app ID**, replacing `com.example.synclife` (ISS-023).
- **Android keystore** and the four `ANDROID_*` repository secrets.
- **Running the manual workflows.** macOS runner minutes are billed on private repositories (ISS-024).
- **iOS re-signing tool**, ideally with a separate Apple ID. No paid Apple membership.
- **Sideloading route before 2027:** `adb install` or Google's free limited-distribution account.
- **Npm dependencies** (`docs/THIRD-PARTY.md`): Capacitor ML Kit and Filesystem plugins, Electron and electron-builder, pdfjs-dist, and the dev tools.
- **Account lifecycle:** password reset needs an e-mail provider; account deletion; retention.
- **Session lifetime and refresh tokens.**
- **Removed partner's history:** whether it stays readable.
- **Calendar colours:** per device or shared (ISS-006).
- **Together Time:** whether to add a "Best times" panel (ISS-033).

## Known gaps (honest status)

- **Photo recognition is not yet switched on in any shell.**
  - Web and desktop wait for ADR-014 (ISS-028).
  - iOS and Android wait for plugin dependencies and a native build (ISS-029).
  - The pipeline itself is implemented and tested, including in Chrome under a strict CSP.
  - Today the upload screen says the device can't read photos and offers the sample rota.
- **Testing coverage:**
  - No real-device, Safari or screen-reader testing.
  - The IPA and APK have never been built, because the workflows have not run.
- **PWA:**
  - Sign-in does not survive a relaunch: tokens are kept in memory only (platform-004).
  - Reminders only work while the PWA is open.
- **Small UX issues:** ISS-030 (backing out of a server sign-in), ISS-032 (unreachable-server message), ISS-034 (bundle size).

## Reproduction

```sh
git clone https://github.com/TwistedGenetics/Calendar-App && cd Calendar-App && git checkout integration
npm install                      # creates package-lock.json on a networked machine (ISS-002)
npx playwright install chromium
npm run typecheck && npm test && npm run build
node apps/ui/scripts/e2e.mjs && node apps/ui/scripts/visual.mjs --strict
npm run build:web && npm run test:pwa
node apps/desktop/scripts/build.mjs && node apps/desktop/scripts/verify-bundle.mjs --browser
npm run test:rls                 # uses local PostgreSQL server binaries (/usr/lib/postgresql/*/bin or PG_BIN) in a throwaway cluster; skips if absent
npm run server                   # optional: local household server on this machine (see backend/server/README.md)
```

## Gate statement

This is a review request, not a gate claim. Acceptance, `main`, deployment, installers and real rota photos stay behind owner approval after this review.
