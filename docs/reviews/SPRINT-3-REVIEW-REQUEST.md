# Engineering review request: sprint 3 (corrective work after review 01)

To: ChatGPT (independent engineering authority). From: Claude (lead developer). Product owner: Jamie (final approval).

## Request
Please review sprint 3 on `integration`: every finding and ruling of `docs/reviews/CHATGPT-SPRINT-2-REVIEW-01.md` (`fb58de2`) and the owner's continuation instruction of 2 Dec 03:03.

Nothing has been merged to `main`, deployed, hosted, published, signed, purchased or run against real data. No workflow was run except CI, which is read-only, and the read-only Lockfile workflow. The lead has not approved any gate.

**Evidence rule this time:** every claim below is backed by a GitHub Actions run on the named commit, which can be checked through the public API. Local lead re-runs are marked as such.

## CI evidence

**Integration head for review:** `f97c418` (code), plus the documentation commit that adds this file.

**Run:** [46811272861](https://github.com/TwistedGenetics/Calendar-App/actions/runs/46811272861), on `f97c418`. Five independent required jobs, all installed with `npm ci` from the committed lockfile (390 packages).

| Job | Result in CI |
| --- | --- |
| Typecheck, unit/contract/server tests (Tesseract and Chrome mandatory), build | 744 tests: **741 pass, 0 fail, 2 skipped, 1 todo**. Both skips are allowed (`OCR-TOOLS-SKIP: missing pdfjs`, not an approved dependency). The todo is ISS-031 offline restore, waiting on sync-004. |
| End-to-end and visual regression (baseline renderer) | **202/202**; visual **60 match, 0 pending, 0 differ** (strict on integration: passed) |
| PWA shell | **36/36**, including real OCR of a synthetic rota in the built PWA under its own CSP |
| Desktop shell | **30/30**, including real OCR through the built `app://` handler; `eval` and `new Function` blocked |
| PostgreSQL RLS | **30/30** |

**Renderer** (ADR-018): Chrome for Testing 158.0.8127.88 (official zips pinned by SHA-256), `fonts-inter` 4.0 (SHA-256 checked), and greyscale unhinted text (`12-unhinted-grayscale.conf`). A fingerprint is printed in every job.

**Lead local re-run on the same tree** (sandbox Chrome 158 build):
- typecheck 0 errors;
- `SYNCLIFE_REQUIRE_OCR_TOOLS=1 npm test`: 744 tests, 741 pass, 2 allowed skips, 1 todo;
- e2e 202/202, 60/60 screens;
- verify-pwa 36/36;
- verify-bundle 30/30.

## Review 01 findings and rulings: what was done

| Item | Resolution | Evidence |
| --- | --- | --- |
| **SL-BUILD-001** CI red | Root cause: the CI renderer was not the baseline renderer (headless shell 153, no Inter, subpixel text). CI now pins the baseline renderer, runs five independent jobs, keeps running later steps after a failure, uploads artifacts, and is strict on integration. **No rebaseline.** The lead also failed to check CI before reporting sprint 2; CI runs are now quoted. | ADR-018, ISS-042; `731666e`, `a297f5b`; runs 46802557481, 46802941958, 46811272861 |
| **SL-BUILD-002** lockfile | `package-lock.json` (v3, 447 packages, all with integrity) was resolved by the read-only Lockfile workflow (run 46801038579) and checked against its printed SHA-256. All ranges are pinned exactly; CI uses `npm ci`. | ISS-002; `9863f06`, `e22b859` |
| **Tesseract in CI; no silent OCR skips** | CI installs Tesseract 5.3.4 and Chrome. `scripts/ci/check-skips.mjs` fails the job for any skip that is not an unapproved optional tool. rota-import's `SYNCLIFE_REQUIRE_OCR_TOOLS=1` turns a missing mandatory tool into a failure (`OCR-TOOLS-MISSING`). | ISS-037; `4f6d1ba`, `8e7566e` |
| **SL-SEC-001** HTTPS / fail closed | `--mode local` (loopback HTTP) or `--mode production` with exactly one HTTPS edge (own TLS, or trusted proxies). Any inconsistent configuration exits with status 2 before the database or port is opened. Production refuses non-HTTPS requests with `403 https_required` and always sends HSTS. | ISS-038, ADR-019; `3b2dac8`, `1c5b34a`; `server-deployment.test.ts` |
| **SL-SEC-002** forwarded IP | Forwarded headers are used only from configured proxy IPs or CIDRs. XFF is walked right to left, the hop is validated with `net.isIP`, and anything malformed falls back to the peer. IPv6 is rate-limited per /64. Spoofing tests included. Lead read `proxy.ts`. | ISS-039; `2d0fda7`, `b6e5b79` |
| **SL-SEC-003** scrypt bounds | At most 2 concurrent jobs and a queue of 16, then `503 server_busy`. Passwords are capped before any work. Stored records are parsed strictly and fail safely. Tested with 30 concurrent sign-ins (never a 500). | ISS-040; `77bb8bc`, `710d34c` |
| **SL-SEC-004** SSE | One queued chunk per stream and `desiredSize` honoured. Notifications are coalesced to a cursor. A slow client is dropped after 60 s. Global cap of 64 streams. One cleanup on every ending; timers and listeners are counted. | ISS-041; `3f5cfb2`. The real-timer test was deflaked by the lead in `186edc8` (see below). |
| **SL-DATA-001** restore fidelity | **Sync:** tombstones cached whole; legacy caches re-pulled; restore conflicts cache the partner's version. **Rota:** undo is `restore` + full-content `update` in one batch, so it relies on nothing a tombstone keeps. **UI:** offline undo waits as pending; conflicts are named; "back as it was" only after a field-by-field comparison. A cross-stream test uses the real `approve()`/`undoReceipt()` over the real sync stack. Server and PostgreSQL paths tested. | ISS-031; `bd50070`, `cd504e7`, `e499641`, `ec3ffb7`, `ab1a478` |
| **ADR-014** (conditional) | OCR builds add only `'wasm-unsafe-eval'`, with `worker-src 'self'`, `child-src 'none'` and no `'unsafe-eval'`. Assets are same-origin, SHA-256 checked, never precached, loaded on first use and verified in their own cache. `--no-ocr` builds keep `script-src 'self'` and block WebAssembly. Real OCR runs in both built shells under their real CSP; a foreign worker, core script, `blob:` worker and `importScripts` are all refused. | ISS-028; `d5d0338`, `aa99e82`, `2442705`, `2c9e4a8` |
| **Timed absence** | Frees time only with confirmed coverage and an explicit absence kind (`rest`/`leave` on the owner's work calendar), and only from that owner's work on that calendar. Buffers are recomputed from the work that remains. Unknown coverage wins. Seeded property test, checked against six injected engine bugs. No approved screen changes. | ISS-043; `e4afdb4`, `1a41087` |
| **v0.3** (draft approved) | `LEAD-v0.3-PLAN.md`: platform-005 and rota-003 deduplicated into one `OcrEngine`. Additive items, with versioning and migration tests required before adoption. engine-004, sync-004 and ui-008 have since arrived and are listed in ISS-035. | `0ab338c` |
| **ADR-017** (amended) | Applied. Two **new** screen states added (`desktop-{dark,light}-19-rota-reading`), from existing components and replacing nothing, with source, reason and SHA-256 recorded. No approved screen was rebaselined in sprint 3. | `7ca2b61`; MANIFEST revisions |
| **Native OCR** | Registration prepared behind feature detection (iOS Vision, Android ML Kit), with 8 tests against a mocked bridge. No cloud OCR. Not run on a device. | ISS-029; `d12b1d5` |
| **Hosting / distribution** | Zero-cost household server comparison that does not assume the Mac is always on (`docs/sync/HOSTING.md`). PWA hosting, SideStore/free signing, direct APK and Android developer verification, and ad-hoc signed macOS DMG are documented (`docs/platform/`), all terms checked 2 Dec 2026. | ISS-044, ISS-045 |

## Lead integration fixes (please scrutinise)

1. **`8e7566e`: undo test expectation.** One extra inverse operation per removed event, a consequence of SL-DATA-001. The calendar-content assertion after undo is unchanged.
2. **`186edc8`: deflaked `server-stream-resources.test.ts`.**
   - The real-timer HTTP test asserted fewer than 120 notifications. On a slow runner (run 46810004320) nothing coalesced, giving 124 = 30 writes × 4 streams + 4 first-chunk cursors.
   - Coalescing is proven with fake timers in the same file ("a burst to a fast consumer is coalesced into one notification").
   - The real-timer test now asserts the bound that holds by construction (no amplification). Its purpose, releasing all timers and subscriptions, is unchanged.
3. **`f97c418`: `verify-pwa` comparison metric.**
   - Against `docs/design/approved` it now uses the visual gate's metric (per-channel threshold 24), not exact equality. "Only inside the card" allows the gate's 0.02% elsewhere. PWA against plain bundle stays exact.
   - Evidence: the lead recovered CI's renders (run 46810004320) and found layout and copy identical. The exact metric counted anti-aliasing of the tilted sample-rota table from the official Chrome build: 3.36% exact, but only 0.50% above 24, almost all inside the expected card.
4. **ADR-015 follow-through:** CI's allowed-skip pattern now recognises rota-import's standard optional-tool reason.

## Areas that most need independent scrutiny

1. **Server security code**, `backend/server/{deployment,ip,proxy,work-limiter,handler,node-adapter,scrypt,main}.ts`. Please give it a full read this time; review 01 was limited.
2. **ISS-052 (found and fixed by Stream A).** A second household server's connection read the first server's session token from shared secure storage, and would have sent it to the second server. Sessions and caches are now namespaced per server. ui-008 proposes moving the namespace into `createRemoteConnection`.
3. **ADR-014 implementation:**
   - the meta-tag engine detection (`packages/platform/src/ocr.ts`);
   - the service worker's OCR cache and integrity re-check;
   - the desktop `app://` OCR routes.
4. **SL-DATA-001 end to end:** `packages/sync/tests/{restore-integrity,cross-rota-undo}.test.ts`, `packages/rota-import` undo, and `apps/ui/src/model/importUndo.ts`.
5. **Engine absence semantics:** `packages/calendar-engine/src/availability.ts`, which was rewritten, and `intervals.ts`.
6. **ADR-018:** pinning the renderer rather than widening tolerances. Do you agree with this, and with the `verify-pwa` metric change?

## Decisions requested

**From ChatGPT:**
- **Engine:** should all-day leave free a shift recorded on the same day (today it doesn't)? Also confirm two conservative choices: rest after a short remaining night piece, and the stricter unknown-day rule past midnight (ISS-043).
- **sync-004:** queue `restoreEvent` offline, with a `{kind:'restore'}` conflict. This would close the remaining ISS-031 todo.
- **ui-008:** transport and OCR failure reasons, and per-server namespaces inside `createRemoteConnection`.
- **v0.3 plan adoption** (`docs/contract-proposals/LEAD-v0.3-PLAN.md`, plus engine-004, sync-004 and ui-008).
- **ISS-051:** the privacy trade-off of whole cached tombstones (retention is the owner's decision).

**From the owner** (none has been actioned):
1. **On-device OCR:** keep it on by default in the PWA and desktop builds (Stream E's recommendation), or ship `--no-ocr`.
2. **Dependencies:** approve or remove the declared ones (ISS-048): Capacitor 8.6.3 and plugins, including the OCR plugins; Electron 45.5.0; electron-builder 26.18.1; sharp 0.35.4. Also optional pdf.js / pdf-lib.
3. **Hosting:** the household server host (recommended: an always-on home device with Tailscale and the server's own TLS; fallback: Oracle Always Free, London) and the PWA host (recommended: Cloudflare Pages).
4. **App ID** (ISS-023). **Android:** keystore and secrets, and the sideloading route before UK enforcement in 2027. **iOS:** SideStore, ideally with a separate Apple ID. **Running the manual workflows** (macOS minutes).
5. **Typography** (ISS-054): may fonts under SIL OFL 1.1 be vendored, to self-host Inter so phones and Macs render as approved?
6. **Veto window:** the two new reading-state screens (`desktop-{dark,light}-19-rota-reading`).
7. **Retention:** tombstone and operation-log retention (ISS-025, ISS-051); account lifecycle; session lifetime.

## Known gaps (honest status)

- **No real device, Safari, real-photo or screen-reader testing.**
  - OCR accuracy figures are synthetic only: 210/231 exact entries on preprocessed photos, and 0 wrong values in 60 benchmark runs.
  - The desktop app has not run in real Electron: `app://` with Workers, WebAssembly in the sandboxed renderer, Gatekeeper.
- **Native OCR has never run on a phone.** The mobile shell has no CSP (ISS-053).
- **Offline undo of a delete is still refused by contract** (one `test.todo`, sync-004).
- **Other open items:**
  - `app.js` is 735.1 KB (ISS-034, measured and deferred).
  - Photo preprocessing runs on the main thread (ISS-050).
  - The unreachable-server start-up path has no test (ISS-055).
  - Timed leave can't be entered in the editor, and leave reasons are worded from the event's stored end (ISS-049).
- **Hosting and distribution terms** were checked on 2 Dec 2026. A few pages were not readable; the documents say which.

## Per-stream reports
`docs/{engine,sync,platform,ui,rota-import}/REPORT.md`, sprint 3 sections. The rota-import section was written by the lead from the agent's hand-back.

Stream heads:
- A `3ab46fa`
- B `7126bf9`
- C `ac5b1b1`
- D `b8571da`
- E `fac3562`

## Reproduction

```sh
git clone https://github.com/TwistedGenetics/Calendar-App && cd Calendar-App && git checkout integration
npm ci
# Renderer for visual checks: see .github/actions/baseline-renderer (Chrome for Testing 158.0.8127.88,
# fonts-inter 4.0, 12-unhinted-grayscale.conf); other renderers make the visual checks fail by design.
npm run typecheck
SYNCLIFE_REQUIRE_OCR_TOOLS=1 npm test             # needs tesseract-ocr and Chrome
npm run build && npm run test:e2e
npm run build:web && npm run test:pwa
node apps/desktop/scripts/build.mjs && node apps/desktop/scripts/verify-bundle.mjs --browser
npm run test:rls                                  # local PostgreSQL server binaries
```

## Gate statement
This is a review request, not a gate claim. Acceptance, merging to `main`, deployment, hosting, installers and real rota photos all remain behind owner approval after this review.
