# Phase 1 report: visual application prototype

| | |
| --- | --- |
| Branch | `phase-1/visual-prototype` (from `main` at `f01e7d9`) |
| Implementation commits | `5f4f31d`, `f339d7c`, `9f2bef6`, `37b39a5`, `e160ac2`, `c741d9b`, `0736abf` (this report is added in the commit after) |
| Date | 1 December 2026 |
| Gate status | **Awaiting independent review (ChatGPT) and product owner approval.** Not self-approved. Phase 2 has not been started. |

## What was built
A static, responsive React 19 + TypeScript prototype of SYNC LIFE using synthetic data only. No database, authentication, sync, OCR, cloud service or paid service is used, and `src/` contains no network calls (`fetch`, XHR, WebSocket, EventSource, beacons or dynamic imports).

| Requirement (owner brief / ROADMAP / DESIGN) | Where | Evidence |
| --- | --- | --- |
| Month, Week, Day and Agenda views | `src/components/MonthView.tsx`, `TimeGrid.tsx`, `AgendaView.tsx`, `MobileShell.tsx` | Screenshots 01-04; e2e checks for each view |
| Three colour-coded calendars: Jamie Work, Sam Work, Family | `src/data/demo.ts`, `Sidebar.tsx` | e2e "three calendars with ownership indicators" |
| Individual calendar ownership controls | `src/domain/permissions.ts`, `pages/CalendarsPage.tsx`, `EventDialog.tsx` | Screenshots 05 and 09; unit permission matrix; e2e read-only and rename checks |
| Upcoming events dashboard | `RightRail.tsx` (`UpcomingCard`) | Desktop screenshots 01-04 |
| Together Time availability dashboard | `pages/TogetherPage.tsx`, `src/domain/together.ts` | Screenshot 06; 8 unit tests including "unknown, never free" |
| Rota photograph upload interface | `pages/RotaPage.tsx` (upload stage) | Screenshot 07; e2e file-type rejection and camera capture |
| Rota recognition review interface | `pages/RotaPage.tsx`, `src/domain/rota.ts`, `SampleRotaImage.tsx` | Screenshot 08; 5 unit tests; e2e resolve, import and undo |
| Light and dark themes (system plus explicit override) | `src/theme/tokens.ts`, `useTheme.ts` | All screenshots in both themes; contrast unit tests; e2e override |
| Responsive desktop and mobile | `App.tsx`, `MobileShell.tsx`, stylesheets | 1440 × 900, 390 × 844 and 1024 × 768 screenshots; e2e overflow checks |
| Calendar colour customisation | `pages/CalendarsPage.tsx` | Screenshot 09; e2e colour change; swatch contrast tests |
| Settings interface | `pages/SettingsPage.tsx` | Screenshot 10 |
| Filters and event details (ROADMAP) | Calendar toggles, search, `EventDialog.tsx` | e2e filter, search and event checks |
| Accessibility (ROADMAP) | Tokens, ARIA labels, keyboard | Contrast tests; Month keyboard e2e; see ISS-009 and ISS-013 for gaps |

### Desktop (DESIGN.md)
macOS window chrome preview (`?frame=mac`); left navigation (Calendar, Together Time, Scan Rota, Calendars, Settings); calendar toggles with names, ownership and access level; Monday-first month grid; Previous/Next/Today, Month/Week/Day/Agenda, New Event and Scan Rota; right rail with Upcoming Events and Together Time; event pills with time, owner flag and title.

### Mobile (DESIGN.md)
View toggle with Month and Agenda first, date selection with dots per calendar, selected-day agenda with "free together" chips, bottom navigation with a central Scan button, camera capture, editable import review cards, and the Together Time availability view.

### Behaviour worth reviewing
- **Permissions:** viewing as Jamie, Sam's shifts open read-only with Edit and Delete disabled and an explanation; Sam's calendar cannot be chosen in New Event; only the owner can rename a work calendar. Switch to Sam in the sidebar to see the reverse. These checks shape the UI only (ADR-004).
- **Together Time:** subtracts both work calendars, family plans, a 30-minute travel buffer for on-site work and 6 hours' rest after night shifts from waking hours (08:00-22:30), then shows each window with the reason it starts and ends. Sam's published rota ends on Sun 13 Dec, so Mon 14 Dec shows as unknown, not free.
- **Rota review (sample, viewing as Sam):** 14 days found; 2 already in the calendar, 1 changed, 1 shift missing from the new rota (needs keep or remove), 4 new shifts plus 1 leave day, an unreadable code and an illegible handwritten end time. Import stays disabled until the 3 questions are answered. Import is one batch with one-step undo, and it can only target the user's own work calendar. Other staff rows are redacted in the evidence image.

## How to run
```sh
git checkout phase-1/visual-prototype
npm install
npx playwright install chromium   # once, for the end-to-end checks
npm run dev                        # http://localhost:5173
npm run verify                     # typecheck + unit tests + build + e2e
npm run screenshots                # regenerates docs/phase-1/screenshots
```
Useful URLs: `/#/calendar/week`, `/#/together`, `/#/rota`, `/#/calendars`, `/#/settings`; add `?frame=mac` for the title bar preview. Keyboard: T today, J/K next/previous, M/W/D/A views, N new event, / search, arrow keys in Month.

## Test results (executed 1 December 2026)
Full captured output is in [`test-evidence/`](test-evidence/).

| Check | Command | Result |
| --- | --- | --- |
| Type check (strict, TypeScript 6.0.3) | `npm run typecheck` | Pass, 0 errors |
| Unit tests | `npm test` | **36 passed, 0 failed** |
| Production build | `npm run build:single` | Pass: `app.js` 316.8 KB, `app.css` 38.8 KB, single file 356 KB |
| End-to-end (Playwright 1.63, Chromium) | `npm run screenshots` | **52 passed, 0 failed**, no console or page errors, 39 screenshots |
| Standalone build from `file://` | manual Playwright script | Renders, 0 errors |

Unit tests cover: Monday-first grids, 24-hour and overnight formatting, DST-safe date arithmetic, strict time parsing; WCAG AA contrast for every text/background token pair, accent, focus ring, status badges, and every default and offered calendar colour in both themes; the permission matrix; Together Time buffers, night rest, family subtraction, minimum window and unknown coverage; rota diffing, never inventing unknown fields, explicit removal, exclusions and own-calendar destination; time-grid layout; reducer navigation, atomic import with exact undo, and delete with undo.

**Not tested:** Safari/WebKit and real iOS/Android devices, Electron, screen readers, automated axe audit (ISS-009, ISS-014).

## Screenshots
All in [`screenshots/`](screenshots/), clock frozen at Tue 1 Dec 2026 10:30 Europe/London.

| Screen | Desktop dark | Desktop light | Mobile dark | Mobile light |
| --- | --- | --- | --- | --- |
| Month | `desktop-dark-01-month` | `desktop-light-01-month` | `mobile-dark-01-month` | `mobile-light-01-month` |
| Week | `desktop-dark-02-week` | `desktop-light-02-week` | | |
| Day | `desktop-dark-03-day` | `desktop-light-03-day` | `mobile-dark-03-day` | `mobile-light-03-day` |
| Agenda | `desktop-dark-04-agenda` | `desktop-light-04-agenda` | `mobile-dark-02-agenda` | `mobile-light-02-agenda` |
| Event details (read-only) | `desktop-dark-05-event-readonly` | `desktop-light-05-event-readonly` | `mobile-dark-04-event` | `mobile-light-04-event` |
| Together Time | `desktop-dark-06-together` | `desktop-light-06-together` | `mobile-dark-05-together` | `mobile-light-05-together` |
| Rota upload | `desktop-dark-07-rota-upload` | `desktop-light-07-rota-upload` | `mobile-dark-06-rota-upload` | `mobile-light-06-rota-upload` |
| Rota review | `desktop-dark-08-rota-review` | `desktop-light-08-rota-review` | `mobile-dark-07-rota-review` | `mobile-light-07-rota-review` |
| Calendars | `desktop-dark-09-calendars` | `desktop-light-09-calendars` | `mobile-dark-08-calendars` | `mobile-light-08-calendars` |
| Settings | `desktop-dark-10-settings` | `desktop-light-10-settings` | `mobile-dark-09-settings` | `mobile-light-09-settings` |
| Tablet month | | `tablet-light-01-month` | | |

## Known limitations
See the [issue register](../ISSUES.md). The most important:
1. **ISS-001:** the approved mockup images were not available, so the prototype follows DESIGN.md's written contract and pixel fidelity is not claimed.
2. **ADR-001 (proposed):** esbuild is used instead of Vite because the build environment could not install packages; needs approval.
3. **ISS-002:** no lock file yet.
4. **ISS-003:** local wall-clock times only; time zones and DST are Phase 2.
5. **ISS-005:** mobile shows four views where DESIGN.md describes a month/agenda toggle.
6. Recognition is simulated and data resets on reload (ISS-007, ISS-008).
