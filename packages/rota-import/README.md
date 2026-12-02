# @synclife/rota-import

**Owner:** Stream D (OCR / rota import), branch `feature/rota-import`. Only this stream edits this folder.

Local-first rota extraction (photo, screenshot, PDF or OCR layout -> DraftBatch), comparison with existing shifts and rota day markers, explicit approval into one atomic batch, exact undo (`restore`, `null`-clearing patches), the rota key and template learning (suggestions only), synthetic fixtures and a synthetic benchmark. Implements `RotaAdapter` from `@synclife/contracts` v0.2; shared types are never redefined.

On-device OCR: a pure-TypeScript image pipeline (`src/image`: paper rectification, deskew, lighting, rule removal, scaling) feeding an injected `OcrEngine`: the vendored WebAssembly Tesseract in a Web Worker (`src/engines`, `vendor/tesseract`), Stream E's native recognisers, or the Node CLI for benchmarking. See [docs/rota-import/OCR-ENGINES.md](../../docs/rota-import/OCR-ENGINES.md).

Synthetic data only. No network calls, cloud services or real personal data. Documents are untrusted data: unknown fields stay null and block import, other staff rows are never copied, and nothing is deleted without an explicit decision.

## Entry points
| Import | Runs in | Contents |
| --- | --- | --- |
| `@synclife/rota-import` | browser, WebView, Electron, Node | `createRotaAdapter()` (+ `extractDetailed`), `reviseDraft()`, image pipeline, canvas decoder, WebAssembly engines (worker and in-thread), pdf.js source, legend and learning, validators |
| `src/engines/tesseract-worker.ts` | Web Worker | worker entry, bundled by `scripts/bundle-worker.ts` |
| `@synclife/rota-import/node` (`src/node`) | Node only (dev/benchmark) | `TesseractCliOcrEngine`, `createNodeTesseractWasmEngine`, `createNodeImageDecoder`, `parseTesseractTsv` |

```ts
const rota = createRotaAdapter();                 // { ocrEngine, imageDecoder, pdf } optional; images/PDFs are rejected without them
const details = await rota.extractDetailed(input, template, ctx); // + normalised page, rota key, template suggestions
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
SYNCLIFE_REQUIRE_OCR_TOOLS=1 node --import tsx packages/rota-import/scripts/test.ts  # CI: tests + one summary line; missing tesseract/Chrome/WASM fail
node --import tsx packages/rota-import/bench/run.ts                  # needs Chrome; tesseract, pdf.js, pdf-lib, sharp optional (SYNCLIFE_NPM_TOOLS)
node --import tsx packages/rota-import/scripts/bundle-worker.ts <dir> # OCR worker + verified vendored files for an app
```

## Layout
- `src/` browser-safe pipeline: `words` (lines), `header` (date headers), `layout` (blocks, columns, rows), `person` (alias matching), `cells` (codes, times, splits), `extract`, `fingerprint`, `compare`, `approve` (approve/undo), `revise`, `adapter`.
- `src/node/` Node-only Tesseract CLI engine.
- `fixtures/` programmatic synthetic rotas (`builder.ts` makes OCR documents and HTML; `rotas.ts` scenarios and templates).
- `tests/` node:test suites; `tests/helpers/fake-repo.ts` is a test-only in-memory repository.
- `bench/` synthetic end-to-end OCR benchmark.

Benchmark method and measured numbers: [docs/rota-import/BENCHMARK.md](../../docs/rota-import/BENCHMARK.md).

Stream D report (pipeline design, privacy, decisions, limitations): [docs/rota-import/REPORT.md](../../docs/rota-import/REPORT.md). Benchmark: [docs/rota-import/BENCHMARK.md](../../docs/rota-import/BENCHMARK.md).
