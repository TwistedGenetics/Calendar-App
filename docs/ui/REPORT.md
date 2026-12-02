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
