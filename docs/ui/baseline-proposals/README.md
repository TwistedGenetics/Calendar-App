# Baseline proposals (Stream A, sprint 2)

Proposed replacements and additions for `docs/design/approved/` (lead-owned). Rendered by `node apps/ui/scripts/e2e.mjs --screenshots` under the same conditions as the approved set (clock frozen at Tue 1 Dec 2026 10:30 Europe/London, desktop 1440 x 900, mobile 390 x 844 @2x). Until promoted, the visual regression check reports these screens as `proposal` (see docs/ui/VISUAL-REGRESSION.md); every other approved screen still matches.

No significant design change: the 43 unchanged approved screens, including Review Shifts (desktop 10, mobile 05, Day and Night), render as approved. Changes are wording that had become untrue, the requested theme labels, one capture artifact, and new account screens in the existing visual language.

| Screen | Kind | Reason | SHA-256 |
| --- | --- | --- | --- |
| `desktop-dark-09-rota-upload.png` | replaces approved | Rota upload: "Prototype: recognition is simulated" notice and "Processing: On this device (simulated)" are no longer true; now "Sample only" wording (real pipeline, no on-device OCR engine in this runtime). | `cfed6ca139bfedec…` |
| `desktop-dark-11-rota-review-blocked.png` | replaces approved | Sam's review now comes from the real rota-import pipeline: the smudged-code note is the recogniser's ("Hard to read (70% confidence)…") and its warnings (year rollover, unmatched entry) are listed under the evidence; the approved capture also had a partly painted toast ("…ck as it was."). | `109568c218f5b1ef…` |
| `desktop-dark-14-settings.png` | replaces approved | Theme labels System / Day / Night (were System / Light / Dark) and the description "choose Day or Night". | `f9368aa5ddf8b7d6…` |
| `desktop-dark-16-conflict.png` | replaces approved | Dialog unchanged; the Settings page behind the scrim now has the "Account and household" group and the corrected "About" text (no longer a mock repository). | `88db4d42f84ff373…` |
| `desktop-dark-17-sign-in.png` | new | New screen: Sign in (Demo on this device) with the synthetic demo accounts, welcome visual language, Night. | `4ace56362ca023bb…` |
| `desktop-dark-18-household.png` | new | New screen: Set up your household (create a household or join your partner with an invite code), Night. | `ac4a68655eadd3d1…` |
| `desktop-light-09-rota-upload.png` | replaces approved | Same as desktop-dark-09 (Day theme). | `3b0781baba3c559a…` |
| `desktop-light-11-rota-review-blocked.png` | replaces approved | Same as desktop-dark-11 (Day theme). | `9193f02ef8ef4710…` |
| `desktop-light-12-calendars.png` | replaces approved | No UI change: the approved capture contained a partly painted toast ("Import undone…"); the deterministic capture renders it without the toast. | `42c4938fc2f78d9e…` |
| `desktop-light-14-settings.png` | replaces approved | Same as desktop-dark-14 (Day theme). | `bbbbe187f9638143…` |
| `desktop-light-17-sign-in.png` | new | New screen: Sign in, Day. | `7cab0624adb3f9e3…` |
| `mobile-dark-11-settings.png` | replaces approved | Theme labels System / Day / Night (were Auto / Light / Dark); the three segments share the row equally so "System" fits. | `23efc7e7e465e9eb…` |
| `mobile-dark-12-sign-in.png` | new | New screen: mobile Sign in, reached from the welcome screen's "Sign in or Create Account", Night. | `d2fbb40c1853d8fa…` |
| `mobile-light-11-settings.png` | replaces approved | Same as mobile-dark-11 (Day theme). | `a6b78840c9de39f1…` |
| `mobile-light-12-sign-in.png` | new | New screen: mobile Sign in, Day. | `f9e2853e7254e919…` |

To promote: copy the PNGs into `docs/design/approved/`, add or update their `MANIFEST.json` entries (full SHA-256: `sha256sum docs/ui/baseline-proposals/*.png`), then delete them here.
