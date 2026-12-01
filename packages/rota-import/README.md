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

# Stream D report (v0.1 implementation)

The tooling refused to let this stream write `docs/rota-import/REPORT.md`, so the report is kept here for the lead to move.

**Status:** implementation complete for v0.1 independent development. Not accepted: ChatGPT review and the Phase 4 gate ("accuracy and privacy review, owner testing real rotas locally") are still to come. No real rotas were used. Real OCR uploads are **not** enabled: the default adapter rejects images unless an `OcrEngine` is injected, and the only engine provided runs on Node. The branch is based on integration `087056e`. Contract v0.1.0 is unchanged.

## Pipeline design
1. **Validation.** `ctx` must have a UUID `calendarId` and an instant `now`. The template must be private, with a valid zone and unique codes of at most 12 characters in HH:mm form. Inputs by kind:
   - `ocr`: structural checks on the document (finite numbers, confidence 0..1, no unknown keys, at most 20,000 words of at most 200 characters).
   - `image`: at most 25 MB, PNG/JPEG/WebP/TIFF with matching magic bytes, read only through the injected engine. The engine's output is validated again.
   - `pdf`: typed `invalid` "not supported in v0.1". Adding pdfjs-dist would need lead approval.
2. **Lines.** Words are clustered into lines by vertical centre; stacked cell text stays separate.
3. **Headers.** A header needs at least 3 date cells in a plausible sequence, and date words must make up at least 60% of the line. A weekday line within 4 text heights is merged into it. Each header starts a block (one week or page).
4. **Dates** are resolved in this order:
   1. day/month order chosen by sequence consistency;
   2. month and year printed in the header;
   3. a week-commencing anchor, or the title month with both readings scored over the whole sequence;
   4. continuation from the previous block;
   5. as a last resort, the nearest match to today, which always raises `ambiguous_date`.

   December to January raises `year_rollover`. A contradicting weekday or an unreadable or missing header cell leaves the date **null**. The note suggests the probable date but never fills it in.
5. **Columns and rows.** Columns come from header centres and pitch, with placeholders for gaps. Words left of the first column form the row label; a line without a label continues the previous row.
6. **Person row.** Rows are matched against the aliases, in descending score order:

   | Match | Score |
   |---|---|
   | Exact | 1 |
   | OCR confusions | 0.9 |
   | Dropped space | 0.88 |
   | Alias tokens in the label | 0.86 |
   | Initials | 0.8 |
   | One edit in tokens of at least 4 letters | 0.76 |

   `SAM P.` and `SAMIR K.` never match `Sam R.`. If rows tie, none is chosen (`person_not_found`).
7. **Cells.**
   - Template codes are matched, including separator codes such as `A/L`.
   - Printed ranges override template times. Supported forms are `07:00-15:00`, `0700-1500`, `7-15`, `7am-3pm`, `07.30` and `24:00`, plus OCR `O`/`l` fixes.
   - Two ranges make a split shift. End at or before start sets `endsNextDay`.
   - Breaks are read as `(45)`, `brk 20` or `30m`, otherwise taken from the template, otherwise null.
   - A times-only cell gets a code only if exactly one template shift has those exact times.
8. **Never invented.** These stay null and are listed in `unresolved`: unknown or unreadable codes (confidence below 0.25), half ranges, printed-but-invalid times, `7-3`-style 12/24-hour ambiguity, and unknown dates. Confidence below 0.6 is flagged. Every value has evidence (box plus text) or a "From your template" note; a test checks this for every fixture.
9. **Untrusted text.** Instruction-like text is only pattern-matched:
   - In the user's row it becomes `unknown` with code null, which blocks import, plus a `suspicious_text` warning.
   - Elsewhere it gives a count-only warning that never quotes it.
   - Titles and codes come only from the template. Evidence text has bidi, zero-width and control characters stripped and is cut to 200 characters.
10. **Output.** `parseDraftBatch` validates the result. `dateRange` is inclusive and is null if the user's row was not found.

**Fingerprint:** `sha256:` plus a pure-TypeScript SHA-256 (verified against node:crypto). For OCR input it hashes the reading-order text grid; for image input, the file bytes.

**compare** (pure):
- **Scope.** Only events in the batch calendar that are not deleted and not a series, and are shift or leave (or came from an import).
- **Duplicates.** Same normalised identity (date, UTC start and end, code; multi-day leave covers), or created from the same document.
- **Updates.** Remaining drafts are paired with events on the same date and timing type, in start order, keeping the existing ID.
- **Additions.** Timed events in the template zone; DST gaps or overlaps block. Leave is all-day with an exclusive end. Titles are template labels, and `source` is set to rota-import.
- **Possible cancellations.** Rest, leave, blank or unmatched days, never removed automatically. Dates with unresolved drafts are skipped, and blank-day cancellations are skipped when any date is uncertain.

**approve:**
1. Checks proposal integrity: drafts parse, same calendar, deterministic event IDs, known exclusions and removals.
2. Requires every unresolved draft to be excluded.
3. Requires session user = `approvedBy` and the calendar to be a work calendar owned by `approvedBy` in the session's household. Otherwise `unauthorized` before any write.
4. Sends **one** WriteBatch: creates, minimal diff updates with expected revisions (never adding `source` to an event that lacked one), and deletes only for `removeCancelled`.
5. Makes no write if there are no operations.
6. Returns a receipt whose inverse batch uses the revisions the repository returned. Retries are idempotent.

**undo:** re-checks the user, calendar and inverse scope. It pre-checks revisions, and if anything changed returns `conflict` with `current.conflicts[{eventId, expectedRevision, actualRevision, deleted}]` and sends nothing. Otherwise it applies the inverse atomically. Removed shifts are restored as copies with new IDs.

## Privacy and security
- Local only. The browser entry has no Node built-ins, no network, no `eval` and **no logging**. Tests check this, and that esbuild can bundle it for the browser.
- Other staff rows are used for layout only and never enter batches, warnings or notes. Tests and the benchmark check every colleague's name.
- The destination is enforced against the session at approve and undo time.
- DraftBatch holds the user's own rota evidence: keep it on the device and drop it after review.
- Tesseract reads the image through stdin, with no temporary files.

## Commits
| SHA | Subject |
| --- | --- |
| f7909b9 | platform-neutral SHA-256, IDs, text and local-date helpers |
| f29b6e6 | programmatic synthetic rota fixtures |
| a95bc00 | layout analysis, date headers, person row and cell reading |
| 3dcbf66 | extract() pipeline, source fingerprint and RotaAdapter wiring |
| 7233abb | tests for compare, approve, undo and reviseDraft |
| bcb46d1 | Node-only Tesseract CLI engine and browser-safety checks |
| f393da2 | header and name robustness fixes found by the OCR benchmark |
| 73c8550 | synthetic end-to-end OCR benchmark harness |

## Commands run (worktree root, 1 Dec 2026)
| Command | Result |
| --- | --- |
| `node_modules/.bin/tsc --noEmit -p tsconfig.json` | pass |
| `node_modules/.bin/tsc --noEmit -p packages/rota-import/tsconfig.json` | pass |
| `node --import tsx --test "packages/rota-import/tests/**/*.test.ts"` | 62/62 pass, 0 skipped |
| `node --import tsx --test "packages/*/tests/**/*.test.ts" "apps/ui/tests/unit/*.test.ts"` | 111/111 pass |
| `node --import tsx packages/rota-import/bench/run.ts --scale 1,2 --psm 3,4,11` | 18 runs in 11.6 s; see BENCHMARK.md |

Tests per file: approve 11, bench 2, boundaries 5, compare 7, extract 16, layout 14, primitives 6, smoke 1. The two tests that need the Tesseract binary skip automatically where it is not installed (for example in CI). The UI build and end-to-end checks were not run, because `apps/ui` was not changed.

## Benchmark summary (synthetic only)
- 0 wrong values in all 18 runs, and no colleague's data leaked.
- 2x scale with PSM 3 or 4: 49/49 exact.
- 1x scale with PSM 4: grid 12/14, weekly blocks 19/21. Dense 12 px: row not found (0/14), which is a safe failure.
- PSM 11 drops single-letter codes, so the engine default is PSM 4.
- A pilot run found a misread digit putting a whole rota in the wrong month. Fixed in f393da2, with a regression test.

## Decisions
1. Unknown stays null. A "probably" date appears only in a note. `breakMinutes` is optional and null when unknown.
2. A code is inferred only from an exact, unique match against template times.
3. Batch IDs are random; event, draft, inverse and restore IDs are derived deterministically (UUID v8).
4. An event created from the same document is a duplicate even if it was edited later.
5. DST gaps and overlaps block instead of being guessed (DEFAULT_DST_POLICY: reject).
6. The engine default is PSM 4.
7. Benchmark PNGs exist only in memory.
8. No new dependencies and no node_modules changes.

## Limitations
- No in-app engine (Phase 4), no preprocessing, no photos and no PDF.
- Layout limits:
  - dates must run across columns;
  - merged multi-day cells are read as their centre column;
  - single-letter weekday headers are not recognised;
  - two-line labels split into two rows;
  - an unreadable first or last header cell gets no placeholder.
- Initial-based name matching can pick another person when the user's row is absent. It is flagged with lower confidence.
- compare needs the template (zone and labels); see rota-001.
- Series events are ignored.
- Undo restores removed shifts as copies and cannot clear fields an update added; see rota-002.
- The fake repository is not Stream C's.
- Accuracy outside these synthetic tables is unmeasured.

## Contract proposals
- `docs/contract-proposals/rota-001-draftbatch-context.md`
- `docs/contract-proposals/rota-002-exact-undo.md`
