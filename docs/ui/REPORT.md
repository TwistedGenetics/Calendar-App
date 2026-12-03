# Stream A (UI) report

Written by the lead from the Stream A agent's hand-back report, because the agent's tool environment did not allow it to write report files. Figures marked "lead re-run" were reproduced independently.

| | |
| --- | --- |
| Branch | `feature/ui` (from integration `087056e`), integrated at `e05ad91` |
| Status | All must and should goals done. Visuals unchanged from Phase 1 by design; the **original mockup arrived afterwards** (docs/design/README.md) and a fidelity pass is the next UI task |

## Delivered
- **Mock `RepositoryAdapter`** (`apps/ui/src/adapters/mockRepository.ts`) on contract v0.1: AUTHZ_MATRIX enforcement, optimistic concurrency (`conflict` with the current event), operation-ID idempotency, atomic `applyBatch`, tombstones, change feed and subscriptions, offline queue and sync state.
- **Data layer on the contract:** all reads and writes (new, edit, delete, rota import apply and undo, calendar rename) go through the adapter with operation IDs and expected revisions; typed errors are shown accessibly. A mapping layer turns contract events into the existing view models, so components changed minimally.
- **Engine seam** (`apps/ui/src/services/engine.ts`): one import that the lead switched to `@synclife/calendar-engine` at integration.
- **Sync status indicator** (pending, offline, conflict) and a **conflict dialog** showing both revisions with an explicit choice; "Simulate offline" and "Simulate conflict" controls in Settings > Prototype.
- **ISS-004:** UK DD/MM/YYYY date entry replaces the native date picker. **ISS-013:** arrow-key navigation in Week and Day time grids.

## Commits
`c174253` prototype engine behind a seam · `e658ec6` mock RepositoryAdapter · `8a0a159` data layer on contract v0.1 · `54b3b32` re-imported leave day treated as duplicate · `f388239` sync status and simulated offline/conflict · `419dd53` UK date entry · `eb18dc0` arrow-key navigation · `3102b54` screenshots and proposals ui-001..003

## Tests
| Check | Result |
| --- | --- |
| Typecheck | 0 errors (lead re-run) |
| UI unit tests `node --import tsx --test "apps/ui/tests/unit/*.test.ts"` | **71 passed, 0 failed** (was 36; lead re-run) |
| Build | `app.js` 429.6 KB (was 317 KB: zod validators now ship with the client mock) |
| e2e `node apps/ui/scripts/e2e.mjs --screenshots` | **59 passed, 0 failed** (was 52), 41 screenshots; on the integrated build with the real engine: 59/59 (lead re-run) |
| Visual regression vs `docs/phase-1/screenshots` | Agent: 35/39 pixel-identical, 4 differ only by anti-aliasing (<= 50 pixels). Lead, integrated build with real engine: **39/39 identical** at a per-channel threshold of 24 |

Before switching over, the new contract seed matched Phase 1's demo data event for event, and Together Time matched over 252 days, including both DST weeks.

## Decisions
- UI slot keys (`jamie-work`) remain presentation keys; every write uses contract UUIDs.
- The editor keeps the revision it was opened from, so a partner's concurrent change becomes a conflict instead of being overwritten.
- New times are resolved explicitly through the engine; DST gaps and repeated hours are rejected with an explanation.
- Each "Viewing as" user is a separate simulated device with its own adapter, so offline queues survive switching.
- Calendar colour stays a per-device preference (ISS-006); names are shared data written through the repository.
- Repeating events are displayed but open read-only.

## Bugs found and fixed
Re-importing the same rota proposed the annual-leave day again (would have duplicated it); switching to a user whose simulated device was offline loaded no data.

## Limitations
Data and the offline queue are in memory and reset on reload; undoing a delete re-creates the event under a new ID (no restore operation in the contract); some components still take display names from fixture-derived `MEMBERS`; the slot cursor does not cross week boundaries; not tested on Safari, real devices or screen readers.

## Contract proposals
- ui-001: `updateCalendar` for renames (owner-only for work calendars).
- ui-002: a restore operation so undo keeps the event's ID.
- ui-003: pin down sync behaviour the UI relies on (online conflicts recorded, offline writes queue, rejected offline creates retracted, `null` clears optional fields, optional `ConflictRecord.base`).

---

# Fidelity pass against the owner's original mockup (2 Dec 2026)

Written by the lead from the Stream A agent's hand-back report. Branch `feature/ui` @ `de965fc` (from integration `8098b87`), integrated at `313c593`.

## Commits
`4906b08` static token CSS and AA-safe fills · `656ea69` mockup synthetic data · `89af692` desktop shell, header, month blocks, rail, Availability · `2455ff8` Rota Import viewfinder and Review Shifts · `f50305d` mobile pass · `f9a3ace` refinements from the fidelity sheets · `ae0a47a` e2e rewrite under strict CSP · `a6b380a` month rows never clip · `8f035b2` screenshots and fidelity sheets · `de965fc` proposal ui-004

## Tests (lead re-run on the integrated build `313c593`)
| Check | Result |
| --- | --- |
| `npm run typecheck` (root, desktop, mobile) | 0 errors |
| `npm test` | **375 passed, 0 failed** (UI share 82) |
| `npm run build` | `app.js` 468.1 KB, `app.css` 55.8 KB |
| `node apps/ui/scripts/e2e.mjs` (test server now sends `style-src 'self'` with no hash, so "no console errors" also proves no CSP violations) | **93 passed, 0 failed** |
| `node apps/desktop/scripts/build.mjs` then `verify-bundle.mjs --browser` | **14 passed** (agent reported 15 on its run), 0 CSP violations |

Screenshots: `docs/ui/screenshots/` (desktop dark 16, desktop light 14, mobile dark 11, mobile light 11, tablet 1). Side-by-side sheets: `docs/ui/fidelity/` (generated by `python3 -I apps/ui/scripts/fidelity-sheets.py`).

## Fidelity by screen (agent assessment, spot-checked by the lead)
- **Desktop month:** title bar, sidebar, one-row header, filled two-line blocks, the exact December data and the Upcoming list match. Differences: the Together Time block and card show the engine's real next window (Tue 1 Dec 16:30-22:30) instead of the mockup's illustrative Sun 20 Dec; cyan buttons use dark labels; the title bar stays 38 px (asserted by Stream E); cells are taller at 1440 × 900.
- **Mobile Welcome, Month, Agenda, Review Shifts:** close match. Month adds small ‹ › arrows beside the title and lists the selected day's events below the calendar list. Review rows add a status line (New / Changed / Already added) and a summary under the buttons.
- **Import Rota:** close; adds a "Try the sample rota" link.
- **Together Time:** structure and legend match; strip colours come from real data and each segment shows a shift letter.
- **Light mode:** same layout on white panels. Week, Day, Agenda, dialogs, Calendars and Settings are restyled in the same language; text sizes raised throughout.

## Deviations for the owner (see ISS-020)
1. No bottom tab bar on mobile (follows the mockup; DESIGN.md asks for one).
2. Dark text on cyan buttons (the mockup's white-on-cyan is 3.3:1).
3. Rest days stored as OFF calendar entries; importing a rota creates them (proposal ui-004).
4. A 67%-confidence time is flagged but does not block import; Sam's sample rota carries the blocking and "missing from new rota" cases (Settings > Prototype > Viewing as Sam).
5. "Import N Shifts" counts ticked rows, including one already in the calendar; the summary line states exactly what will change.
6. Days from neighbouring months show no events in the month grid.
7. Agenda opens from the "Upcoming" heading or the `A` key; "Today" appears only after moving away from today.

## Accessibility
White text on event fills about 5.1:1 in both themes (blue 5.07, purple 5.11, green 5.10; the mockup's own green was 3.60). Together Time block 5.26; agenda cards 11.0 (dark) and 14.7 (light); cyan buttons 8.43. Contrast tests check the colours actually used, including the light review list. Focus rings, accessible names, keyboard navigation and reduced motion kept.

## Limitations
Not tested on Safari, real devices or screen readers; notifications are fixed samples; short windows scroll the month grid instead of clipping; at 1024 px the Together Time block text truncates.

## Contract proposals
- New ui-004: one agreed shape for OFF/leave markers (Stream D's `compare` would currently flag an existing OFF marker as a possible cancellation).
- platform-002 implemented (tokens are static CSS); Stream E can delete `computeUiStyleHashes`.

# Sprint 2 (2 Dec 2026)

Written by the lead from the agent's hand-back. Branch `feature/ui` from `9ea9369`, head **`0f7a005`**, merged into `integration` as `98f894e`.

| SHA | Subject |
| --- | --- |
| 9d3f987 | Visual regression against the approved baseline (`scripts/visual.mjs`, `docs/ui/VISUAL-REGRESSION.md`) |
| 5c78d5f | Themes: Day, Night and System (follows the OS live), kept per device |
| 3eda01c | Demo on the real sync stack; sign-in, household and invite flows |
| 67b4dd2 | Account screens: icon in view, plain hint text, no arcs across the desktop title bar |
| ee83a09 | Rota import on the real `@synclife/rota-import` pipeline |
| a59d7b8 | Together Time and calendar export through the engine's new functions |
| ab251cb | Deterministic captures; approved screens render bit-identically |
| 54695e1 | Regenerated screenshots; 15 baseline proposals |
| 0f7a005 | Contract proposals ui-005, ui-006, ui-007 |

**Tests (lead re-run on the branch):** typecheck 0 errors; UI unit 344 passed; build `app.js` 619.5 KB; e2e 172/172; visual 43 match + 15 pending proposals + 0 differ.

**What is real now:** the demo runs the real `@synclife/sync` client and backend in-process (one device per partner, offline queue, conflicts, restore); sign-in, create account, pair by invite and household views over the contract `AuthAdapter`/`PairingAdapter`; household-server mode over `createRemoteConnection`; rota photos, screenshots and PDFs go through `@synclife/rota-import` (sample rota through the same pipeline); System theme follows the operating system live.

## Lead integration (sprint 2)

| SHA | Change |
| --- | --- |
| 66f0d71 | Seams wired to the merged packages. `remoteConnection.ts` imports `createRemoteConnection` directly; it now passes `now` as a `Date`, which `@synclife/sync` expects (the run-time lookup would have passed a string). `engineExtras.ts` adapts the engine's `findNextTogetherWindow` (found/unknown/none) and `exportCalendarIcs` (`.text`). Calendar rename now works through `updateCalendar` (owner-only, online-only, syncs to the partner; test added). |
| 3678021 | Rest-day markers written once (ADR-015). |
| 9ab3000 | "Longest windows" stays longest-first (ADR-016); e2e covers the real server sign-in path (address, then the server's sign-in form; nothing fetched before credentials). |
| 6debaab | 15 proposals promoted; stale prototype copy fixed (Settings subtitle and time-zone line, event editor hint, repeating-event note, Household notice); six screens rebaselined for copy and the now-visible "Export calendar (.ics)" control. MANIFEST.json revisions record each change. |

**Integrated results (lead, `6debaab`):** typecheck 0 errors (root, desktop, mobile, web, backend); `npm test` **579/579**; UI build `app.js` 710.7 KB (the rota pipeline is now bundled); e2e **172/172**; `visual.mjs --strict` **58/58 match, 0 pending, 0 differ**; PWA 18/18; desktop `verify-bundle --browser` 14/14; RLS 29/29.

**Open UI items:** browser OCR not wired into web/desktop shells (ADR-014, ISS-028); native OCR not registered in the mobile entry (ISS-029); backing out of a server sign-in does not return to the previous household (ISS-030); the unreachable-server message says "You're offline" (ISS-032); "Best times" ranking is an owner question (ISS-033); `app.js` size (ISS-034).

# Sprint 3 (2 Dec 2026)

Written by the Stream A agent. Branch `feature/ui` from integration `70eda15`. Code is final at `9d6806d`; this report is the only later commit. Approved visuals unchanged: **58/58 approved screens match**. Two new-screen-state proposals.

| SHA | Subject |
| --- | --- |
| 0934bf9 | Accounts: transactional connection switch (ISS-030); name an unreachable server (ISS-032) |
| d916198 | Rota Import ready for a real on-device OCR engine (ISS-028, UI side) |
| c9321c8 | Rota Import: preprocess photos on the shared adapter too; test that the decoder is used |
| ab1a478 | Undo of a rota import: pending offline, conflicts explained, honest toast (ISS-031 UI path) |
| 93ed1ee | ISS-011 evaluation: proposal to self-host Inter 4.0 (not adopted) |
| 9d6806d | Contract proposal ui-008: transport and OCR failure reasons; one namespace per server |

## Tests (agent run at `9d6806d`)
| Command | Result |
| --- | --- |
| `npm run typecheck` | exit 0 (root, desktop, mobile, web, backend) |
| `npm test` (whole repository) | **611 tests: 610 pass, 0 fail, 1 todo** (integration had 579; 32 new) |
| `node --import tsx --disable-warning=ExperimentalWarning --test "apps/ui/tests/unit/*.test.ts"` | 127 tests: 126 pass, 0 fail, 1 todo |
| `npm run build` | `app.js` 725.1 KB (was 710.0 KB at `70eda15`), `app.css` 59.1 KB |
| `node apps/ui/scripts/e2e.mjs` | **202 passed, 0 failed** (was 172); visual: 58 match, 2 match a pending proposal, 0 differ |
| `node apps/ui/scripts/visual.mjs --strict` | **58 match**, 2 pending proposals (listed below), 0 differ; exit 1 only because of those two proposals |

## What changed
- **ISS-030 (transactional switch).** "Connect to" makes a different connection *pending*. Sign-in and create-account act on it; only success commits it. A failed or abandoned sign-in leaves the household, its session and its offline queue untouched. Back goes to "Connect to" (server and address kept), then back to where the user was. A server this device is still signed in to switches without a new sign-in. Each server now has its own session key and IndexedDB database (SHA-256 namespace). Before this, a second server received the first server's token from shared secure storage (see ui-008). Old un-namespaced data is left in place, unused. The e2e workaround comments are gone; the e2e asserts the kept household and the kept queue.
- **ISS-032 (unreachable server).** The fetch given to `@synclife/sync` is observed. Device offline, server unreachable (DNS/TLS/refused/timeout/connect-src), server error and not-a-SYNC-LIFE-server get their own wording, for example "Can’t reach calendar.example.org. Check the address or try again later." This applies to forms, toasts and import errors; the sync badge says "Can’t reach server" in server mode only. e2e: a CSP-blocked address, a 500, a 404 page and device offline.
- **ISS-028 (local OCR, UI side).** `services/rotaReader.ts`:
  - real progress: the first step stays active until the text has been read; "Reading the text on this device. Nothing is uploaded." and the "Stays on this device" badge are shown;
  - Cancel through an AbortSignal; the UI stops waiting even if an engine ignores the signal, and each read has its own adapter;
  - a 2-minute time-out;
  - typed messages: no engine (copy unchanged), cancelled, timed out, too large, unreadable, engine failed to start, engine failed;
  - photos are preprocessed with the platform canvas decoder when an engine exists (per the lead's note: 210/231 vs 11/231 exact);
  - the review photo is one object URL, revoked exactly once.

  The e2e uses a separate **test bundle** (`tests/e2e/ocr-entry.ts`) with a fake engine, served only under `/__e2e-ocr/`. A check proves `dist/app.js` has no hook.
- **ISS-031 (undo of an import, UI path).**
  - Undo while offline waits as pending (one operation ID, nothing half-done). It counts in "N changes waiting to sync" and runs after reconnect, once the queue has replayed.
  - A conflict names the entry, what happened and who did it, and never overwrites.
  - "Your calendar is back as it was" is shown only after every touched event has been compared with its pre-import snapshot; otherwise an error toast says which entries or details didn't come back.
  - The new e2e found a real bug: the check read `getState()` straight after a dispatch, which React leaves stale until the next render.

## Baseline proposals
`docs/ui/baseline-proposals/desktop-{dark,light}-19-rota-reading.png`: new screen state "reading a photo with an on-device engine", existing components only; source and reason in the proposals README. No approved screen is replaced.

## Waiting on other streams
- `test.todo` in `apps/ui/tests/unit/undo.test.ts`: "ISS-031 (waits for Stream C): undoing a delete while offline queues the restore as pending and brings back notes and location" (contract rule 2 refuses `restoreEvent` offline today).
- The lead's planned one-line change to `controller.test.ts` (inverse = applied + delete ops after Stream D's fix): not touched here. The new undo tests compare content, not operation counts.

## Proposals
- `docs/contract-proposals/ui-008-…`: transport failure reasons (`device_offline`, `network`, `timeout`, `server_error`, `bad_response`); one session key and database per server inside `createRemoteConnection`; typed OCR reasons (`engine_unavailable`, `timeout`, `cancelled`, `unreadable_image`, `image_too_large`) and an optional `prepare()`; rule 2 and import undo.
- `docs/ui/TYPOGRAPHY-PROPOSAL.md` (ISS-011, not adopted). Without Inter every screen differs (median 4.47 %). Release WOFF2: 0/58. A subset of the release OTFs (byte-identical to the baseline's fonts) with `@font-face` weight ranges that copy Chrome's system snapping (750→Bold): 34/58, every desktop and tablet screen pixel-identical, independent of system fonts. 24 mobile screens still differ on 17–18 px text (open). Seven faces, 455.9 KB WOFF. Needs an OFL-1.1 decision. Prototype on local branch `proto/iss-011-inter-webfont` (`ec5105e`), not handed back.

## ISS-034 (lazy rota bundle): measured, not done
Of `app.js` (725.1 KB), `@synclife/rota-import` is 97.8 KB and the UI's rota-only modules 45.9 KB (RotaPage 23.6 KB). A second IIFE bundle would save at most about 140 KB (19 %). Not done this sprint, because:
- the PWA build copies only `app.js` and `app.css` (`apps/web/scripts/build.ts`, `UI_FILES`), and the desktop `app://` handler and `verify-bundle` would need the new file too (Stream E);
- the approved upload screen draws the sample rota on first paint, so a late chunk risks the approved Rota Import screens.

Plan: `rota.js` (IIFE) registers on a global; the main bundle keeps the upload screen's drawing and loads `rota.js` with a same-origin `<script>` on first use (allowed under `script-src 'self'` and from `file://`); E adds it to the PWA copy, precache and desktop allowlist.

## Open items
- **Start-up with an unreachable household server** shows the sign-in screen (now with "Couldn’t check your account. Can’t reach *host*…"), because `currentAccount()` fails. The cached calendar and its queue are kept but not shown. A fix would open the cached repository when the stored session exists; this needs `AuthAdapter` to say "signed in, server unreachable" (ui-008 follow-up).
- Photo preprocessing runs on the main thread (0.5–2 s per phone photo, per Stream D); "Preparing the photo on this device." is shown first, but Cancel only takes effect when it finishes.
- Stream B, recorded as asked (no approved screen affected, the demo has no timed leave): (1) with timed leave over part of a one-off shift, `describeReason` words the window from the event's stored end ("Office ends 17:00 (+30 min travel)" for a window starting 13:30); (2) the event editor can't create timed leave (`draftFromEditor` always sets kind `work` on work calendars).
- ISS-011: the mobile @2x difference above; OFL-1.1 policy; the PWA build would need to copy `fonts/`.

# Sprint 4 (2 Dec 2026)

Written by the Stream A agent. Branch `feature/ui`, fast-forwarded to `integration` `26a345d`, then to `36010a1` (contract v0.3). `integration` was merged again at `35745f6` (sync-004). Code is final at `f667a8b`.

| SHA | Subject |
| --- | --- |
| 6dc917c | Accessibility suite in the e2e harness; --browser webkit; two focus fixes (ISS-061) |
| eb4ddb7 | Safari smoke test over raw WebDriver, no dependencies (ISS-061) |
| 35745f6 | Merge integration (sync-004 offline restore, 64936d7) into feature/ui |
| 0e34a32 | Offline restore and retention in the UI (sync-004, ADR-021; ISS-031 todo enabled) |
| a79dcc9 | Rota review: template times come from FieldEvidence.source, not note text (v0.3) |
| 862ad13 | ui-008: map v0.3 transport and OCR reasons directly; inference only as a marked fallback |
| e55c517 | Persistent sign-in UI, start-up without the server, ended sessions (ISS-058, ISS-055) |
| 9b4492f | Editor: leave on work calendars and the explicit "replaces my shifts" confirmation (ISS-049, ISS-060) |
| c84b213 | Baseline proposals for four new screen states; a test build for account states |
| f667a8b | Accessibility: reflow measured against the device width; four 200% text findings recorded |

## Tests (agent run on the final code)
| Command | Result |
| --- | --- |
| `npm run typecheck` | exit 0, no errors |
| `npm test` | 779 tests: 777 pass, 0 fail, 2 skipped (rota-import pdf.js tests, optional tools missing) |
| UI unit tests (`node --import tsx --disable-warning=ExperimentalWarning --test "apps/ui/tests/unit/*.test.ts"`) | 143 tests: 143 pass, 0 fail, 0 todo |
| `npm run build` | `app.js` 744.2 KB, `app.css` 59.5 KB |
| `node apps/ui/scripts/e2e.mjs` | **372 passed, 0 failed**; visual: 60 approved match, 7 proposals match, 0 differ |
| `node apps/ui/scripts/visual.mjs --strict` | **60 match**, 7 pending proposals (listed in `docs/ui/baseline-proposals/README.md`), 0 differ; exit 1 only because of the proposals |
| `node apps/ui/scripts/e2e.mjs --browser webkit` | Not runnable here (WebKit not installed): stops with exit 2 and the install command, as designed |
| `node apps/ui/scripts/safari-smoke.mjs` against Chrome 158 through chromedriver 147 | 9 passed, 0 failed (real Safari: CI only) |

Details: `docs/ui/ACCESSIBILITY.md` (accessibility findings) and `docs/ui/baseline-proposals/README.md` (new states).

# Follow-up after integration (2 Dec 2026)

Written by the Stream A agent. Branch `feature/ui`, fast-forwarded to `integration` `d014acb` (all five streams merged), then the lead's follow-ups 1-7 in order, then items 8-10 from the interim review.

| SHA | Subject |
| --- | --- |
| c6b0f54 | ISS-030 at integration: the per-server namespace is @synclife/sync's now; UI layer removed |
| 9be1ba7 | ui-008: fallbacks deleted; failures explained from the v0.3 reasons only; not_deleted is success |
| 14479db | Undo clock: the import undo's retention check runs on the controller's clock |
| 849c802 | ISS-050: photos are prepared in the shell's OCR worker, off the page's thread; Cancel stops it at once |
| bf32ee3 | rota-004 in the review: all-day leave asks whether it replaces the shifts that day; undo window from undoAvailableUntil() |
| daaec80 | ADR-020 for real: "Stay signed in" only where the device-key store is durable; resume and sign-out tested on @synclife/sync's client |
| ff13de9 | engine-004 wording: reason.eventTime ?? the event's own time |
| 503f5b5 | Dates print the approved strings in every engine: fixed patterns instead of the engine's Intl data |
| 6e266c6 | WebKit/Safari follow-up: colours lagging after a theme switch fixed at the cause; Safari's <select> CSP report is a narrow, self-checking known item |
| d14f560 | ISS-064: text at 200 % on a phone never scrolls sideways; the approved screens are unchanged |
| 54519d2 | ISS-064: the view tabs stay a grid of thirds at the standard text size; they wrap only at very large text |
| f114560 | Removed from the household: Sign in at once with a note, not the old calendar; tests follow persist: session keys |
| (this commit) | Docs: follow-up report, accessibility findings |

## What changed
- **ISS-030:** the UI's per-server namespace wrapper is gone; `@synclife/sync` namespaces itself. The test still proves no session crosses servers (`namespacedKey(SESSION_KEY, serverNamespace(url))`).
- **ui-008:** no fallback inference left. Connection problems come only from the transport's `reason`/`status`; OCR problems only from `OcrFailureReason` (D's renamed `unreadable_image`, `timeout`). A restore answered `not_deleted` with the live event is success ("already restored").
- **Undo clock (D's finding):** `undoImport` passes the controller's `now` to the adapter's `undo`. New test with the device clock 400 days ahead; the whole UI suite also passes with `Date.now` 40 days ahead.
- **ISS-050:** where the shell ships the OCR folder (PWA, desktop), photos are prepared in a second instance of `rota-ocr-worker.js` (D's `createBrowserImagePreparer`); the read's AbortSignal reaches it, so Cancel terminates it at once. Elsewhere, preparation stays on the page in short steps. E2E runs the real bundled worker. Note from the lead: E's verifiers (verify-pwa, verify-bundle --browser) expect one worker; E is updating them.
- **rota-004:** all-day leave rows in the review ask "Does this leave replace your shifts that day?" (No by default; only Yes sends `leaveCoversWork`, in the import's one batch, undone with it). The undo window comes from D's `undoAvailableUntil()`; the done card says until when.
- **ADR-020:** the UI creates the device-key store it passes (IndexedDB, else memory), so "Stay signed in" is offered only with protected storage AND a durable key store AND WebCrypto. Sign-out also clears secure storage. Resume, renewal after expiry, offline start-up and sign-out are tested end to end on `@synclife/sync`'s real client over its in-process server.
- **engine-004 wording:** `reason.eventTime ?? <the event's own time>`; a test on the real engine reads "Jamie's Office ends 13:00 for Annual leave".
- **WebKit dates (8a):** formatters use fixed patterns, not the engine's Intl data ("Sun, 3 Jan" in WebKit's older ICU). Chromium output unchanged (tested against its own strings for every month).
- **Removed from the household (Stream C FYI, feature/sync 313848c):** when the sync state reports `membership_revoked`, the UI re-reads the account at once; with C's new client (credentials wiped) it ends on Sign in with "you're no longer in this household: you left it on another device, or your partner removed you", no error toast, no old calendar. Tested on the real client; checked against C's 313848c in a /tmp overlay (feature/sync was not merged into feature/ui, so C's unpushed commits are not published with this branch). The selectors the lead's integrated test uses are unchanged.
- **WebKit colour lag (8b):** cause found in the app, not WebKit: the reduced-motion rule's `transition-duration: 0.01ms` on every element made every colour transition on a theme switch. Now 0 s. New immediate checks of the wordmark's computed and painted colour in the e2e (both engines) and Safari smoke; the e2e check failed in Chromium before the fix.
- **Safari CSP (8c):** WebKit bug 327212 is a narrow, self-checking known item in `safari-smoke.mjs` only.
- **ISS-064:** all eight phone screens fit at 200 % text with no page or inner sideways scrolling; `a11y-known.json` has no reflow entries; the check now also catches a main area scrolling sideways inside itself (found Month, Import Rota and Settings).

## Tests (agent run on the final code, `f114560` plus this docs commit)
| Command | Result |
| --- | --- |
| `npm run typecheck` | exit 0 |
| `npm test` | 912 tests: 910 pass, 0 fail, 2 skipped (rota-import pdf.js tests; optional tools missing) |
| UI unit tests (`node --import tsx --test "tests/unit/*.test.ts"` in `apps/ui`) | 155 pass, 0 fail, 0 todo; also 155/155 with feature/sync 313848c's `packages/sync` overlaid in /tmp; also 143/143 with `Date.now` 40 days ahead (before the later additions) |
| `npm run build` | `app.js` 813 KB (832,580 bytes), `app.css` 59.5 KB |
| `node apps/ui/scripts/e2e.mjs` | **385 passed, 0 failed**; 69 screens audited, 0 contrast findings; reflow: all 8 phone screens pass with no known entries |
| `node apps/ui/scripts/visual.mjs --strict` | **60 match**, 9 pending proposals, 0 differ; exit 1 only because of the proposals |
| `node apps/ui/scripts/e2e.mjs --browser webkit` | Not runnable here (WebKit not installed): exit 2 with the install command, as designed. CI is the check |
| `node apps/ui/scripts/safari-smoke.mjs` against Chrome 158 through chromedriver | 11 passed, 0 failed (real Safari: CI only) |

Pixel identity of the approved screens (screens captured with `--screenshots` in /tmp copies, compared pixel by pixel): before items 8 and 9 (`ff13de9`) only `desktop-dark-16-conflict` differed from the baseline (152 px within tolerance, as before). With the ISS-064 and date changes alone, no approved screen has a pixel over the threshold compared with `ff13de9`. The reduced-motion fix (8b) adds 2 anti-aliased edge pixels on five desktop screens (the logo's top edge on rota upload and review, a colour swatch's edge on light Calendars), within tolerance; with the old 0.01 ms rule put back, they disappear and the new wordmark check fails, as it should.

## Baseline proposals
Nine, all new states (`docs/ui/baseline-proposals/README.md`): the seven from sprint 4 plus `desktop-{dark,light}-24-rota-review-leave` (rota-004). No approved screen changed.

## Open items
- **Push:** item 10 asks for `feature/ui` to be pushed; see the hand-back for whether that happened.
- **WebKit and Safari** are checked only in CI. The fixes for 8a and 8b were reproduced and verified in Chromium (8b with `reducedMotion: 'reduce'`), not in WebKit.
- **verify-pwa / verify-bundle --browser** expect one OCR worker; ISS-050 starts a second instance of the same script for preparation. Stream E is updating the expectation (lead's note). apps/web and apps/desktop untouched.
- **sync-005:** the badge's reason still uses `navigator.onLine` because `SyncState` carries no transport reason.
- **At 200 % text:** calendar names in the mobile menu end in an ellipsis (unchanged design, no scrolling).

# Beta 1: Inter shipped with the app (3 Dec 2026)

Written by the Stream A agent on `feature/ui` after merging integration `840e509`.
- **Fonts (ISS-054):** eight Inter 4.0 faces (Regular, Medium, SemiBold, Bold, ExtraBold; Display Medium, Bold, ExtraBold), subsetted with fontTools from Ubuntu `fonts-inter` 4.0, in `apps/ui/fonts/` with `OFL.txt` and a README (source, command, SHA-256 of each shipped and source file). Build output: `dist/fonts/*.otf` and `dist/fonts/OFL.txt`, about 2.7 MB.
- **Rendering:** the `@font-face` weight ranges repeat how the baseline renderer matched the installed faces (650 and 750 are Bold, 450 is Medium). `text-rendering: geometricPrecision` on high-density screens keeps the approved phone screens pixel-identical with the app's own files.
- **Proof:** `visual.mjs --strict` 69 match, 0 differ; `e2e.mjs --no-system-inter` (system Inter rejected through fontconfig) 415 passed, 69 match; new `[fonts]` checks.
- **Third-party notices:** the build writes `dist/THIRD-PARTY-NOTICES.txt` from the licence files of the bundled npm packages (react, react-dom, react-icons, scheduler, zod), deterministic. Lucide's ISC licence appears there only as react-icons' reference and link.
- **Shells:** not edited. The desktop protocol handler must serve `.otf`; the shells on this branch predate Stream E's `fonts/` support.

