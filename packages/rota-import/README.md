# @synclife/rota-import

**Owner:** Stream D (OCR / rota import), branch `feature/rota-import`. Only this stream edits this folder.

Local-first rota extraction (OCR layout -> DraftBatch), comparison with existing shifts, explicit approval into one atomic batch, revision-aware undo, synthetic rota fixtures and a synthetic OCR benchmark. Implements `RotaAdapter` from `@synclife/contracts` v0.1; shared types are never redefined.

Synthetic data only. No network calls, cloud services or real personal data. Documents are untrusted data: unknown fields stay null and block import, other staff rows are never copied, and nothing is deleted without an explicit decision.

## Entry points
| Import | Runs in | Contents |
| --- | --- | --- |
| `@synclife/rota-import` | browser, WebView, Electron, Node | `createRotaAdapter()`, `reviseDraft()`, `OcrEngine` interface, validators, SHA-256 |
| `@synclife/rota-import/node` (`src/node`) | Node only (dev/benchmark) | `TesseractCliOcrEngine`, `parseTesseractTsv` |

```ts
const rota = createRotaAdapter();                 // { ocrEngine } optional; images are rejected without one
const draft = await rota.extract({ kind: 'ocr', name, document }, template, { calendarId, now });
const fixed = rota.reviseDraft(batch, draftId, { start: '09:00' }); // answer unresolved fields
const proposal = rota.compare(batch, existingEvents);
const receipt = await rota.approve(proposal, { excluded, removeCancelled }, repo, { operationId, approvedBy, now });
await rota.undo(receipt, repo, { operationId });
```

## Commands (from the repository root)
```sh
node_modules/.bin/tsc --noEmit -p tsconfig.json                     # root typecheck
node_modules/.bin/tsc --noEmit -p packages/rota-import/tsconfig.json # also checks bench/
node --import tsx --test "packages/rota-import/tests/**/*.test.ts"   # unit tests
node --import tsx packages/rota-import/bench/run.ts --scale 1,2 --psm 3,4,11  # needs tesseract + Chrome
```

## Layout
- `src/` browser-safe pipeline: `words` (lines), `header` (date headers), `layout` (blocks, columns, rows), `person` (alias matching), `cells` (codes, times, splits), `extract`, `fingerprint`, `compare`, `approve` (approve/undo), `revise`, `adapter`.
- `src/node/` Node-only Tesseract CLI engine.
- `fixtures/` programmatic synthetic rotas (`builder.ts` makes OCR documents and HTML; `rotas.ts` scenarios and templates).
- `tests/` node:test suites; `tests/helpers/fake-repo.ts` is a test-only in-memory repository.
- `bench/` synthetic end-to-end OCR benchmark.

Benchmark method and measured numbers: [docs/rota-import/BENCHMARK.md](../../docs/rota-import/BENCHMARK.md).

Stream D report (pipeline design, privacy, decisions, limitations): [docs/rota-import/REPORT.md](../../docs/rota-import/REPORT.md). Benchmark: [docs/rota-import/BENCHMARK.md](../../docs/rota-import/BENCHMARK.md).
