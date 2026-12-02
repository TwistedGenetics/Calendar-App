# Stream D (Rota import) report

Moved by the lead from `packages/rota-import/README.md`, where the agent placed it because its tool environment did not allow writing report files. Lead re-run on 1 Dec 2026: root and package typechecks 0 errors; `node --import tsx --test "packages/rota-import/tests/**/*.test.ts"` **62 passed, 0 failed, 0 skipped** (Tesseract present).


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

# Sprint 2 (2 Dec 2026)

Written by the lead from the agent's hand-back (the agent's tool environment refused to write this file). Branch `feature/rota-import` from `9ea9369`, head **`2f46566`**, merged into `integration` as `c5c48a6`. Files changed: 66, all in `packages/rota-import/**`, `docs/rota-import/{BENCHMARK,OCR-ENGINES}.md` and `docs/contract-proposals/rota-003-ocr-engine-and-learning.md` (ownership checked by the lead).

| SHA | Subject |
| --- | --- |
| 97b69eb | adopt contract v0.2 (self-contained batches, day markers, exact undo) |
| 5e0b44b | browser-safe image pipeline for photographed rotas |
| a960714 | layout safety for photographed rotas |
| 5aba346 | vendored WebAssembly Tesseract engine (worker and in-thread) |
| a60c042 | photo passes, PDF text layer, rota key and learning |
| 79d3c92 | tests for photos, PDFs, the rota key, learning and the in-browser worker |
| 655861b | personal multi-week grids and more week-commencing forms |
| db4d942 | photo/PDF benchmark; safer row and key handling |
| cce6bc8 | worker engine abort only stops unfinished work |
| f351291 | one grey reading by default |
| 2f46566 | docs: benchmark, OCR engine guide, rota-003 |

**Tests (lead re-run at 2f46566):** `tsc --noEmit -p tsconfig.json` and `-p packages/rota-import/tsconfig.json` 0 errors; `node --import tsx --test "packages/rota-import/tests/**/*.test.ts"` **98 passed, 0 failed, 0 skipped** (Tesseract CLI, pdf.js, pdf-lib, sharp and Chrome available here; tests that need them skip when absent, so some will skip in CI). Agent: in-browser test in Chrome under `default-src 'none'` with WebAssembly OCR in a real Web Worker read a moderate synthetic photo 14/14 in about 2.4 s; a core script URL from another origin was refused; no request left the local origin.

**Benchmark** (`node --import tsx packages/rota-import/bench/run.ts`, 60 runs, synthetic inputs only; full tables in `BENCHMARK.md`): **0 wrong values and no colleague name leaked in all 60 runs.** Preprocessed photos 210/231 exact entries with both the Tesseract CLI and WebAssembly (90.9%); by severity mild 154/154, moderate 150/154, hard 116/154. Raw photos to the CLI 11/231 (row not found in 9 of 12 runs, nothing wrong imported). Screenshots 154/154 with preprocessing (116/154 without). PDFs: text layer 69/77 (wrapping cells left unanswered); scanned 76/77. Worst case: hard photo of format C (12 px text) gives "row not found".

**Decisions:** undo uses `restore` (keeps identity) plus `null` patches; photo evidence boxes refer to the straightened page (`extractDetailed` returns the page and a map back to the photo); preprocessed pages read as one block (PSM 6) after table lines are removed, one grey pass by default; dates, rows and codes in doubt stay unresolved, no month guessed without month or weekday text; rota key and learning only suggest, templates stay private.

**Browser OCR needs** (not yet enabled in any shell, see ADR-014 and ISS-028): `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'` (no `'unsafe-eval'`); the classic worker from `scripts/bundle-worker.ts <outDir>`, which checks SHA-256s and copies the vendored files; every asset from the app's own origin.

**Native engine interface** (Stream E): `OcrEngine { name; acceptsPixels?; recognize(image, { signal?, preprocessed? }): Promise<Result<OcrDocument>>; dispose? }`, one word per token, pixel boxes with a top-left origin, confidence 0..1 (0.7 when unreported), on-device only, never throws, honours `signal`. Mapping notes for Vision and ML Kit: `OCR-ENGINES.md`.

**Third-party:** vendored tesseract.js-core 7.0.0 and `eng.traineddata` (Apache-2.0); see `docs/THIRD-PARTY.md`. Dependency requests: `pdfjs-dist` (Apache-2.0) for apps; optional dev `pdfjs-dist`, `pdf-lib` (MIT), `sharp` (Apache-2.0).

**Limitations:** accuracy is on synthetic rotas only; a blotted cell reads as blank and can only lead to a *possible* cancellation; sideways photos are only corrected by EXIF orientation; no handwriting; English only; invisible PDF text cannot be detected. `restore` assumes the server keeps notes and location on deleted events (Stream C's client cache drops them; ISS-031). Real rota photos stay off the cloud; Phase 4 gate still applies.

**Lead integration (sprint 2):** rota-import now proposes rest/leave markers itself, so the UI's stopgap marker planner wrote them twice. Fixed in `3678021` (ADR-015). Contract proposal `rota-003`: move `OcrEngine` types into contracts (overlaps `platform-005`), add `DraftBatch.page`, add `ShiftCodeDef.aliases`.

# Sprint 3 (2 Dec 2026)

The lead wrote this section from the agent's hand-back. Branch `feature/rota-import` started at `70eda15`; its head is **`b8571da`**, merged into `integration` as `e9d4968`. 33 files changed, all within the stream's own paths (ownership checked by the lead).

| SHA | Subject |
| --- | --- |
| 82ef57d | No build-machine paths; tools come from options or env only (ISS-036) |
| 4f6d1ba | Mandatory OCR tools mode for CI (ISS-037) |
| ec3ffb7 | Undo restores every event field exactly (SL-DATA-001, ISS-031) |
| e2b372d | Budgets for untrusted images in the in-app path |
| 31a3b2d | Lazily loaded browser OCR engine factory for the shells (ISS-028) |
| ec77cf3 | Docs: benchmark re-run, budgets, browser factory, CI test mode |
| b8571da | Docs: the real summary line from the required-mode run |

## Tests

**Lead re-run at `b8571da`:**
- Command: `SYNCLIFE_REQUIRE_OCR_TOOLS=1 node --import tsx --test "packages/rota-import/tests/**/*.test.ts"`
- Result: **112 passed, 0 failed, 2 skipped**. Both skips are `OCR-TOOLS-SKIP: missing pdfjs`; pdf.js is optional and not an approved dependency.

**Agent results:**
- With `SYNCLIFE_NPM_TOOLS` set, 114/114 pass.
- With Tesseract and Chrome pointed at missing paths, required mode fails 7 tests, each marked `OCR-TOOLS-MISSING`.

**On integration, lead, local:** `npm test` in required mode gives 625 tests: 623 pass, 0 fail, 2 allowed skips. This is after the one-line UI test change below.

## SL-DATA-001: undo

**Removed events.** Undo sends `restore(id, R)` followed by `update(id, fullContentPatch(original), R+1)`, in one atomic batch.
- The patch sets every client field: title, kind, zone, timing with its dates, location, notes, breakMinutes, shiftCode, recurrence, recurrenceOf and source.
- It sets `null` for clearable fields the original lacked.
- It makes no assumption about what a tombstone keeps.

**What the server must guarantee:**
- `restore` keeps the id, calendar, household, creator and creation time.
- Two operations on the same event in one batch are applied in order.
- `applyBatch` returns `offline` without applying anything.
- Retrying an `operationId` replays its earlier result.

**Updated events.** Undo writes the original values, plus `null` for fields the update added. When a marker had become a shift, it also writes the full original timing.

**Pre-check.** Undo replays the inverse in order and lists every conflict at once.

**Tests:**
- Every field comes back, with both full and slim tombstones.
- Offline undo and approve write nothing.
- An edited, re-deleted or externally restored event blocks the whole undo.
- 12 seeded random calendars round-trip exactly.

**Integration note.** The UI controller test now expects one extra inverse operation per removed event (`8e7566e`).

## Untrusted image budgets

- **Defaults:** 50 MP and 20,000 px per side by header, 16 MP decoded, 15 s to decode, 30 s to decode and prepare.
- **Typed errors:** `invalid` with reason `image_too_large`, `image_too_small`, `image_unreadable` or `image_timeout`.
- **Order of checks:** the header is checked (PNG, JPEG, WebP and TIFF) before any decoding.
- **In-browser behaviour:** the canvas decoder lets the browser shrink oversized photos before any pixel reaches JavaScript.
- **Tested in Chrome:** a 900 MP header is refused without decoding; a 24 MP image comes back as 4 MP; a 1 ms budget times out.

## Browser engine factory (ISS-028)

`createBrowserOcrEngine({ assetBase, fetchBytes })`, also available as `@synclife/rota-import/browser`, loads nothing until the first photo.
- Assets are same-origin only and SHA-256 pinned, as before.
- `createTesseractWorkerEngine`, `bundle-worker.ts` and `VENDORED_TESSERACT` are unchanged.
- The package version is now 0.3.0.

## Benchmark

All 60 synthetic runs were repeated at `31a3b2d`. Accuracy is identical to sprint 2 in every run, with 0 wrong values and no colleague data leaked. Only timings changed (`BENCHMARK.md`).

## For other streams

- **UI photo accuracy (sent to Stream A).** The UI adapter has no image decoder, so photos skip preprocessing: 11/231 exact entries without it against 210/231 with it. `imageDecoder: 'auto'` or `createCanvasImageDecoder()` fixes this.
- **Preprocessing runs on the calling thread** (ISS-050).

## Open

- No real-photo testing.
- pdf.js, pdf-lib and sharp are not approved dependencies.
- Moving the OCR types into contracts is part of the v0.3 plan.

# Sprint 4 (2 Dec 2026)

The lead wrote this section from the agent's hand-back and the commits. Branch `feature/rota-import` went from `b8571da` to **`f280c03`**, merged into `integration` as `eaed12e`. Ten stream commits plus one merge of `integration` (contract v0.3.0). Apart from the merge, every file changed is under `packages/rota-import/` or `docs/rota-import/`, plus one proposal (`docs/contract-proposals/rota-004-leave-confirmation-and-undo-time.md`). The lead checked ownership.

| SHA | Subject |
| --- | --- |
| 0f6f334 | Preprocessing as a generator with serialisable transforms (ISS-050) |
| bdd5992 | Prepare images in a Web Worker with cancel (ISS-050) |
| 911078a | Chrome long-task and cancel-latency test for worker preparation |
| e6c544c | Adopt the contract v0.3 OCR boundary (types, failure reasons, confidence, MIME types, page) |
| 45b1098 | `FieldEvidence.source` on every value |
| 221b54b | `ShiftCodeDef.aliases` |
| 2264278 | Leave that replaces work only on explicit confirmation; undo honours retention (v0.3, ADR-021) |
| 6feb257 | Fall back to the main thread where no worker can run |
| c88f58c | Docs: benchmark re-check and ISS-050 measurements |
| f280c03 | Real-world acceptance harness and protocol (ISS-062) |

## Tests

**Lead re-run at `f280c03`:**
- Command: `SYNCLIFE_REQUIRE_OCR_TOOLS=1 node --import tsx --test "packages/rota-import/tests/**/*.test.ts"`
- Result: **131 passed, 0 failed, 2 skipped**. Both skips are the allowed `OCR-TOOLS-SKIP: missing pdfjs` (pdf.js is optional and not an approved dependency).

**Benchmark.** All 60 synthetic runs were repeated at `6feb257`. Every run gives the same accuracy as sprint 3: the same exact entries, 0 wrong values and no colleague data leaked. Only timings changed (`BENCHMARK.md`). The worker and the main thread produce identical pixels (`tests/preparer.test.ts`).

## Photo preparation off the UI thread (ISS-050)

- **Generator pipeline.** Preprocessing yields between steps, and each yield is a checkpoint for the deadline, a cancel or a pause. The map from output to source pixels is plain data, so it can cross a worker boundary.
- **Worker.** The existing `rota-ocr-worker.js` also answers `prepare`, so there is no new file and the CSP is unchanged. It decodes with `createImageBitmap`/`OffscreenCanvas`, checks the budgets, straightens and cleans the image, then transfers the result buffer back. Calling `abort()` terminates the worker.
- **Fallback.** If a worker cannot be created, or fails before it ever answers, `createBrowserImagePreparer` decodes on a canvas and prepares in short steps on the main thread. If the worker crashes after it has worked, the error is `engine_failed`, not `cancelled`.
- **Measured in Chrome**, on a 12 MP phone-sized photo read end to end with the WebAssembly engine:
  - On the main thread: 7 to 9 long tasks per photo, the longest 1.1 to 3.1 s.
  - In the worker: no long task at all.
  - Cancel in the worker: answered 0 ms after `abort()`.
  - Cancel on the fallback: waits for the current step, 214 to 523 ms (ISS-066).
- **UI side.** Wiring `createBrowserImagePreparer` into the app is part of Stream A's follow-up.

## Contract v0.3 adoption

- **OCR boundary.** The OCR types come from `@synclife/contracts`; the package's copies are deleted and re-exported.
- **Failures.** Every OCR failure carries an `OcrFailureReason`. The image budgets were renamed to `unreadable_image` and `timeout`.
- **Confidence.** When an engine has `reportsConfidence: false`, its placeholder confidence never raises the low-confidence flag; parsing evidence still can.
- **File types.** A type in `acceptsMimeTypes` that the engine decodes itself, such as HEIC, goes to it unchanged after size and container checks.
- **`DraftBatch.page`** records the page size and kind.
- **`FieldEvidence.source`** is one of:
  - `printed`: read from the rota;
  - `template`: from the user's template;
  - `inferred`: worked out by the parser;
  - `user`: the user's answer.

  Learning now reads this instead of note wording.
- **Aliases.** Each code can have up to 10 aliases, 1 to 12 characters, unique, and never equal to a code after trimming and upper-casing. Cells match through an alias but keep the canonical code. Learning suggests adding an alias instead of creating a duplicate code.

## Leave and undo (rota-004)

- **`RotaApprovalDecisions.leaveCoversWork`** lists the all-day leave drafts the user confirmed. It sets the v0.3 field on additions, updates and duplicates in the same atomic batch. It is never inferred: proposals that carry it are refused. Undo clears it exactly.
- **Undo checks retention before writing.** An import older than `Session.retention.deletedEventDays` (default 30) fails with `not_found`/`restore_expired` before anything is written. The time comes from `meta.now`, then the adapter's `now` option, then the device clock. `undoAvailableUntil()` and `deletedEventDays()` are exposed for the UI.

## Real-world acceptance harness (ISS-062)

The harness is in `packages/rota-import/acceptance/` and the protocol in `docs/rota-import/ACCEPTANCE.md`.

- **Local only.** The folder's own `.gitignore` ignores everything except the harness source, and the harness refuses to run on a folder git would commit.
- **Ground truth.** The owner types it into a validated `truth.json`.
- **Metrics per document:** exact, wrong, unresolved, missing and leaks.
- **Output** is counts only. Details and recognised text appear only with a flag. `--delete-after` removes the photos once the run is done.
- **CI** runs the harness on a synthetic set in the same format.
- **Proposed pass criteria:** 0 wrong values, 0 leaks, every document read, and at least 85% exact. The 85% target is an owner decision.

## Open

- No real photos have been tested yet. That is the owner's run with the harness.
- The main-thread fallback is not split into 50 ms tasks (ISS-066).
- pdf.js, pdf-lib and sharp are still not approved dependencies (ISS-048).
