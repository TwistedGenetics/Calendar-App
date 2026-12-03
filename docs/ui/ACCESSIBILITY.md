# Accessibility and cross-browser testing (ISS-061)

Stream A, sprint 4. No new dependencies: the checks run on Playwright (already present) and on raw WebDriver over `fetch`.

## Commands
| Command | What it runs |
| --- | --- |
| `node apps/ui/scripts/e2e.mjs` | Functional checks, visual regression and the accessibility suite on Chromium (the baseline renderer). Report: `apps/ui/test-results/a11y-report.json`. |
| `node apps/ui/scripts/e2e.mjs --browser webkit` | The same functional and accessibility checks on Playwright WebKit, without visual comparison (the approved screens were rendered by Chromium). Exit 2, with the install command, when WebKit isn't installed (`npx playwright install --with-deps webkit`). |
| `node apps/ui/scripts/e2e.mjs --no-a11y` | Skips the accessibility suite. |
| `node apps/ui/scripts/safari-smoke.mjs --driver http://127.0.0.1:4444` | Real Safari through `safaridriver -p 4444` (macOS). Steps: month, week, day and agenda; open an event; sample rota read, import and undo; Day, Night and System themes; reload. Any page error, unhandled rejection, `console.error` or CSP violation fails it. Report: `apps/ui/test-results/safari-smoke.json`. |

## What the suite checks
At every approved-screen capture, after the screenshot so no pixel can change:
- **Names:** every interactive role has an accessible name (Playwright aria snapshot). When one doesn't, a DOM pass gives its selector.
- **Structure:** one `main` landmark, an `h1` outside dialogs, no skipped heading levels.
- **Reduced motion:** with `prefers-reduced-motion: reduce`, no animation, transition or smooth scrolling over 20 ms.
- **Contrast (WCAG 2.2 AA, 1.4.3):** every visible text node, from computed styles, against 4.5:1, or 3:1 for large text (24 px, or 18.66 px bold). Alpha and opacity are composited, and a gradient counts at its worst colour stop. Exempt: disabled controls, hidden or screen-reader-only text, text inside SVG pictures (the synthetic rota "photos") and content behind an open modal dialog. Each finding carries its selector, both colours, and a second opinion from the screenshot pixels.

In dedicated sections:
- **Keyboard:**
  - the skip link is shown when focused and moves focus to the main area;
  - New Event, the event dialog, and the Rota Import sample (read, import, undo) work by keyboard alone;
  - every focus stop draws a visible indicator.
- **Dialogs:** focus moves in, Tab stays inside (no escape and no trap: Escape closes), and focus returns to the opener. This covers the event sheet and the mobile menu.
- **Reflow:** text at 200 % at 390 px on eight mobile screens, with no sideways scrolling. The page is measured against the 390 px device width, because with mobile emulation an overflowing page widens the layout viewport (`innerWidth` grows with it). Since the follow-up (ISS-064), a main area that scrolls sideways *inside itself* (any `overflow-x: auto|scroll` element wider than its box) counts as sideways scrolling too. The outermost overflowing elements and the scrolling areas are reported with selectors.
- **Self-test:** a page with a planted defect of each kind proves the checks fail when they should.

## Findings (sprint 4, Chromium 158, all 60 approved screens plus 7 proposed states)
| Finding | Status |
| --- | --- |
| "Skip to main content" was focusable but stayed clipped to 1 px when focused (WCAG 2.4.7, 2.4.1). | **Fixed** (`6dc917c`): drawn as an outline button only while focused, and moves focus without changing the hash route. New state proposed: `desktop-dark-20-skip-link`. |
| The mobile menu (`role=dialog`, `aria-modal`) let Tab leave it, and didn't return focus to Menu on close (WCAG 2.4.3). | **Fixed** (`6dc917c`): Tab and Shift+Tab stay inside, and focus returns. No visual change. |
| Contrast: 3,608 text nodes on the 60 approved screens; 3,842 with the 7 proposed states. | **No failures.** No approved colour was changed; there are no known contrast findings. |
| Accessible names, landmarks and headings, reduced motion. | No failures on any screen. |
| Keyboard paths: 115 focus stops. | Every stop draws a visible indicator (after the skip-link fix). |
| **200 % text at 390 px: four screens scroll sideways** (sprint 4): Availability, Menu over the month, Review Shifts, Calendars. The stronger check found three more whose main area scrolled sideways inside itself: Month (573 px in 390), Import Rota (440), Settings (589). | **Fixed in the follow-up (ISS-064); `a11y-known.json` has no reflow entries.** All eight screens now fit at 200 % with no page or inner sideways scrolling. How, without touching the default size: one-column grids are `minmax(0, 1fr)` (no change while content fits); the tabs are a wrapping row of equal thirds; long labels and times may wrap; round buttons are `min(size, 100%)`; and container queries that only match at very large text (`max-width: 16rem`, about 150 % and up at phone width; Standard, Large and Extra large never match) keep the top bar's buttons at their standard size, put a review row's shift under its date, put a strip's name above its days, shorten weekday headers to one letter and wrap the Calendars cards' rows. The approved screens are unchanged (`visual.mjs --strict`: 60 match). Remaining at 200 %: calendar names in the mobile menu still end in an ellipsis (no scrolling; unchanged design). |
| **WebKit (Browsers run 46875108140 / 46879638219): `.brand-name` contrast 1.08:1 on Settings right after the theme test.** The text colour of the `.app` subtree was the previous theme's for about a second. | **Fixed at the cause (an app bug, not WebKit's):** the reduced-motion rule set `transition-duration: 0.01ms` on every element, and because `transition-property` defaults to `all`, every colour then transitioned on a theme switch; the computed value stays the old one until the next frame (Chromium for one frame, reproduced with `reducedMotion: 'reduce'`; headless WebKit about a second). Under reduced motion there are now no transitions at all (`0s`; the motion audit still passes). New checks, without waiting: the e2e (both engines) and the Safari smoke compare the computed colour of the wordmark and its parent with the theme's `--text` right after each theme change, and check the painted pixels. The check failed in Chromium before the fix. Threshold unchanged; nothing added to `a11y-known.json`. |
| **Real Safari 27.2: 4 CSP `style-src-attr` violations on Settings.** Raised at React's `createElement("select")` for the four `<select>` elements, empty sample, target the SELECT, which has no style attribute: WebKit bug 327212 (fixed upstream in 324283@main). | Known item in `safari-smoke.mjs` only, matched on all four facts (directive, `'inline'`, empty sample, a SELECT without its own style attribute), reported separately as "known WebKit bug 327212: N, from <select>"; every other violation fails, and a self-test proves an inline style set by the page still does. A self-check step says whether the browser still has the bug. The CSP and the native selects are unchanged. |

### Second follow-up (after Browsers run 46896041106)
- **Reflow covers every phone screen from first run on, in two fonts.** Added: welcome, connect (demo and household server), create account, set up your household, invite code, sign in (15 screens with the earlier eight). In Chromium the suite runs twice: with the app's font, and with a wider fallback forced (`DejaVu Sans`, checked to resolve and to be wider, or the run fails saying so) as the stand-in for WebKit and phones without Inter (ISS-054).
- **Found and fixed:** all six first-run and account screens scrolled sideways at 200 % (409 to 722 px in 390), and with the wider font the Settings "Simulate conflict" button ended at 403 px. On a phone, button, link and segmented labels now wrap inside their control; account cards and fields are `minmax(0, 1fr)`; an overlong word breaks; the welcome list is held to its column only at very large text (container query). `mobile-*-01-welcome` and `mobile-*-12-sign-in` are pixel-identical (0 px). Not changed: at 200 % the welcome and account app icon still shrinks away when the screen's content is taller than the screen (it shrinks at the standard size too, as approved; no scrolling involved).
- **WebKit "no console errors" failures were the test tool's:** Playwright's WebKit driver appends `<style>body {}</style>` for every screenshot (no option turns it off), and WebKit applies the page CSP to it. The wordmark's painted pixels are now read, in WebKit, from a second page of the same bundle served under `/__e2e-paint/`, whose CSP allows exactly that stylesheet by hash. The main pages stay strict; nothing was added to the expected errors.

### Inter shipped with the app (ISS-054, Beta 1)
- Inter 4.0 (SIL OFL 1.1) is in the bundle: eight subsetted OpenType faces in `dist/fonts/` with `fonts/OFL.txt`, declared by `@font-face` from the app's own origin, `font-display: block`. Details and hashes: `apps/ui/fonts/README.md`.
- Checks (e2e): every face is declared from the app's origin and loads from it; Chromium reports the app's files, not a system font, for sampled elements; every shipped face is used by some screen; and `--no-system-inter` runs the whole suite with a fontconfig that leaves the system's Inter out, where the 69 approved screens still match.
- On high-density screens text is drawn with `text-rendering: geometricPrecision` (standard density keeps `optimizeLegibility`; text inside SVG pictures keeps it too). That is what makes the app's own files reproduce the approved phone screens pixel for pixel.
- The wider-font reflow run stays (a device may still fall back for scripts the subset leaves out).

## Limits
- Computed-style contrast cannot see an element painted behind text that isn't one of its ancestors. The pixel second opinion is there to triage that if it ever reports a failure.
- WebKit has not been run here (it isn't installable on this machine). The WebKit CI job is its first run. Keyboard focus order may need adjusting there: Safari skips buttons on Tab unless "Press Tab to highlight each item" is set, while Playwright's WebKit build focuses them.
- Real Safari has not been run here. The WebDriver flow of `safari-smoke.mjs` was run against Chrome 158 through chromedriver 147 (`--browser-name chrome --chrome-binary /usr/bin/google-chrome`, chromedriver started with `--disable-build-check`): 11 passed, 0 failed (follow-up).
- Dates and times are printed from fixed patterns (`apps/ui/src/domain/dates.ts`), not the engine's Intl data, because WebKit on an older ICU printed "Sun, 3 Jan" where Chromium prints "Sun 3 Jan" (the WebKit "Find Next Slot" failure).
- Not covered: screen readers (VoiceOver, TalkBack), as ISS-009 says, and colour-blindness simulation.
