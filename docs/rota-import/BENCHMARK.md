# Rota import: synthetic OCR benchmark (Stream D, sprint 3 run, sprint 4 re-check)

**Scope of these numbers:** four synthetic, computer-generated rota layouts with fictional data, rendered by Chrome as flat screenshots, as synthetic "photographs" and as PDFs, and read by Tesseract 5.3.4 (CLI) and by the vendored WebAssembly Tesseract (tesseract.js-core 7.0.0, LSTM, `eng` from tessdata_fast). They say nothing about real employer rotas, real phone cameras, handwriting, glare, curled paper, other languages, or the native recognisers (Apple Vision, ML Kit) that Stream E is building. No accuracy claim is made beyond these measurements. The roadmap gate (accuracy and privacy review, owner testing real rotas locally) still applies.

Measured on branch `feature/rota-import` at commit `31a3b2d` plus the benchmark's own `Note:` reporting change committed with this file (sprint 3: after the image budgets, the full-field undo and the mandatory-tools test mode), 2 December 2026, on the shared 2-CPU development machine (`Tesseract CLI 5.3.4; WebAssembly tesseract.js-core 7.0.0; template Ward 7 (synthetic); now 2026-12-01T10:30:00Z`). Chrome for rendering: 158.0.8127.88 at `/usr/bin/google-chrome`.

**Sprint 4 re-run** (after contract v0.3 adoption and photo preparation in a worker, ISS-050; branch `feature/rota-import` at `6feb257`, 2 December 2026, same machine and tools): all 60 runs give the same row found, truth/predicted counts, exact entries, exact date+time, wrong values (0), unresolved and leakage (none) as the sprint-3 run below, run for run, checked by script; only timings differ. The tables below are the sprint-3 run. Preparation in a worker runs the same pipeline code (the worker and the main thread produce identical pixels; `tests/preparer.test.ts`), so it cannot change these figures.

**ISS-050 (Chrome, `tests/browser.test.ts`):** a 12-megapixel phone-sized JPEG of format B (moderate photo), read end to end with the WebAssembly engine. Preparing on the main thread: 7 to 9 long tasks per photo, the longest 1.1 to 3.1 s, 3.2 to 9.0 s of long tasks in total (three runs on the shared machine). Preparing in the worker: no long task at all (PerformanceObserver `longtask`), 21/21 exact both ways. Cancelling while the worker prepares: answered 0 ms after `abort()` (at most 8 ms after the requested time); on the main-thread fallback cancelling waits for the current step (214 to 523 ms after the requested time in these runs).

**Sprint 3 re-run:** every accuracy figure (row found, exact entries, exact date+time, wrong values, unresolved, leakage) is identical to the sprint-2 run at `f351291`, run for run; only timings differ (shared machine). The sprint-3 changes (header budgets before decoding, decode-time scaling above 16 megapixels, preparation deadline) do not touch these synthetic inputs, which are 0.4 to 4.0 megapixels.

## Method
1. **Formats** (`packages/rota-import/bench/formats.ts`). Each is one structured schedule for the user ("Sam") plus fictional colleagues; ground truth comes from the structured schedule and the template, never from the parser. A unit test checks that a perfect OCR document of every format scores 100%.
   - **A** two-week grid, 7-20 Dec 2026, "December 2026" title, weekday line + day numbers, two inline time overrides that wrap in their cells; 6 staff rows; Arial 15 px.
   - **B** three weekly blocks across the year end (28 Dec 2026 - 17 Jan 2027), "Mon 28/12" headers, week-commencing captions on weeks 1 and 3 only, three overrides (one overnight); Verdana 14 px.
   - **C** dense two-week table, "14-Dec" headers, compact times on every shift ("E 0700-1500"), zebra rows; Arial 12 px.
   - **D** (new) personal four-week grid: Mon..Sun columns, one row per week labelled "w/c 21/12/2026", "Rota for Sam Roberts" title, a shift key in the footer, no colleagues; Georgia 15 px.
2. **Inputs** (rendered in memory with Playwright 1.63 + Chrome; nothing written to disk):
   - **screen 1x**: element screenshot of the sheet (PNG, device scale 1), as in sprint 1.
   - **photo mild / moderate / hard** (`fixtures/photo.ts`): the sheet on a desk with in-plane rotation (2.5 / -5 / 8 degrees), perspective tilt (4,-3 / 9,7 / 14,-10 degrees about the x and y axes), lens blur (0.4 / 0.7 / 1.0 px), vignette, a lighting gradient, a shadow band across the sheet (none / 35% / 50%), seeded noise (6 / 10 / 14% opacity) and paper tint; device scale 1.5; JPEG quality 80.
   - **pdf text**: the sheet printed to an A4 landscape PDF by Chrome (11 px text), read through pdf.js (pdfjs-dist 6.2.108, from `/opt/npm-tools`) text layer, no OCR.
   - **pdf scan**: the 1x screenshot embedded as an image in a PDF (pdf-lib 1.17.1), rendered by pdf.js at 3x (216 dpi) and read through the photo pipeline with the Tesseract CLI.
3. **Pipelines:** "no preprocessing" sends the image as it is (Tesseract PSM 4, the sprint-1 path); "preprocessed" decodes it (sharp in Node for JPEG, the built-in PNG decoder otherwise; the app uses the canvas decoder), runs `preprocessRota` (paper detection and rectification, deskew, text-height scaling to 32 px, background flattening, ink normalisation, table-rule removal) and reads the grey result as one block (PSM 6). The raw-photo baseline is measured with the CLI only.
4. **Metrics** (`bench/metrics.ts`), for the user's row only, as in sprint 1: per-field precision/recall (date, kind, code, start, end; a null value is a miss, never an error); **exact entries** (all fields and the overnight flag right); **exact date+time** (truth shifts with times whose date, start, end and overnight flag are right); **wrong values** (non-null values that are wrong, the dangerous error); **colleague leaked** (any colleague's name anywhere in the `extractDetailed` result, including the key entries and pass log). Undated drafts are paired with the truth entry between their dated neighbours (fixed this sprint; sprint 1 paired them by order).

## Reproduce
From the repository root (local only). Tools come only from the environment (`packages/rota-import/bench/environment.ts`): `SYNCLIFE_CHROME` (default `/usr/bin/google-chrome`, then Playwright's Chromium), `SYNCLIFE_TESSERACT` (default `tesseract` on `PATH`) and, for the PDF and JPEG runs, pdf.js / pdf-lib / sharp from `node_modules` or `SYNCLIFE_NPM_TOOLS` (not dependencies yet; the runs that need a missing tool are skipped and named in a `Note:` line). This run used `SYNCLIFE_NPM_TOOLS=/opt/npm-tools/node_modules`.
```sh
SYNCLIFE_NPM_TOOLS=<node_modules with pdfjs-dist, pdf-lib, sharp> node --import tsx packages/rota-import/bench/run.ts   # all suites (about 2 min here)
node --import tsx packages/rota-import/bench/run.ts --suite photo --engines wasm --presets hard --formats A,C
node --import tsx packages/rota-import/bench/run.ts --json                # machine-readable
```

## Summary (60 runs)
- **Wrong values: 0 in all 60 runs**, including the raw-photo baseline. **No colleague's name leaked** in any run.
- **Photos need preprocessing.** Raw photos sent straight to Tesseract: 11/231 exact entries over 12 runs (the row was not found in 9 of them; nothing wrong was imported). Preprocessed: 210/231 (90.9%) with the CLI and 210/231 (90.9%) with WebAssembly; by severity (both engines): mild 154/154, moderate 150/154, hard 116/154.
- **Screenshots:** preprocessing also fixes small text (format C at 1x was "row not found" in sprint 1): 154/154 exact over 8 runs, against 116/154 without it.
- **WebAssembly matches the CLI:** same exact-entry totals on photos (210/231 each); per-run differences are one entry either way (B moderate, C moderate).
- **PDF:** the text layer is exact where cells do not wrap (B and D: 21/21 and 28/28); wrapped override cells (A) and compact times split over two lines (C) are left unresolved (69/77 overall, 0 wrong). Scanned PDFs through the photo pipeline: 76/77.
- **Failures (all safe):** C (12 px text) "hard" photo: row not found by either engine. A "hard": 3 entries unresolved (`ambiguous_date` and `unknown_code`: unreadable header days are left null with a "probably" note, an unreadable code stays null). D "hard": 2 codes unreadable.
- **Time** (2 shared CPUs, single-threaded Tesseract): preprocessed photos 1.2-5.6 s per image end to end in Node in this run (0.9-3.3 s in sprint 2; same work, busier machine); the in-browser test (Chrome, worker) read a moderate photo of A in about 2.7 s.

## Results

| Suite | Format | Pipeline | Image px | ms | Row | Truth/pred | Exact entries | Exact date+time | Wrong values | Unresolved | Colleague leaked |
|---|---|---|---|---|---|---|---|---|---|---|---|
| screen 1x | A-grid-two-week | cli, no preprocessing | 2196x362 | 469 | found | 14/14 | 12/14 (85.7%) | 7/9 | **0** | 2 | no |
| screen 1x | A-grid-two-week | cli, preprocessed | 2196x362 | 1806 | found | 14/14 | 14/14 (100.0%) | 9/9 | **0** | 0 | no |
| screen 1x | A-grid-two-week | wasm, no preprocessing | 2196x362 | 834 | found | 14/14 | 12/14 (85.7%) | 7/9 | **0** | 2 | no |
| screen 1x | A-grid-two-week | wasm, preprocessed | 2196x362 | 2151 | found | 14/14 | 14/14 (100.0%) | 9/9 | **0** | 0 | no |
| photo mild | A-grid-two-week | cli, no preprocessing | 3501x855 | 378 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/9 | **0** | 0 | no |
| photo mild | A-grid-two-week | cli, preprocessed | 3501x855 | 2303 | found | 14/14 | 14/14 (100.0%) | 9/9 | **0** | 0 | no |
| photo mild | A-grid-two-week | wasm, preprocessed | 3501x855 | 2063 | found | 14/14 | 14/14 (100.0%) | 9/9 | **0** | 0 | no |
| photo moderate | A-grid-two-week | cli, no preprocessing | 3563x978 | 448 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/9 | **0** | 0 | no |
| photo moderate | A-grid-two-week | cli, preprocessed | 3563x978 | 1954 | found | 14/14 | 14/14 (100.0%) | 9/9 | **0** | 0 | no |
| photo moderate | A-grid-two-week | wasm, preprocessed | 3563x978 | 1723 | found | 14/14 | 14/14 (100.0%) | 9/9 | **0** | 0 | no |
| photo hard | A-grid-two-week | cli, no preprocessing | 3621x1103 | 320 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/9 | **0** | 0 | no |
| photo hard | A-grid-two-week | cli, preprocessed | 3621x1103 | 1783 | found | 14/14 | 11/14 (78.6%) | 7/9 | **0** | 3 | no |
| photo hard | A-grid-two-week | wasm, preprocessed | 3621x1103 | 1817 | found | 14/14 | 11/14 (78.6%) | 7/9 | **0** | 3 | no |
| pdf text | A-grid-two-week | pdf.js text layer (no OCR) | A4 | 1104 | found | 14/14 | 12/14 (85.7%) | 7/9 | **0** | 2 | no |
| pdf scan | A-grid-two-week | pdf.js render x3 + preprocessed cli | A4-wide | 4589 | found | 14/14 | 14/14 (100.0%) | 9/9 | **0** | 0 | no |
| screen 1x | B-weekly-blocks-rollover | cli, no preprocessing | 1146x837 | 536 | found | 21/20 | 19/21 (90.5%) | 11/13 | **0** | 1 | no |
| screen 1x | B-weekly-blocks-rollover | cli, preprocessed | 1146x837 | 2969 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| screen 1x | B-weekly-blocks-rollover | wasm, no preprocessing | 1146x837 | 603 | found | 21/19 | 17/21 (81.0%) | 9/13 | **0** | 2 | no |
| screen 1x | B-weekly-blocks-rollover | wasm, preprocessed | 1146x837 | 4302 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| photo mild | B-weekly-blocks-rollover | cli, no preprocessing | 1950x1503 | 1312 | found | 21/11 | 10/21 (47.6%) | 7/13 | **0** | 1 | no |
| photo mild | B-weekly-blocks-rollover | cli, preprocessed | 1950x1503 | 4454 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| photo mild | B-weekly-blocks-rollover | wasm, preprocessed | 1950x1503 | 5635 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| photo moderate | B-weekly-blocks-rollover | cli, no preprocessing | 2019x1577 | 988 | found | 21/1 | 1/21 (4.8%) | 1/13 | **0** | 0 | no |
| photo moderate | B-weekly-blocks-rollover | cli, preprocessed | 2019x1577 | 4675 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| photo moderate | B-weekly-blocks-rollover | wasm, preprocessed | 2019x1577 | 3913 | found | 21/21 | 20/21 (95.2%) | 12/13 | **0** | 1 | no |
| photo hard | B-weekly-blocks-rollover | cli, no preprocessing | 2090x1646 | 349 | NOT FOUND | 21/0 | 0/21 (0.0%) | 0/13 | **0** | 0 | no |
| photo hard | B-weekly-blocks-rollover | cli, preprocessed | 2090x1646 | 3018 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| photo hard | B-weekly-blocks-rollover | wasm, preprocessed | 2090x1646 | 3324 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| pdf text | B-weekly-blocks-rollover | pdf.js text layer (no OCR) | A4 | 64 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| pdf scan | B-weekly-blocks-rollover | pdf.js render x3 + preprocessed cli | A4-wide | 5224 | found | 21/21 | 21/21 (100.0%) | 13/13 | **0** | 0 | no |
| screen 1x | C-dense-compact-times | cli, no preprocessing | 1762x280 | 493 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 | **0** | 0 | no |
| screen 1x | C-dense-compact-times | cli, preprocessed | 1762x280 | 3225 | found | 14/14 | 14/14 (100.0%) | 8/8 | **0** | 0 | no |
| screen 1x | C-dense-compact-times | wasm, no preprocessing | 1762x280 | 421 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 | **0** | 0 | no |
| screen 1x | C-dense-compact-times | wasm, preprocessed | 1762x280 | 2869 | found | 14/14 | 14/14 (100.0%) | 8/8 | **0** | 0 | no |
| photo mild | C-dense-compact-times | cli, no preprocessing | 2838x705 | 535 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 | **0** | 0 | no |
| photo mild | C-dense-compact-times | cli, preprocessed | 2838x705 | 2345 | found | 14/14 | 14/14 (100.0%) | 8/8 | **0** | 0 | no |
| photo mild | C-dense-compact-times | wasm, preprocessed | 2838x705 | 2167 | found | 14/14 | 14/14 (100.0%) | 8/8 | **0** | 0 | no |
| photo moderate | C-dense-compact-times | cli, no preprocessing | 2879x809 | 264 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 | **0** | 0 | no |
| photo moderate | C-dense-compact-times | cli, preprocessed | 2879x809 | 1793 | found | 14/14 | 12/14 (85.7%) | 7/8 | **0** | 2 | no |
| photo moderate | C-dense-compact-times | wasm, preprocessed | 2879x809 | 1752 | found | 14/14 | 13/14 (92.9%) | 8/8 | **0** | 1 | no |
| photo hard | C-dense-compact-times | cli, no preprocessing | 2912x909 | 296 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 | **0** | 0 | no |
| photo hard | C-dense-compact-times | cli, preprocessed | 2912x909 | 1832 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 | **0** | 0 | no |
| photo hard | C-dense-compact-times | wasm, preprocessed | 2912x909 | 1892 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 | **0** | 0 | no |
| pdf text | C-dense-compact-times | pdf.js text layer (no OCR) | A4 | 63 | found | 14/14 | 8/14 (57.1%) | 2/8 | **0** | 6 | no |
| pdf scan | C-dense-compact-times | pdf.js render x3 + preprocessed cli | A4-wide | 2386 | found | 14/14 | 13/14 (92.9%) | 8/8 | **0** | 1 | no |
| screen 1x | D-personal-weeks-key | cli, no preprocessing | 1222x341 | 320 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| screen 1x | D-personal-weeks-key | cli, preprocessed | 1222x341 | 1468 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| screen 1x | D-personal-weeks-key | wasm, no preprocessing | 1222x341 | 320 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| screen 1x | D-personal-weeks-key | wasm, preprocessed | 1222x341 | 1479 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| photo mild | D-personal-weeks-key | cli, no preprocessing | 2033x765 | 314 | NOT FOUND | 28/0 | 0/28 (0.0%) | 0/18 | **0** | 0 | no |
| photo mild | D-personal-weeks-key | cli, preprocessed | 2033x765 | 1298 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| photo mild | D-personal-weeks-key | wasm, preprocessed | 2033x765 | 1341 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| photo moderate | D-personal-weeks-key | cli, no preprocessing | 2070x842 | 349 | NOT FOUND | 28/0 | 0/28 (0.0%) | 0/18 | **0** | 0 | no |
| photo moderate | D-personal-weeks-key | cli, preprocessed | 2070x842 | 1261 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| photo moderate | D-personal-weeks-key | wasm, preprocessed | 2070x842 | 1247 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| photo hard | D-personal-weeks-key | cli, no preprocessing | 2106x915 | 229 | NOT FOUND | 28/0 | 0/28 (0.0%) | 0/18 | **0** | 0 | no |
| photo hard | D-personal-weeks-key | cli, preprocessed | 2106x915 | 1322 | found | 28/28 | 26/28 (92.9%) | 17/18 | **0** | 2 | no |
| photo hard | D-personal-weeks-key | wasm, preprocessed | 2106x915 | 1192 | found | 28/28 | 26/28 (92.9%) | 17/18 | **0** | 2 | no |
| pdf text | D-personal-weeks-key | pdf.js text layer (no OCR) | A4 | 31 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |
| pdf scan | D-personal-weeks-key | pdf.js render x3 + preprocessed cli | A4-wide | 1952 | found | 28/28 | 28/28 (100.0%) | 18/18 | **0** | 0 | no |

Per-field precision / recall:

| Suite | Format | Pipeline | date P / R | kind P / R | code P / R | start P / R | end P / R |
|---|---|---|---|---|---|---|---|
| screen 1x | A-grid-two-week | cli, no preprocessing | 100.0% / 92.9% | 100.0% / 100.0% | 100.0% / 92.9% | 100.0% / 88.9% | 100.0% / 88.9% |
| screen 1x | A-grid-two-week | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | A-grid-two-week | wasm, no preprocessing | 100.0% / 92.9% | 100.0% / 100.0% | 100.0% / 92.9% | 100.0% / 88.9% | 100.0% / 88.9% |
| screen 1x | A-grid-two-week | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo mild | A-grid-two-week | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo mild | A-grid-two-week | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo mild | A-grid-two-week | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo moderate | A-grid-two-week | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo moderate | A-grid-two-week | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo moderate | A-grid-two-week | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo hard | A-grid-two-week | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo hard | A-grid-two-week | cli, preprocessed | 100.0% / 85.7% | 100.0% / 92.9% | 100.0% / 92.9% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo hard | A-grid-two-week | wasm, preprocessed | 100.0% / 85.7% | 100.0% / 92.9% | 100.0% / 92.9% | 100.0% / 100.0% | 100.0% / 100.0% |
| pdf text | A-grid-two-week | pdf.js text layer (no OCR) | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 85.7% | 100.0% / 77.8% | 100.0% / 77.8% |
| pdf scan | A-grid-two-week | pdf.js render x3 + preprocessed cli | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | B-weekly-blocks-rollover | cli, no preprocessing | 100.0% / 95.2% | 100.0% / 95.2% | 100.0% / 90.5% | 100.0% / 84.6% | 100.0% / 84.6% |
| screen 1x | B-weekly-blocks-rollover | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | B-weekly-blocks-rollover | wasm, no preprocessing | 100.0% / 90.5% | 100.0% / 81.0% | 100.0% / 81.0% | 100.0% / 69.2% | 100.0% / 69.2% |
| screen 1x | B-weekly-blocks-rollover | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo mild | B-weekly-blocks-rollover | cli, no preprocessing | 100.0% / 52.4% | 100.0% / 52.4% | 100.0% / 47.6% | 100.0% / 53.8% | 100.0% / 53.8% |
| photo mild | B-weekly-blocks-rollover | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo mild | B-weekly-blocks-rollover | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo moderate | B-weekly-blocks-rollover | cli, no preprocessing | 100.0% / 4.8% | 100.0% / 4.8% | 100.0% / 4.8% | 100.0% / 7.7% | 100.0% / 7.7% |
| photo moderate | B-weekly-blocks-rollover | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo moderate | B-weekly-blocks-rollover | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 95.2% | 100.0% / 95.2% | 100.0% / 92.3% | 100.0% / 92.3% |
| photo hard | B-weekly-blocks-rollover | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo hard | B-weekly-blocks-rollover | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo hard | B-weekly-blocks-rollover | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| pdf text | B-weekly-blocks-rollover | pdf.js text layer (no OCR) | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| pdf scan | B-weekly-blocks-rollover | pdf.js render x3 + preprocessed cli | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | C-dense-compact-times | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| screen 1x | C-dense-compact-times | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | C-dense-compact-times | wasm, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| screen 1x | C-dense-compact-times | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo mild | C-dense-compact-times | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo mild | C-dense-compact-times | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo mild | C-dense-compact-times | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo moderate | C-dense-compact-times | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo moderate | C-dense-compact-times | cli, preprocessed | 100.0% / 100.0% | 100.0% / 92.9% | 100.0% / 92.9% | 100.0% / 87.5% | 100.0% / 87.5% |
| photo moderate | C-dense-compact-times | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 92.9% | 100.0% / 92.9% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo hard | C-dense-compact-times | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo hard | C-dense-compact-times | cli, preprocessed | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo hard | C-dense-compact-times | wasm, preprocessed | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| pdf text | C-dense-compact-times | pdf.js text layer (no OCR) | 100.0% / 100.0% | 100.0% / 57.1% | 100.0% / 57.1% | 100.0% / 25.0% | 100.0% / 25.0% |
| pdf scan | C-dense-compact-times | pdf.js render x3 + preprocessed cli | 100.0% / 100.0% | 100.0% / 92.9% | 100.0% / 92.9% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | D-personal-weeks-key | cli, no preprocessing | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | D-personal-weeks-key | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | D-personal-weeks-key | wasm, no preprocessing | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| screen 1x | D-personal-weeks-key | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo mild | D-personal-weeks-key | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo mild | D-personal-weeks-key | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo mild | D-personal-weeks-key | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo moderate | D-personal-weeks-key | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo moderate | D-personal-weeks-key | cli, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo moderate | D-personal-weeks-key | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| photo hard | D-personal-weeks-key | cli, no preprocessing | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| photo hard | D-personal-weeks-key | cli, preprocessed | 100.0% / 100.0% | 100.0% / 96.4% | 100.0% / 92.9% | 100.0% / 94.4% | 100.0% / 94.4% |
| photo hard | D-personal-weeks-key | wasm, preprocessed | 100.0% / 100.0% | 100.0% / 96.4% | 100.0% / 92.9% | 100.0% / 94.4% | 100.0% / 94.4% |
| pdf text | D-personal-weeks-key | pdf.js text layer (no OCR) | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| pdf scan | D-personal-weeks-key | pdf.js render x3 + preprocessed cli | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |

## What changed since sprint 1 and why
1. **Image pipeline.** Without it, a 2.5 degree rotation was enough to merge rows (sprint-1 layout); one pilot run produced 62 wrong values (rows mixed, a misread "2" turning the rota into November). Fixes, each with a regression test: word-box levelling, geometry-bounded header dates, no month guess without printed weekdays, the row-coherence guard, and distrust of a code next to unrecognised text.
2. **Rule removal** made Tesseract read preprocessed tables row by row (PSM 6); with the grid lines left in, it read columns.
3. **The binary second pass** (Sauvola, larger text) never beat the grey reading in a full run, so it is off by default (`BINARY_PASS` remains available).

## Not measured
Real photos and real employer layouts; handwriting; folded, curled or glossy paper; very low light; photos rotated by 90 or 180 degrees (EXIF orientation is applied by the decoder, but an unrotated sideways photo is not detected); the native recognisers; phones (time and memory); languages other than English.
