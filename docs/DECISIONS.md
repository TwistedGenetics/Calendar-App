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
