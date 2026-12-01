# Parallel development authorization — 2026-12-01
Status: APPROVED by product owner. Supersedes sequential-only development instructions. Parallel implementation and local/synthetic testing are authorized; acceptance, deployment and release gates remain mandatory.
## Coordination
One lead Claude agent establishes the shared contracts and workspace skeleton first, then creates integration and five feature branches in separate worktrees from the same baseline. Use available agent tooling; if concurrency is unavailable, run independent tasks in batches. Never have two agents edit the same worktree. Lead owns root configuration, dependency lockfiles, shared contracts, migrations ordering and integration merges.
| Stream | Branch | Exclusive ownership |
|---|---|---|
| A UI | feature/ui | apps/ui, design tokens, screenshots |
| B Engine | feature/calendar-engine | packages/calendar-engine |
| C Sync | feature/sync | packages/sync, backend policies and migrations |
| D OCR | feature/rota-import | packages/rota-import, synthetic rota fixtures |
| E Platform | feature/platform | apps/desktop, apps/mobile, CI packaging |
Actual paths can be adjusted at kickoff by lead, documented before agents start. Smart features split between engine (availability calculations) and UI (presentation); notifications owned by sync/platform with lead coordination.
## Contract first
Lead freezes v0.1 contract baseline using docs/INTERFACES.md and creates compilable shared types, fixtures and adapter interfaces. Agents may propose contract changes but only lead merges a coordinated version bump after review. UI uses mock adapters; engine pure functions; OCR produces draft records only; sync uses local backend or mocks; platform uses minimal shell. No real personal data or cloud activation.
## Integration
Small PRs to integration, CI lint/typecheck/unit and contract tests; review dependencies and conflicts, never overwrite another branch. Integrate engine and adapters incrementally, run end-to-end tests on integrated build, then request ChatGPT review with commit IDs and evidence. No direct merge to main without approval. Independent work may continue while other streams await review; gate-dependent integration or release may not. User approval of UI fidelity is required before accepting UI. No deployment, paid service, real rota upload to cloud, public installer or production release without explicit owner approval. Maintain issue register, decisions and known limitations. Report actual agent concurrency, tests, failures and blockers; no fabricated evidence.
