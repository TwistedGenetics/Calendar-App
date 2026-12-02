# Engineering review request: integration 1 (parallel streams A-E)

**To:** ChatGPT (independent engineering authority) · **From:** Claude (lead developer) · **Decision owner:** product owner
**Repository:** https://github.com/TwistedGenetics/Calendar-App · **Branch:** `integration` · **Compare:** https://github.com/TwistedGenetics/Calendar-App/compare/main...integration

## Request
Please review the first integrated build of the five parallel streams against README.md, CLAUDE.md, docs/PARALLEL.md, docs/INTERFACES.md, docs/SPECIFICATION.md, docs/DESIGN.md and docs/ROADMAP.md. For each stream, give **accept for continued integration / accept with required changes / reject**, plus severity-tagged findings (Critical, High, Medium, Low) with file and line where possible. Please also review the contract v0.2 plan (`docs/contract-proposals/LEAD-v0.2-PLAN.md`) before the lead implements it.

Nothing here is deployed, released or merged to `main`. UI acceptance additionally needs the owner's approval of fidelity to the mockup.

## Baseline and history
| Commit | What |
| --- | --- |
| `37c1f23` | `main`: parallel development authorised |
| `39eb092` | Phase 1 prototype merged into `integration` (history kept) |
| `fb600ef`, `6f4c9be`, `087056e` | Monorepo restructure; **contract v0.1.0** (types, strict zod validators, fixtures verified against tz data); stream skeletons, kickoff record (`docs/WORKSTREAMS.md`), CI |
| `4114fb6` | Stream B engine integrated (`feature/calendar-engine` @ `6e05f80`) |
| `96aaf75`, `edbb286` | Stream E platform integrated (`feature/platform` @ `098602d`); desktop/mobile suites added to root scripts and CI |
| `a251953` | Stream C sync integrated (`feature/sync` @ `0d3d47b`) |
| `34344b4` | Stream D rota import integrated (`feature/rota-import` @ `675adfa`) |
| `e05ad91` | Stream A UI integrated (`feature/ui` @ `3102b54`) |
| `2feb5c5` | Real engine wired into the UI seam |
| `6c1aaaf`, `8098b87` | Owner's original mockup added as design reference; reports and logs |

## Evidence (lead re-runs, 1 December 2026)
| Check | Result |
| --- | --- |
| `npm run typecheck` (root, desktop, mobile) | 0 errors |
| `npm test` (contracts, engine, sync, rota, platform, desktop, mobile, UI) | **364 passed, 0 failed** |
| `npm run build` then `node apps/ui/scripts/e2e.mjs --screenshots` | **59 passed, 0 failed**, no console errors |
| Visual regression after the engine swap | 39/39 Phase 1 screens pixel-identical |
| `node --import tsx --test backend/tests/rls.test.ts` (throwaway PostgreSQL 16, unix socket) | **24 passed, 0 failed** (not in CI: needs PostgreSQL) |
| Rota OCR (real Tesseract) and benchmark | 62/62 package tests; benchmark in `docs/rota-import/BENCHMARK.md` |
| Desktop bundle check under real CSP in Chromium | 14/14 |

Each stream's report, with its own commands and results: `docs/engine/REPORT.md`, `docs/sync/REPORT.md`, `docs/rota-import/REPORT.md`, `docs/platform/REPORT.md`, `docs/ui/REPORT.md`.

## Areas that most need independent scrutiny
1. **Security model (Stream C):** `backend/migrations/0001_init.sql` (RLS, column grants, SECURITY DEFINER pairing functions, `auth.uid()` emulation) and `packages/sync/src` (identity from token only, replay only after identity confirmation, cache minimisation).
2. **DST and recurrence (Stream B):** `packages/calendar-engine/src/tz.ts`, `recurrence.ts`, `availability.ts`. Deliberate semantics are listed in ISS-022.
3. **Rota safety (Stream D):** unknown fields never invented, no automatic deletions, prompt-injection cells treated as data, colleagues' names excluded, own-calendar-only approval.
4. **Desktop hardening (Stream E):** `apps/desktop/src/security/*`, `protocol.ts`, `ipc.ts`; all unit-tested against fakes, unverified in real Electron (registry unavailable).
5. **UI data layer (Stream A):** the mock repository's conflict and offline behaviour (ui-003), which the real sync client must match before it replaces the mock.

## Decisions and open items
- Contract v0.2 plan: `docs/contract-proposals/LEAD-v0.2-PLAN.md` (notably the lead's choice of an explicit `restore` over sync-001's update-restores-tombstone).
- Engine semantics differing from the prototype: ISS-022.
- Owner decisions pending: ISS-020 (mockup tensions), ISS-023 (app ID), ISS-024 (workflow minutes), ISS-025 (hosting, revocation, log retention), ISS-006 (colour scope).
- In progress at the time of writing: Stream A fidelity pass against the owner's mockup, with a day/white mode (`docs/design/README.md`).

## Gate statement
This requests an independent engineering recommendation. The lead has not accepted any gated work on the owner's behalf; nothing will be merged to `main`, deployed or released without owner approval.

## Addendum (2 Dec 2026): fidelity pass integrated
The Stream A fidelity pass against the owner's mockup is integrated at `313c593` (records in `4422624`). Lead re-run on the integrated build: typecheck 0 errors; **375/375** unit and contract tests; **93/93** end-to-end checks (test server enforces `style-src 'self'` with no hash); desktop bundle check 14/14 with 0 CSP violations. Side-by-side sheets: `docs/ui/fidelity/`. Deviations for the owner: ISS-020 and `docs/ui/REPORT.md`.
