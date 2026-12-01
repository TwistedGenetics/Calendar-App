# SYNC LIFE
Shared household calendar for two people. Working name; design approved for development direction, not pixel-level implementation.
 
## Governance
Product owner: final approval. ChatGPT: architecture, specifications and independent engineering review. Claude: implementation, tests and fixes. Parallel development authorised; independent implementation can proceed while acceptance, deployment and release require owner approval following review.
 
## Scope
macOS desktop first, then iOS and Android; responsive web/PWA optional. Exactly three core calendars: each partner owns one work calendar and both can read both; family calendar jointly editable. Photo/screenshot/PDF rota import with explicit review before saving.
 
## Documents
- [Workstreams kickoff record: paths, ownership, rules](docs/WORKSTREAMS.md)
- [Parallel development authorisation](docs/PARALLEL.md)
- [Shared interfaces](docs/INTERFACES.md)
- [Master coordinator prompt](docs/CLAUDE-PARALLEL-PROMPT.md)
- [Implementation instructions](CLAUDE.md)
- [Master engineering specification](docs/SPECIFICATION.md)
- [Visual design contract](docs/DESIGN.md)
- [Roadmap and acceptance gates](docs/ROADMAP.md)
 
Public repository contains source and synthetic fixtures only. Never commit real schedules, rota photos, secrets or personal data.
 
Reference: [Expenses-App](https://github.com/TwistedGenetics/Expenses-App), Electron/PWA packaging and GitHub Actions; its shared-file sync is not the authorization model for this project.
 
Status: parallel development in progress on `integration` and five `feature/*` branches (see [docs/WORKSTREAMS.md](docs/WORKSTREAMS.md)). The Phase 1 visual prototype (`phase-1/visual-prototype`, now in `apps/ui`) awaits independent review and owner approval. No production app, backend or database deployed.

Layout: `apps/ui` (React UI), `apps/desktop` (Electron), `apps/mobile` (Capacitor), `packages/contracts` (shared types, validators, fixtures), `packages/calendar-engine`, `packages/sync`, `packages/rota-import`, `packages/platform`.

## Running the Phase 1 prototype
Requires Node.js 22 or later. Synthetic data only; nothing leaves the browser.

```sh
npm install
npx playwright install chromium   # once, only needed for the end-to-end checks
npm run dev          # http://localhost:5173 (rebuilds and reloads on change)
```

| Command | What it does |
| --- | --- |
| `npm run build` | Static bundle in `dist/` (opens from `file://`, ready for Electron/Capacitor later) |
| `npm run build:single` | One self-contained `dist-single/index.html` |
| `npm run typecheck` | TypeScript strict type check |
| `npm test` | Unit tests (dates, contrast, permissions, Together Time, rota review, state) |
| `npm run test:e2e` | Playwright interaction checks against `dist/` (run `npm run build` first) |
| `npm run screenshots` | Same checks, plus reference screenshots in `docs/ui/screenshots/` (Phase 1 evidence is frozen in `docs/phase-1/`) |
| `npm run verify` | Typecheck, unit tests, build and end-to-end checks in one go |

Add `?frame=mac` to the URL to preview the macOS window chrome. Phase 1 report: [docs/phase-1/PHASE-1-REPORT.md](docs/phase-1/PHASE-1-REPORT.md).
