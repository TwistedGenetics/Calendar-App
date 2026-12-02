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

# Sprint 3 kickoff (2 December 2026, 03:03)

**Authority:** owner instruction "ENGINEERING CONTINUATION AUTHORISED" (2 Dec 03:03) and ChatGPT review 01 (`docs/reviews/CHATGPT-SPRINT-2-REVIEW-01.md`, `fb58de2`). Priorities, in order: **CI repair, security hardening, data integrity, local OCR activation, preparation of installable builds.** Keep the approved Day/Night designs. Keep zero-cost iOS distribution and Android APK sideloading. No merge to `main`, production infrastructure, purchases or published installers without approval. Independent streams do not wait for each other.

**Baseline:** every stream branch fast-forwarded to `integration` `fb58de2`. Contract v0.2.0 stays in force until the v0.3 plan is reviewed (ISS-035).

| Stream | Sprint 3 scope (issue IDs from `docs/ISSUES.md`) |
| --- | --- |
| Lead | CI repair (ISS-042, ISS-037, ISS-047): renderer and font pinned to the baseline's, independent required jobs, evidence artifacts. Reproducible lockfile (ISS-002). Contract v0.3 plan (ISS-035). Integration, reviews, issue register. |
| A UI | Browser OCR registration through a shell-provided engine (ISS-028, UI side); back out of a server sign-in keeps the current household (ISS-030); "can't reach the server" message (ISS-032); offline undo path of SL-DATA-001 (ISS-031); lazy rota chunk if possible without changing the `file://` bundle (ISS-034). No visual change without a recorded baseline revision. |
| B Engine | Timed-absence semantics with confirmed coverage only; overlaps, buffers and unknown coverage tested (ISS-043). Engine items for v0.3. |
| C Sync | SL-SEC-001..004 (ISS-038..041); SL-DATA-001 server and cache paths (ISS-031); zero-cost household server hosting comparison without assuming an always-on Mac (ISS-044). |
| D Rota import | SL-DATA-001 approve/undo path with C (ISS-031); mandatory-tools test mode so CI cannot silently skip (ISS-037); no build-machine paths in source (ISS-036); a lazily loaded browser engine factory for the shells (ISS-028); synthetic benchmark kept current. |
| E Platform | ADR-014 under its conditions (ISS-028): `'wasm-unsafe-eval'` opt-in for the PWA and desktop CSPs, OCR assets served from the app origin and loaded on first use, real OCR tested under the PWA and desktop shells. Native OCR registration prepared behind dependency approval (ISS-029). Installable builds prepared: zero-cost PWA hosting options, SideStore and free iOS signing, direct APK (ISS-045). Nothing published or run. |

Cross-stream items: ISS-031 needs one shared test (C and D) and the UI path (A). Ownership is unchanged from sprint 2. `.github/workflows/ci.yml` is lead-owned; `platform-*.yml` stays with E.

# Sprint 4 kickoff (2 December 2026, 10:39)

**Authority.** The owner's message of 2 Dec 10:39, relaying ChatGPT's sprint 3 review of `0baf5ad`; rulings are in `docs/DECISIONS.md` under "Review 02". Every stream branch starts from `integration` at the kickoff commit.

**Priorities:**
1. v0.3 contract migration
2. offline restore test
3. secure persistent mobile and PWA sign-in
4. mobile CSP
5. native OCR ready for physical devices
6. image preprocessing off the UI thread
7. first build candidates (DMG, IPA, APK, PWA)
8. real-world rota acceptance tests prepared
9. accessibility and Safari testing
10. approved Day/Night designs maintained

**Still forbidden without owner approval:** paid services, an Apple Developer membership, production infrastructure, publishing installers.

| Stream | Sprint 4 scope |
| --- | --- |
| Lead | v0.3 contracts (all files except `engine.ts`) with compatibility tests. CI: WebKit and real-Safari jobs (ISS-061); review of the candidate-build workflows. Integration, installation instructions, review request. |
| A UI | ui-008 consolidation (C's transport reasons, D's OCR reasons, no inference); persistent sign-in UI and start-up with a cached household (ISS-058, ISS-055); offline restore UI (enable the ISS-031 todo); retention messages; `leaveCoversWork` and a leave kind in the editor, plus the reason wording (ISS-049, ISS-060); `FieldEvidence.source`; accessibility and Safari test suites (ISS-061). |
| B Engine | `CalendarEngineV3` types moved into `contracts/src/engine.ts`; engine adopts them; `leaveCoversWork` semantics (ISS-060); `explainAbsences`; reason `eventTime` fields (engine-004). |
| C Sync | sync-004 offline restore and restore conflicts; ui-008 transport reasons and per-server namespaces in `createRemoteConnection`; persistent sign-in server and client protocol (ADR-020); retention (ADR-021); v0.3 adoption (`BackupAdapter`, reasons, `ics-import` migrations PostgreSQL `0003` and SQLite with backup, `contractVersion` in health). |
| D Rota import | v0.3 adoption (OCR types and reasons, `page`, `aliases`, `source`); preprocessing in a worker (ISS-050); acceptance-test harness and protocol (ISS-062); `leaveCoversWork` only on explicit confirmation. |
| E Platform | Mobile CSP (ISS-053); persistent secure storage per platform (Keychain, Keystore, `safeStorage`, WebCrypto non-extractable key; ISS-058); native OCR ready for device tests (ISS-029); build candidates (ISS-063); PWA install service (v0.3 item 13); OCR types from contracts. |

**Ownership exception (sprint 4 only):** Stream B may edit `packages/contracts/src/engine.ts` and add `packages/contracts/tests/engine-v03.test.ts`. Every other contracts file belongs to the lead.
