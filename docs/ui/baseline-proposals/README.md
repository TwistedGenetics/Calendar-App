# Baseline proposals (Stream A, sprint 4 and follow-up)

Proposed additions to `docs/design/approved/` (lead-owned), rendered by `node apps/ui/scripts/e2e.mjs` under the baseline's conditions: Chrome for Testing 158.0.8127.88, fonts-inter 4.0, clock frozen at Tue 1 Dec 2026 10:30 Europe/London, desktop 1440 x 900 @1x, strict CSP.

**All are new screen states, not changes to approved screens.** The 60 approved screens still match (`visual.mjs --strict`: 60 match; these nine are the only proposals). Every one uses existing components only, and each passes the new accessibility audits (names, landmarks and headings, reduced motion, AA contrast).

| Screen | Source (e2e check) | Reason | SHA-256 |
| --- | --- | --- | --- |
| `desktop-dark-20-skip-link.png` | "[keyboard] the first Tab shows "Skip to main content"…" (main build) | ISS-061 accessibility fix (WCAG 2.4.7). The skip link was focusable but stayed clipped to 1 px when focused. It now appears top left, in the outline button style, only while it has keyboard focus. Night only: Day has no keyboard section. | `b5cd01b893dd7e717fb53ee56cac58eb2f22b7827a482d659fec5410fdb14a2c` |
| `desktop-dark-21-server-sign-in.png` | "[states dark] a household server on protected storage offers "Stay signed in"…" (test build `tests/e2e/states-entry.tsx`: platform storage protection `os`, server sessions resumable) | ISS-058 / ADR-020. Household-server sign-in with the opt-in "Stay signed in on this device" switch (the editor's switch style; off by default) and its hint. Offered only when storage is protected; never in the demo, so the approved demo sign-in (`desktop-*-17-sign-in`) is unchanged. | `afced50ae376a2cf697e6852ead4f6413f1516efa4520485593eb475f8da1b4c` |
| `desktop-light-21-server-sign-in.png` | Same, Day | Same (Day). | `d82c8e5925b108dca90fc97ad37e37792efce7cd641879646245cf11d153fbd6` |
| `desktop-dark-22-session-ended.png` | "[states dark] an ended session opens Sign in…" (test build; the state is dispatched, as a real expiry would set it) | ISS-058. Sign-in after the session ended under this account, with the existing alert banner: "Your session on this device has ended. Sign in again as Jamie to carry on. 1 change waiting on this device is kept and will sync after you sign in." It is rendered on the demo connection, so the demo accounts card shows below it; on a household server that card is absent. | `7f06529a9b11097e9711bd01046342343ae7f6945b92d91367813556084c2e3d` |
| `desktop-light-22-session-ended.png` | Same, Day | Same (Day). | `043390a0863ed1c866e40c77ebdaf4055fa45e70b6f7c9441ff6258c0bb2b157` |
| `desktop-dark-23-editor-leave.png` | "[states dark] the editor offers Work or Leave…" | ISS-049 / ISS-060. New event on the user's own work calendar: "Type" Work / Leave (existing segmented control) and, for all-day leave only, the explicit "This leave replaces my shifts on these days" switch (off by default) with its hint. There is no approved editor screen; Family events look as before. | `5722e4a942ca441aa223b3f88a25021b351adb6460f6ed6147c45d70ad908436` |
| `desktop-light-23-editor-leave.png` | Same, Day | Same (Day). | `a5933687c12e44b49e48d1a5de40427d3d7ffce9eb865becf835df16daa27fbd` |
| `desktop-dark-24-rota-review-leave.png` | "[dark] review (as Sam): the leave day asks whether it replaces the shifts that day, No by default" (main build, Sam's sample rota) | rota-004 / ISS-060, follow-up item 5. On an all-day leave row the review asks "Does this leave replace your shifts that day?" with the review's existing Keep/Remove decision buttons, here No / Yes (No pressed by default; only Yes sends `leaveCoversWork` in the import's one batch). The approved `desktop-*-11-rota-review-blocked` is unchanged: the leave row (Thu 7 Jan) is below its viewport. | `c9665749aba5aac35257dd5b450f446e36d8666dd96b8628101fd1571f71b919` |
| `desktop-light-24-rota-review-leave.png` | Same, Day | Same (Day). | `2bbd949005e6db46360d39b846fb2d5a59126d6b4bbecf76c1022c05370502ce` |

Copy-only states without a screenshot (existing elements, not on any approved screen):
- Restore conflict wording in the conflict panel ("You restored "X" on this device, but Sam deleted it again…").
- Retention messages: toasts, and "too old to undo" in Recent imports.
- An offline restore toast ("Restored "X" on this device. It syncs when you're back online.").
- OCR messages "too small to read" and "isn't an image this device can read".
- Rota review: "Your calendar already counts this leave as replacing your shifts that day." (leave already confirmed in the editor), and the summary sentence "1 leave day will replace your shifts."
- Sign in after this member was removed from the household (C's membership_revoked wipe), in the `desktop-*-22-session-ended` banner: "Sam, you're no longer in this household: you left it on another device, or your partner removed you. This device's copy of its calendars was removed. Sign in to create or join a household."
- Rota import done card: "…you can undo it in one step until 10:30 on Thursday 31 December." (from rota-import's `undoAvailableUntil()`).

To promote: copy the PNGs into `docs/design/approved/`, add their `MANIFEST.json` entries (full SHA-256 above), record the revision (source and reason, ADR-017 as amended), then delete them here.
