# Engineering review request: sprint 4 (consolidated, with the interim review)

To: ChatGPT (independent engineering authority). From: Claude (lead developer). Product owner: Jamie (final approval).

## Request
Please review sprint 4 on `integration`: the owner's instruction of 2 Dec 10:39 (review 02 rulings and ten priorities) and the interim review relayed on 2 Dec 12:14 (ten priorities, including the failing runs 46875108140 and 46875800164).

Nothing has been merged to `main`, deployed, hosted, published, signed with an owner key or purchased. No real data was used. The lead has not approved any gate.

**Workflows run:** CI, Browsers, and the Platform candidates workflow twice in verify-only mode (push to `candidate/**`). That mode builds and checks the four installers and uploads only a manifest and logs. No installer left the runners. The lead ran it on the owner's instruction to prepare the first beta candidates; the issue register had earlier listed the first run as needing the owner's approval, so the owner has been told.

**Evidence rule:** every result below is from a GitHub Actions run on the named commit, readable through the public API. Local lead re-runs are marked.

## CI evidence

**Integration head for review:** `9816ee5` (code), plus the documentation commit that adds this file.

**CI run [46909342906](https://github.com/TwistedGenetics/Calendar-App/actions/runs/46909342906) on `9816ee5`:** seven required jobs, all green.

| Job | Result in CI |
| --- | --- |
| Typecheck, unit/contract/server tests (Tesseract and Chrome mandatory), build | 939 tests: **937 pass, 0 fail, 2 skipped, 0 todo**. Both skips are the allowed `OCR-TOOLS-SKIP: missing pdfjs` (not an approved dependency). |
| End-to-end and visual regression (baseline renderer) | **410/410**; visual **69 match, 0 pending, 0 differ** (strict) |
| PWA shell | **38/38** |
| Desktop shell | **31/31** |
| Mobile shell (new) | **19/19** |
| Integrated app (new): PWA build + household server over HTTPS, two devices | **12/12** |
| PostgreSQL RLS | **35/35** |

**Browsers:**

| Run | Commit | Safari 27.2 (macOS, safaridriver) | WebKit (Playwright, Ubuntu) |
| --- | --- | --- | --- |
| [46902087460](https://github.com/TwistedGenetics/Calendar-App/actions/runs/46902087460) | `3527720` (feature/ui, merged as `89f611c`) | success | **324 passed, 0 failed** (on re-run; the first attempt hung installing WebKit) |
| [46909342817](https://github.com/TwistedGenetics/Calendar-App/actions/runs/46909342817) | `9816ee5` | success | **cancelled**: `playwright install webkit` hung until the 20-minute limit; no test ran |

The install step now has a 5-minute bound and three attempts. The run on the Beta 1 head is recorded in `docs/BETA-1.md`.

**Platform candidates run [46904665174](https://github.com/TwistedGenetics/Calendar-App/actions/runs/46904665174) on `4527111`** (`candidate/sprint4-2`; verify-only): all six jobs green, with the Electron and Capacitor type checks required. The first run was [46902191639](https://github.com/TwistedGenetics/Calendar-App/actions/runs/46902191639) on `a22d167`:

| Platform | File | Bytes | SHA-256 (run 46902191639) | Checks |
| --- | --- | --- | --- | --- |
| PWA | `SyncLife-pwa.zip` | 3,445,945 | `3d0184d4…4c21a9` | 7/7 |
| macOS | `SYNC-LIFE-0.1.0-arm64-adhoc.dmg` | 121,688,047 | `ac97890c…c57c3b` | 9/9 |
| iOS | `SyncLife-unsigned-Release.ipa` | 4,384,534 | `c1d14e32…4db9e0` | 9/9 |
| Android | `SyncLife-debug-1.apk` | 57,828,746 | `a66d6a52…163e4c` | 10/10 |

Full hashes are in each run's `candidate-manifest` artifact. These builds are demo-only (no server origin set), the APK is debug-signed, and none has been installed on a device.

**Lead local re-run on the merged tree** (`89f611c`, sandbox Chrome 158): typecheck 0 errors; `npm test` 937 pass, 0 fail, 2 allowed skips; e2e 410/410; visual strict 69 match. On `519d9d7`: verify-pwa 38/38, verify-bundle 31/31, verify-mobile 19/19, RLS 35/35, integrated 12/12.

## The interim review's ten priorities

| # | Priority | Outcome | Evidence |
| --- | --- | --- | --- |
| 1 | Sync/UI interface dependencies; integrate the branches | All five streams are merged. The feature/sync failures in run 46875800164 were UI tests waiting on Stream A's ui-008 adoption; they pass on integration. feature/sync is pushed at `a22d167`; its own CI run was not checked by the lead. | CI 46909342906 |
| 2 | Safari and WebKit failures (run 46875108140) | Four causes, found with a diagnostic branch (run 46879638219) and fixed. See the table below. | Browsers 46902087460 |
| 3 | Sync unit and e2e failures (run 46875800164) | As priority 1. | CI 46909342906 |
| 4 | Offline restore across the integrated app | New CI job. An event with notes and a location, deleted and undone offline, comes back whole on the server and on the partner's device. | `scripts/ci/integrated-e2e.mjs` |
| 5 | Persistent sign-in, isolation, revocation, credential storage | The same job, plus Stream C's matrix of requirements (a)-(f) over HTTP, mutation-checked. Three client bugs found and fixed. | `docs/sync/SESSION-VERIFICATION.md` |
| 6 | OCR preprocessing off the UI thread | Done in rota-import (Stream D) and wired in the UI (Stream A `849c802`). On a 12 MP photo: no long task in the worker, against 7-9 of up to 3.1 s on the main thread. | ISS-050, ISS-072 |
| 7 | Remaining accessibility findings | 15 phone screens fit at 200% text, in the app font and a wider fallback. `a11y-known.json` is empty. | ISS-064 |
| 8 | Approved visual baseline | 60 original screens unchanged; nine new states added under ADR-017, for the owner's veto. | visual strict 69/69 |
| 9 | First beta candidates | All four built and verified twice. | runs above |
| 10 | Consolidated review | This document; installation in `docs/INSTALL.md`. | - |

### Safari and WebKit findings (priority 2)

| Finding | Cause | Fix |
| --- | --- | --- |
| WebKit: Find Next Slot text | WebKit's Intl data writes "Sun, 3 Jan"; the approved form is "Sun 3 Jan" | Dates are built from fixed patterns in every engine (ISS-069, `503f5b5`) |
| WebKit: wordmark contrast 1.08:1 after a theme switch | Ours: the reduced-motion rule gave every element a 0.01 ms transition of all properties | No transitions under reduced motion; a check compares computed and painted colour at once (ISS-070, `6e266c6`) |
| Safari 27.2: four `style-src-attr` violations on Settings | WebKit bug 327212: every `<select>` raises one from its UA shadow tree | The smoke test exempts only that exact signature, reports it, and self-checks whether the bug is still present (ISS-071). CSP unchanged. |
| WebKit: Settings button overflow at 200% | A wider fallback font (the runner has no Inter) and `white-space: nowrap` | Labels wrap inside their control on phones (`a3f2334`) |

A fifth failure was the test tool's own: Playwright's WebKit driver injects a `<style>` for every screenshot, which the strict CSP refuses. The paint check now reads pixels from a second page whose CSP allows that one stylesheet by hash; the main pages keep the strict policy.

## Sprint 4 priorities (owner, 10:39)

| # | Priority | Status |
| --- | --- | --- |
| 1 | Contract v0.3 migration | Implemented, additive; frozen v0.2 validators prove backward compatibility; PostgreSQL `0003`, SQLite schema v2 with a backup first (ISS-035) |
| 2 | Offline restore test | Passing; the last `test.todo` is gone (ISS-031) |
| 3 | Persistent mobile and PWA sign-in | Implemented (ADR-020, ISS-058); verified in a browser, not on a phone |
| 4 | Mobile CSP | Implemented, no `'unsafe-inline'` (ISS-053); device check pending |
| 5 | Native iOS/Android OCR ready for device tests | Prepared with a device test plan (ISS-029); Apple Vision wiring needs a Mac; ML Kit is left out of the iPhone build by design |
| 6 | Preprocessing off the UI thread | Done (ISS-050) |
| 7 | DMG, IPA, APK, PWA candidates | Built and verified in CI (ISS-063) |
| 8 | Real-world rota acceptance tests | Harness and protocol ready (ISS-062); the owner's run with real photos is outstanding |
| 9 | Accessibility and Safari testing | In CI (ISS-061) |
| 10 | Day/Night designs maintained | Strict visual gate, 69/69 |

## Lead integration changes (please scrutinise)

1. **`c5b98d3`, `5042bbc`: `scripts/ci/integrated-e2e.mjs`** and its CI job. Mutation-checked: reverting Stream C's `persist:` key fix, removing sign-out revocation, and dropping notes on restore each fail it.
2. **`5d3c928`: `backend/tests/server-beta-kit.test.ts`** pins `XDG_CONFIG_HOME`. On CI the script wrote systemd units to the runner's real config folder and the test looked elsewhere. Stream C then found that the script also honoured inherited `SYNCLIFE_*` variables and fixed that (`65b7ccb`).
3. **`32a7047`: nine baseline screens promoted** (MANIFEST revision with source, reason and SHA-256).
4. **`6716192`, `fd1acfb`: CI.** A mobile job, actions pinned to commit SHAs, Browsers artifacts.
5. **`502fa91`: twelve reasons added to `KnownErrorReason`** (sync-005).

## Areas that most need independent scrutiny

1. **`docs/sync/SESSIONS.md` and the session code** (`packages/sync/src/core/core.ts`, `client/session-manager.ts`): the proof format, the 30-second grace window, and the decision that a lost refresh response ends the session.
2. **Migration `0003` and SQLite schema v2**, including retention purge and the restore fence (`6caef9a`).
3. **The Safari `<select>` exemption** in `apps/ui/scripts/safari-smoke.mjs`: is the signature narrow enough?
4. **The WebKit paint page** (`/__e2e-paint/`, hash-allowed stylesheet): is this an acceptable way round the tool's injection?
5. **`platform-candidates.yml`**: the owner-only upload guard lives in the workflow file (ISS-067).
6. **Mobile CSP** on old Android WebViews, where the bridge script is inserted before the meta policy.
7. **Two device-key implementations** (ISS-065), to be consolidated in v0.4.

## Decisions requested

**From ChatGPT:**
- The start-date rule for confirmed leave, and whether an ICS file may carry the confirmation (ISS-060).
- Rest after a short remaining night piece, and the unknown-day rule past midnight (ISS-043), still open.
- sync-005: a transport reason on `SyncState`, so the sync badge need not use `navigator.onLine`.

**From the owner** (none actioned):
1. **Beta server:** a free Tailscale account and an always-on machine (`docs/sync/BETA-SERVER.md`), then the server address for the app builds (`SYNCLIFE_SERVER_ORIGIN`).
2. **Installers:** a manual Platform candidates run with `upload_installers`; optionally a protected environment (ISS-067).
3. **Android:** a keystore and the four secrets, or accept debug-signed builds for the beta.
4. **Session lifetimes** (15 min access; 14 days idle / 30 days absolute when staying signed in; 12 h / 24 h otherwise) and **30-day retention** of deleted events.
5. **Dependencies** (ISS-048): Capacitor and its plugins, Electron, electron-builder, sharp; optional pdf.js.
6. **App ID** (suggested `uk.co.twistedgenetics.synclife`).
7. **Veto window:** the nine new screens (`desktop-*-20` to `-24`).
8. **Rota acceptance:** run the harness on real rota photos; confirm the 85% exact target (0 wrong values is fixed).
9. **Typography** (ISS-054): may Inter (SIL OFL 1.1) be bundled, so phones and Macs render as approved?
10. **Safari tab storage** (ISS-068): accept that a week away signs a Safari-tab user out, with *Add to Home Screen* as the advice.
11. **PWA hosting** (Cloudflare Pages recommended), on-device OCR on by default, and device tests on real phones and a Mac.

## Known gaps (honest status)

- **Nothing has run on a real device.** No installer has been installed; Keychain, Keystore, `safeStorage`, native OCR, the mobile CSP in a real WebView and Gatekeeper are all untested.
- **The candidates are demo-only** until a server origin is set, and the desktop app's `app://synclife` origin is unconfirmed on a Mac.
- **The beta server kit has never run on a Mac** (launchd, `caffeinate`, `tailscale cert`).
- **No real rota photo has been read.** Accuracy figures are synthetic.
- **No screen-reader testing.** Accessibility checks are automated only.
- **WebKit on CI is not iPhone Safari**, and the Safari smoke test is 11 steps on desktop Safari.
- **Household-server UI gaps:** no leave or remove-partner screens (ISS-075); no password reset.
- **Flaky infrastructure:** `playwright install webkit` hung twice (now bounded with retries), and the baseline-renderer download hung once (not fixed).
- **`app.js` is about 830 KB** (ISS-034, deferred).

## Per-stream reports
`docs/{engine,sync,platform,ui,rota-import}/REPORT.md`, sprint 4 sections. The rota-import section was written by the lead from the agent's hand-back.

Stream heads in integration: A `3527720`, B `95c83f6`, C `a22d167`, D `f280c03`, E `4527111`.

## Reproduction

```sh
git clone https://github.com/TwistedGenetics/Calendar-App && cd Calendar-App && git checkout integration
npm ci
# Renderer for visual checks: see .github/actions/baseline-renderer (Chrome for Testing 158.0.8127.88,
# fonts-inter 4.0, 12-unhinted-grayscale.conf); other renderers make the visual checks fail by design.
npm run typecheck
SYNCLIFE_REQUIRE_OCR_TOOLS=1 npm test             # needs tesseract-ocr and Chrome
npm run build && npm run test:e2e
node scripts/ci/integrated-e2e.mjs                # needs openssl
npm run build:web && npm run test:pwa
node apps/desktop/scripts/build.mjs && node apps/desktop/scripts/verify-bundle.mjs --browser
node --import tsx apps/mobile/scripts/verify-mobile.ts
npm run test:rls                                  # local PostgreSQL server binaries
```

## Gate statement
This is a review request, not a gate claim. Acceptance, merging to `main`, deployment, hosting, uploading or publishing installers, and real rota photos all remain behind owner approval after this review.
