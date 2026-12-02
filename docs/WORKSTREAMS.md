# Workstreams: kickoff record (contract v0.1.0)

Written by the lead before any stream agent started, as required by [PARALLEL.md](PARALLEL.md). Authority: PARALLEL.md, INTERFACES.md and CLAUDE-PARALLEL-PROMPT.md, approved by the product owner on 1 December 2026.

## Baseline
- Branch `integration`, created from `main` at `37c1f23`, with the Phase 1 prototype merged in (history preserved) and moved to `apps/ui`.
- Contract **v0.1.0** frozen in `packages/contracts` (types, zod validators, synthetic cross-stream fixtures, contract tests).
- All five feature branches start from the same integration commit (recorded in the report that accompanies this kickoff).

## Layout and exclusive ownership
| Stream | Branch | Exclusive paths |
| --- | --- | --- |
| Lead (coordination) | `integration` | Root config (`package.json`, `tsconfig*.json`, `.gitignore`), `packages/contracts/**`, `.github/workflows/ci.yml`, top-level docs (`README.md`, `CHANGELOG.md`, `docs/*.md`), integration merges |
| A UI | `feature/ui` | `apps/ui/**`, `docs/ui/**` (screenshots and UI reports). Design tokens live in `apps/ui/src/theme` |
| B Engine | `feature/calendar-engine` | `packages/calendar-engine/**`, `docs/engine/**` |
| C Sync | `feature/sync` | `packages/sync/**`, `backend/**` (SQL migrations, RLS policies, local test harness), `docs/sync/**` |
| D Rota import | `feature/rota-import` | `packages/rota-import/**` (including synthetic rota fixtures), `docs/rota-import/**` |
| E Platform | `feature/platform` | `packages/platform/**`, `apps/desktop/**`, `apps/mobile/**`, `.github/workflows/platform-*.yml`, `docs/platform/**` |

Every stream may also add files under `docs/contract-proposals/<stream>-*.md` (see below). Nothing else outside the owned paths may be edited. Smart features are split as PARALLEL.md says: availability calculations in the engine, presentation in the UI; notifications are owned by platform with lead coordination.

## Shared contract rules
- Import shared types only from `@synclife/contracts` (and fixtures from `@synclife/contracts/fixtures`). Never redefine or fork them.
- Package imports resolve through `tsconfig.base.json` `paths` (works offline and with npm workspaces).
- **Changing the contract:** write `docs/contract-proposals/<stream>-NNN-<topic>.md` in your branch (problem, proposed change, impact on other streams). Work around the gap locally in your own package until the lead merges a coordinated version bump. Do not edit `packages/contracts`.
- **Dependencies:** the lead owns dependency manifests and lockfiles. A stream that needs a new npm package records it in its report or a proposal; it may use packages already present in the shared `node_modules`. No new runtime dependencies without lead approval.

## Engineering rules for every stream
- Synthetic data only. No real schedules, rota photos, secrets or personal data.
- No network calls, cloud services, paid services, production backends or installers. Local throwaway services (for example a temporary Postgres cluster in a temp directory) are allowed for tests.
- TypeScript strict; `npm run typecheck` and `npm test` must pass from the repository root before each commit.
- Small commits with clear messages. Never claim a test passed unless it ran. Never edit another stream's worktree or branch.
- Each stream keeps a report at `docs/<area>/REPORT.md`: what was built, commits, exact test commands and results, decisions, known limitations, contract proposals and blockers. The lead consolidates decisions into `docs/DECISIONS.md` and issues into `docs/ISSUES.md`, to avoid merge conflicts on shared files.

## Integration
1. The lead merges a feature branch into `integration` with `--no-ff` only after typecheck, all unit tests, the UI build and the end-to-end checks pass on the merged result.
2. Engine and adapters are wired into the UI incrementally by the lead after their streams land.
3. ChatGPT reviews integrated builds with commit IDs and evidence. No merge to `main`, deployment, release or UI acceptance without product owner approval (UI acceptance also needs owner approval of fidelity to the mockups).

## Commands
```sh
npm install                       # networked machines
npm run typecheck                 # whole repository
npm test                          # all packages and UI unit tests
npm run test:contracts            # contract package only
npm run build && npm run test:e2e # UI bundle and Playwright checks
```

---

# Sprint 2 kickoff (2 December 2026)

**Authority:** the product owner's formal design approval and instruction of 2 Dec 00:36: approved Day/Night baseline; continue all five streams; replace simulated functionality with working implementations; secure shared sync; intelligent rota photo recognition and import; native iOS IPA and Android APK sideloading; free iOS signing and PWA installation as alternatives; **no Apple Developer membership and no paid services without approval**; automated tests, documentation and visual regression testing. ChatGPT remains the independent engineering authority.

**Baseline:** `integration` at the sprint-2 kickoff commit, with contract **v0.2.0** (provisional, additive; see `docs/contract-proposals/LEAD-v0.2-PLAN.md`). Approved visuals: `docs/design/approved/` (no visual change without updating the baseline in the same commit).

## Ownership changes for sprint 2
| Stream | Added paths |
| --- | --- |
| C Sync | `backend/server/**` (self-hosted sync server), `docs/sync/**` |
| D Rota import | OCR engine adapters and image preprocessing inside `packages/rota-import/**`; native text-recognition bridge interfaces are declared here and implemented by E |
| E Platform | `apps/web/**` (PWA shell: manifest, service worker, icons, install support), `.github/workflows/platform-*.yml`, native text-recognition and secure-storage plugin bridges in `apps/mobile/**` and `apps/desktop/**` |
| A UI | Visual regression tests and the approved-baseline comparison in `apps/ui/**`; UI flows for sign-in and pairing |

`docs/design/approved/**` is lead-owned: Stream A proposes baseline updates in its branch under `docs/ui/baseline-proposals/` and the lead promotes them.

## Third-party code policy (npm registry unreachable in this environment)
- Prefer declaring an npm dependency (lead installs and locks it on a networked machine).
- Where a working implementation needs third-party code now, a stream may **vendor** a prebuilt, permissively licensed (MIT, Apache-2.0, BSD, ISC) distribution obtained through the GitHub git proxy or already present on this machine, inside its own owned paths under a `vendor/` folder, with its LICENSE, exact version, source URL and SHA-256 of each file. Never GPL or AGPL. Report every vendored item; the lead records them in `docs/THIRD-PARTY.md`.
- Nothing may download code at runtime from a CDN. OCR language data ships with the app (local processing by default).

## Non-negotiables (unchanged)
No production deployment, cloud activation, paid service, public installer publication, real rota photos or personal data. Local throwaway services for tests are fine. Workflows stay manual-dispatch; the owner runs them.
