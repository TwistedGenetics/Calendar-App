# Rota import: synthetic OCR benchmark (Stream D)

**Scope of these numbers:** three synthetic, computer-rendered rota tables with fictional data, read by Tesseract 5.3.4 on a development machine. They say nothing about photos of paper rotas, real employer layouts, handwriting, glare, skew or other OCR engines. No accuracy claim is made beyond these measurements. The roadmap gate (accuracy and privacy review, owner testing real rotas locally) still applies.

Measured on branch `feature/rota-import` at commit `73c8550`, 1 December 2026.

## Method
1. **Formats** (`packages/rota-import/bench/formats.ts`). Each is one structured schedule for the user ("Sam") plus five fictional colleagues, rendered as an HTML table by `fixtures/builder.ts` (`renderHtml`).
   - **A grid, two weeks:** 7-20 Dec 2026, "December 2026" title, separate weekday line and day-number line, codes only except two inline time overrides that wrap onto two lines in their cells. Arial 15 px, grey borders.
   - **B weekly blocks across the year end:** 28 Dec 2026 - 17 Jan 2027, three blocks with "Mon 28/12" headers, week-commencing captions on weeks 1 and 3 only (week 2 continues from week 1), three inline overrides (one overnight 20:00-08:00), user's label "Sam Roberts". Verdana 14 px.
   - **C dense, compact times:** 14-27 Dec 2026, "14-Dec" headers, "14/12/2026 - 27/12/2026" title, every shift printed with compact times ("E 0700-1500"), zebra rows. Arial 12 px.
2. **Ground truth** is generated from the structured schedule and the template, never from the parser. A unit test (`tests/bench.test.ts`) checks that a perfect OCR document of each format scores 100%.
3. **Pipeline:** Playwright 1.63 + Chrome renders the table and takes an element screenshot (PNG held in memory, never written to disk) at device scale 1x and 2x. `TesseractCliOcrEngine` (stdin, TSV, 1 thread, `eng`) reads it with page segmentation modes (PSM) 3, 4 and 11. The OCR result goes through the same `extract()` path as an image upload. 18 runs in total.
4. **Metrics** (`bench/metrics.ts`), for the user's row only. Predictions are paired with truth by date (in time order within a date); drafts with an unknown date are aligned with otherwise unmatched truth entries in column order.
   - Per field (date, kind, code, start, end): precision = correct non-null values / all non-null values; recall = correct values / truth values. A null (unknown) value is a miss, not an error.
   - **Exact entries:** date, kind, code, start, end and overnight flag all correct.
   - **Exact date+time:** truth shifts with times whose date, start, end and overnight flag are all correct.
   - **Importable as-is:** exact and nothing left unresolved.
   - **Wrong values:** non-null values that are wrong. This is the dangerous error, because a confident wrong value can be approved by mistake.
   - **Other staff leaked:** whether any colleague's name appears anywhere in the DraftBatch.

## Reproduce
From the repository root (needs the `tesseract` binary and Playwright with Chrome; local only, no network):
```sh
node --import tsx packages/rota-import/bench/run.ts --scale 1,2 --psm 3,4,11
node --import tsx packages/rota-import/bench/run.ts --json    # machine-readable
```
Wall time for the 18 runs was 11.6 s on the shared 2-CPU machine.

## Results

| Format | Scale | PSM | Image px | OCR ms | Person row | Entries truth/pred | Exact entries | Exact date+time (shifts) | Importable as-is | Wrong values | Unresolved | Other staff leaked |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A-grid-two-week | 1x | 3 | 2196x362 | 419 | found | 14/14 | 12/14 (85.7%) | 7/9 (77.8%) | 12 | 0 | 2 | no |
| A-grid-two-week | 1x | 4 | 2196x362 | 464 | found | 14/14 | 12/14 (85.7%) | 7/9 (77.8%) | 12 | 0 | 2 | no |
| A-grid-two-week | 1x | 11 | 2196x362 | 321 | found | 14/8 | 7/14 (50.0%) | 2/9 (22.2%) | 7 | 0 | 1 | no |
| A-grid-two-week | 2x | 3 | 4392x724 | 601 | found | 14/14 | 14/14 (100.0%) | 9/9 (100.0%) | 14 | 0 | 0 | no |
| A-grid-two-week | 2x | 4 | 4392x724 | 407 | found | 14/14 | 14/14 (100.0%) | 9/9 (100.0%) | 14 | 0 | 0 | no |
| A-grid-two-week | 2x | 11 | 4392x724 | 387 | found | 14/8 | 8/14 (57.1%) | 3/9 (33.3%) | 8 | 0 | 0 | no |
| B-weekly-blocks-rollover | 1x | 3 | 1146x837 | 691 | found | 21/20 | 17/21 (81.0%) | 9/13 (69.2%) | 17 | 0 | 3 | no |
| B-weekly-blocks-rollover | 1x | 4 | 1146x837 | 515 | found | 21/20 | 19/21 (90.5%) | 11/13 (84.6%) | 19 | 0 | 1 | no |
| B-weekly-blocks-rollover | 1x | 11 | 1146x837 | 470 | found | 21/21 | 19/21 (90.5%) | 11/13 (84.6%) | 19 | 0 | 2 | no |
| B-weekly-blocks-rollover | 2x | 3 | 2292x1674 | 949 | found | 21/21 | 21/21 (100.0%) | 13/13 (100.0%) | 21 | 0 | 0 | no |
| B-weekly-blocks-rollover | 2x | 4 | 2292x1674 | 622 | found | 21/21 | 21/21 (100.0%) | 13/13 (100.0%) | 21 | 0 | 0 | no |
| B-weekly-blocks-rollover | 2x | 11 | 2292x1674 | 750 | found | 21/21 | 21/21 (100.0%) | 13/13 (100.0%) | 21 | 0 | 0 | no |
| C-dense-compact-times | 1x | 3 | 1762x280 | 398 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 (0.0%) | 0 | 0 | 0 | no |
| C-dense-compact-times | 1x | 4 | 1762x280 | 263 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 (0.0%) | 0 | 0 | 0 | no |
| C-dense-compact-times | 1x | 11 | 1762x280 | 257 | NOT FOUND | 14/0 | 0/14 (0.0%) | 0/8 (0.0%) | 0 | 0 | 0 | no |
| C-dense-compact-times | 2x | 3 | 3524x560 | 549 | found | 14/14 | 14/14 (100.0%) | 8/8 (100.0%) | 14 | 0 | 0 | no |
| C-dense-compact-times | 2x | 4 | 3524x560 | 448 | found | 14/14 | 14/14 (100.0%) | 8/8 (100.0%) | 14 | 0 | 0 | no |
| C-dense-compact-times | 2x | 11 | 3524x560 | 417 | found | 14/14 | 14/14 (100.0%) | 8/8 (100.0%) | 14 | 0 | 0 | no |

Per-field precision / recall:

| Format | Scale | PSM | date P / R | kind P / R | code P / R | start P / R | end P / R |
|---|---|---|---|---|---|---|---|
| A-grid-two-week | 1x | 3 | 100.0% / 92.9% | 100.0% / 92.9% | 100.0% / 92.9% | 100.0% / 88.9% | 100.0% / 88.9% |
| A-grid-two-week | 1x | 4 | 100.0% / 92.9% | 100.0% / 100.0% | 100.0% / 92.9% | 100.0% / 88.9% | 100.0% / 88.9% |
| A-grid-two-week | 1x | 11 | 100.0% / 57.1% | 100.0% / 57.1% | 100.0% / 50.0% | 100.0% / 22.2% | 100.0% / 22.2% |
| A-grid-two-week | 2x | 3 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| A-grid-two-week | 2x | 4 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| A-grid-two-week | 2x | 11 | 100.0% / 57.1% | 100.0% / 57.1% | 100.0% / 57.1% | 100.0% / 33.3% | 100.0% / 33.3% |
| B-weekly-blocks-rollover | 1x | 3 | 100.0% / 95.2% | 100.0% / 85.7% | 100.0% / 81.0% | 100.0% / 69.2% | 100.0% / 69.2% |
| B-weekly-blocks-rollover | 1x | 4 | 100.0% / 95.2% | 100.0% / 95.2% | 100.0% / 90.5% | 100.0% / 84.6% | 100.0% / 84.6% |
| B-weekly-blocks-rollover | 1x | 11 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 95.2% | 100.0% / 84.6% | 100.0% / 84.6% |
| B-weekly-blocks-rollover | 2x | 3 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| B-weekly-blocks-rollover | 2x | 4 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| B-weekly-blocks-rollover | 2x | 11 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| C-dense-compact-times | 1x | 3 | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| C-dense-compact-times | 1x | 4 | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| C-dense-compact-times | 1x | 11 | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% | n/a / 0.0% |
| C-dense-compact-times | 2x | 3 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| C-dense-compact-times | 2x | 4 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| C-dense-compact-times | 2x | 11 | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |

Warnings raised: A 1x: `ambiguous_date` (the "11" header was read as "1", so that column's date was left unknown); B: `year_rollover` in every run; C 1x: `person_not_found`; some runs also raised `unknown_code` and `low_confidence`.

## What the numbers show
- **No wrong values in any of the 18 runs.** Every value that was not read reliably was left unknown, so it blocks import until the user answers. Precision was 100% wherever anything was predicted. No colleague's name reached any DraftBatch.
- **Resolution matters most.** At 2x, PSM 3 and 4 gave 100% exact entries on all three formats (49/49 entries). At 1x the same formats lost single-letter codes, a header digit ("11" read as "1") and wrapped override cells.
- **PSM 11 (sparse text) drops isolated single letters** (E, L, N) on the code-only grid (A: 50% and 57% exact). PSM 4 was best or joint best at 1x, so it is now the engine default.
- **Small text at 1x failed safely.** C at 12 px and 1x: OCR read "SAM R." as "SAM." with the initial lost, so no row was chosen. The user gets "Your row was not found" rather than another person's shifts.

## Problems found and fixed using the benchmark
The pilot runs, before commit `f393da2`, exposed problems that the unit fixtures had missed. Each is fixed and covered by a regression test in `tests/layout.test.ts`:
1. **Confidently wrong month.** In A at 1x with PSM 3, "11" was read as "1". That looked like a month wrap, and the old title-month rule put all 14 entries in November, giving 55 wrong values. The title month is now chosen by scoring both readings over the whole sequence.
2. The weekday line sat 2.7 text heights above the day numbers at 1x, beyond the old 2.5-height merge limit, so weekdays were not used as a check. The limit is now 4 heights.
3. "SAM R." was read as "SAMR,." and not matched. A matching tier that ignores spaces was added.
4. The renderer let wide tables be squeezed by the viewport, which made cells overflow. This was unrealistic, so the screenshot is now cropped to the table at its natural width. Only the harness changed.

## Not measured
Photos (perspective, blur, lighting, paper texture), PDFs (not supported in v0.1), handwriting, merged cells spanning several days, other languages and other OCR engines (Phase 4 on-device engine), as well as running time on phones.
