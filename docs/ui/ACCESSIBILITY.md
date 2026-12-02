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
- **Reflow:** text at 200 % at 390 px on eight mobile screens, with no sideways scrolling. The page is measured against the 390 px device width, because with mobile emulation an overflowing page widens the layout viewport (`innerWidth` grows with it). The outermost overflowing elements are reported with selectors.
- **Self-test:** a page with a planted defect of each kind proves the checks fail when they should.

## Findings (sprint 4, Chromium 158, all 60 approved screens plus 7 proposed states)
| Finding | Status |
| --- | --- |
| "Skip to main content" was focusable but stayed clipped to 1 px when focused (WCAG 2.4.7, 2.4.1). | **Fixed** (`6dc917c`): drawn as an outline button only while focused, and moves focus without changing the hash route. New state proposed: `desktop-dark-20-skip-link`. |
| The mobile menu (`role=dialog`, `aria-modal`) let Tab leave it, and didn't return focus to Menu on close (WCAG 2.4.3). | **Fixed** (`6dc917c`): Tab and Shift+Tab stay inside, and focus returns. No visual change. |
| Contrast: 3,608 text nodes on the 60 approved screens; 3,842 with the 7 proposed states. | **No failures.** No approved colour was changed; there are no known contrast findings. |
| Accessible names, landmarks and headings, reduced motion. | No failures on any screen. |
| Keyboard paths: 115 focus stops. | Every stop draws a visible indicator (after the skip-link fix). |
| **200 % text at 390 px: four screens scroll sideways.** Availability (413 px: `div.m-topbar`, `div.segmented.m-tabs`); Menu over the month (413 px: same top bar and tabs); Review Shifts (421 px: `p.rv-intro`, `div.rv-sheet`); Calendars (2 px over: `div.cal-cards > section.card`). Month, Agenda, Import Rota and Settings reflow. | **Reported, not fixed** (WCAG 1.4.10 / 1.4.4). Fixing them needs layout changes on approved mobile screens: tabs and top bar that wrap, and a review sheet that shrinks. Listed in `apps/ui/scripts/a11y-known.json` with these reasons, so a *new* overflow still fails. |

## Limits
- Computed-style contrast cannot see an element painted behind text that isn't one of its ancestors. The pixel second opinion is there to triage that if it ever reports a failure.
- WebKit has not been run here (it isn't installable on this machine). The WebKit CI job is its first run. Keyboard focus order may need adjusting there: Safari skips buttons on Tab unless "Press Tab to highlight each item" is set, while Playwright's WebKit build focuses them.
- Real Safari has not been run here. The WebDriver flow of `safari-smoke.mjs` was run against Chrome 158 through chromedriver 147 (`--browser-name chrome --chrome-binary /usr/bin/google-chrome`, chromedriver started with `--disable-build-check`): 9 passed, 0 failed.
- Not covered: screen readers (VoiceOver, TalkBack), as ISS-009 says, and colour-blindness simulation.
