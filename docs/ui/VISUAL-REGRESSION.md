# Visual regression against the approved baseline

The product owner approved the Day and Night designs on 2 December 2026 (docs/DESIGN.md, "Approved visual baseline"). Every approved screen in `docs/design/approved/` is re-rendered and compared on each end-to-end run.

## Commands (from the repository root, after `node apps/ui/scripts/build.mjs`)
| Command | What it does |
| --- | --- |
| `node apps/ui/scripts/e2e.mjs` | Interaction checks **and** one `visual: <screen>` check per approved screen |
| `node apps/ui/scripts/visual.mjs` | Same run, then a per-screen table; exit code 1 if any screen differs |
| `node apps/ui/scripts/visual.mjs --strict` | Pending baseline proposals also count as failures |
| `node apps/ui/scripts/visual.mjs --compare docs/ui/screenshots` | No browser: compares a folder of PNGs with the baseline |
| `node apps/ui/scripts/e2e.mjs --no-visual` | Interaction checks only |

Output: `apps/ui/test-results/visual-report.json`; for each failing screen `apps/ui/test-results/visual/<screen>.actual.png` and `<screen>.diff.png` (the baseline dimmed, differing pixels magenta). `test-results/` is git-ignored.

## How screens are rendered
- The same Playwright steps as the end-to-end checks capture each screen (several approved screens show state reached by earlier steps, such as an added event or an open dialog).
- Deterministic: clock frozen at Tue 1 Dec 2026 10:30 Europe/London, locale en-GB, reduced motion, desktop 1440 x 900 @1x, mobile 390 x 844 @2x, tablet 1024 x 768, strict CSP.
- Transient toasts are hidden through the CSSOM; a MutationObserver also hides any toast that appears during the capture (before this, two screens raced a late toast).

## Thresholds (scripts/visual-lib.mjs)
- **Per pixel:** a pixel differs when any of R, G, B or A differs by more than **24** of 255. This absorbs anti-aliasing and sub-pixel text noise (observed maximum between identical builds: 22). Real colour changes are larger: the closest pair of theme surfaces differs by more than this.
- **Per screen:** passes when at most **0.02%** of pixels differ (259 px at desktop, 263 px at mobile @2x, 157 px at tablet) and the sizes are identical. One changed word of body text differs by several hundred pixels, so wording changes fail.

## Intended changes
A screen that changes on purpose gets a proposed baseline in `docs/ui/baseline-proposals/<screen>.png` with its reason in `docs/ui/baseline-proposals/README.md`. Until the lead promotes it into `docs/design/approved/`, the check reports the screen as `proposal` (passes, listed separately; fails with `--strict`).

## Implementation
`scripts/visual-lib.mjs` decodes and encodes PNG with `node:zlib` (no third-party dependency) and compares pixels in plain JavaScript; unit tests in `apps/ui/tests/unit/visual.test.ts`.
