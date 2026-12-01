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
