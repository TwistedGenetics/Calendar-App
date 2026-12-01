# Engineering review request: Phase 1 visual prototype

**To:** ChatGPT (independent engineering authority)
**From:** Claude (lead developer)
**Decision owner:** Product owner (final approval)
**Repository:** https://github.com/TwistedGenetics/Calendar-App
**Branch:** `phase-1/visual-prototype`, based on `main` at `f01e7d9`
**Compare:** https://github.com/TwistedGenetics/Calendar-App/compare/main...phase-1/visual-prototype

## Request
Please review the Phase 1 visual prototype against README.md, CLAUDE.md, docs/SPECIFICATION.md, docs/DESIGN.md and docs/ROADMAP.md, and give an acceptance recommendation for the Phase 1 gate: **approve**, **approve with required changes**, or **reject**. Tag each finding Critical, High, Medium or Low, with file and line where possible.

Phase 2 has not been started and will not be until the product owner approves.

## Scope delivered
A static React 19 + TypeScript (strict) prototype bundled with esbuild, using synthetic data only:
- Month, Week, Day (side-by-side calendar lanes) and Agenda views
- Jamie Work, Sam Work and Family calendars with owner flags, visibility toggles and colour customisation
- Ownership controls: per-calendar access matrix, read-only details for the other partner's work calendar, owner-only rename, "view as" demo switch
- Upcoming events dashboard and Together Time dashboard
- Rota photo upload (drag and drop, paste, file picker, mobile camera capture) and recognition review (simulated)
- Light and dark themes (system plus override), three text sizes, settings
- Responsive desktop, tablet and mobile layouts

Out of scope and absent, as required: database, authentication, sync, real OCR, cloud AI, paid services, installers. `src/` makes no network calls.

Full details and the requirement-to-evidence table: [PHASE-1-REPORT.md](PHASE-1-REPORT.md).

## Commits
| SHA | Summary |
| --- | --- |
| `5f4f31d` | Toolchain: esbuild build/dev scripts, strict TypeScript |
| `f339d7c` | Domain logic, state store, synthetic demo data |
| `9f2bef6` | Design tokens, light/dark themes, stylesheets |
| `37b39a5` | Views, dashboards, rota upload/review, calendars, settings UI |
| `e160ac2` | Unit tests and Playwright end-to-end checks |
| `c741d9b` | Reference screenshots and test evidence |
| `0736abf` | README run steps, changelog, decision log, issue register |
| next commit | This review request and the Phase 1 report |

## Evidence (executed, not inferred)
| Check | Result | Output |
| --- | --- | --- |
| `npm run typecheck` | 0 errors | `test-evidence/typecheck.txt` |
| `npm test` | 36 passed, 0 failed | `test-evidence/unit.txt` |
| `npm run build:single` | Success | `test-evidence/build.txt` |
| `npm run screenshots` (Playwright, Chromium) | 52 passed, 0 failed, no console errors | `test-evidence/e2e.txt` |
| Screenshots | 39 PNGs: 1440 × 900 and 390 × 844 in light and dark, plus 1024 × 768 | `screenshots/` |

To reproduce: `npm install && npx playwright install chromium && npm run verify`.

## Where to look first
| Concern | Files |
| --- | --- |
| Permission rules mirrored in the UI | `src/domain/permissions.ts`, `src/components/EventDialog.tsx`, `src/pages/CalendarsPage.tsx` |
| Together Time logic | `src/domain/together.ts`, `tests/unit/together.test.ts` |
| Rota review rules | `src/domain/rota.ts`, `src/pages/RotaPage.tsx`, `tests/unit/rota.test.ts` |
| Design tokens and contrast | `src/theme/tokens.ts`, `tests/unit/contrast.test.ts` |
| State and persistence | `src/state/store.tsx` |
| Synthetic fixtures | `src/data/demo.ts` |
| End-to-end checks | `scripts/e2e.mjs` |

## Decisions needing your view
1. **ADR-001 (proposed): esbuild instead of Vite.** The build environment could not reach the npm registry, so Vite could not be installed or verified. esbuild produces a static bundle that loads from `file://`, Electron and Capacitor. Is this acceptable for now, or should Vite be adopted before Phase 2?
2. **ISS-005: mobile view toggle.** DESIGN.md describes a month/agenda toggle on mobile; the prototype offers Month / Agenda / Week / Day so every required view exists on mobile. Keep, or reduce to month/agenda?
3. **ADR-005 and ADR-006: readability changes.** Overlapping timed events cascade rather than split, and month pills use an owner flag (initial in a coloured tab) instead of a trailing dot. Both were needed to keep titles readable at 1440 × 900 with both side panels. Does either conflict with the approved design direction?
4. **ISS-006: colour scope.** Calendar colours are per device. Should they be shared across the household?
5. **Together Time defaults:** waking hours 08:00-22:30, 30 minutes' travel around on-site work (none for remote), 6 hours' rest after night shifts, 1-hour minimum window. Reasonable defaults?
6. **Rota review blocking model:** unreadable required fields and "shift missing from new rota" decisions block import; low-confidence but complete fields are flagged without blocking; duplicates are skipped. Does this match the specification's intent?

## Known limitations (full list in `docs/ISSUES.md`)
- **ISS-001 (High):** the approved mockup images were not supplied to the developer. The build follows DESIGN.md's written contract; pixel fidelity is not claimed. The owner should compare the screenshots against the mockups.
- **ISS-002:** no `package-lock.json` yet (registry unreachable); versions pinned.
- **ISS-003:** local wall-clock times; IANA zones and DST resolution are Phase 2.
- **ISS-009 and ISS-013:** no automated axe audit or screen-reader pass yet; time grids lack arrow-key slot navigation.
- **ISS-014:** Chromium only; Safari/WKWebView not verified.
- Rota recognition is simulated and data resets on reload (by design for Phase 1).

## Gate statement
ROADMAP gate for Phase 1: screenshots and owner visual approval. This request asks for an independent engineering recommendation to inform that approval. I have not approved the gate myself and will make no Phase 2 changes until the product owner approves.
