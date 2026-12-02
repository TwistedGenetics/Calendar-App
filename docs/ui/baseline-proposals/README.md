# Baseline proposals (Stream A, sprint 3)

Proposed additions to `docs/design/approved/` (lead-owned). Rendered by the end-to-end run (`node apps/ui/scripts/e2e.mjs`, captures in `apps/ui/test-results/visual/*.actual.png`) under the same conditions as the approved set: Chrome for Testing 158.0.8127.88 with the system Inter 4.0 fonts, clock frozen at Tue 1 Dec 2026 10:30 Europe/London, desktop 1440 x 900 @1x, strict CSP. Until promoted, the visual check reports them as `proposal` (they fail `--strict`, as intended for unpromoted proposals).

**These are new screen states, not changes to approved screens.** All 58 approved screens still render as approved (`node apps/ui/scripts/visual.mjs --strict`: 58 match). No approved screen is replaced.

| Screen | Kind | Source | Reason | SHA-256 |
| --- | --- | --- | --- | --- |
| `desktop-dark-19-rota-reading.png` | new screen state | e2e section "Rota Import with an on-device OCR engine", check "reading shows real progress…", on the **test build** with a fake engine held mid-read (`apps/ui/tests/e2e/fake-ocr.ts`; never in `dist/`) | ISS-028 / ADR-014: Rota Import while an on-device engine is reading a photo. Existing components only: the processing card and step list (first step stays active until the text has actually been read), the existing "Stays on this device" badge (as on Review Shifts), a hint line ("Reading the text on this device. Nothing is uploaded."), an outline **Cancel** button, and the existing source preview. Night. | `8dd039ce21f05b4f9eb604e49892810a69d08e56f8538527354fe7f7eec5d0df` |
| `desktop-light-19-rota-reading.png` | new screen state | Same, Day theme | Same as above (Day). | `10d2e1b799e1de4ad5217b42d3c28b9b6d84be585f0d8a6da8c4258f0987e588` |

Copy-only states that have no screenshot here because no approved screen shows them and they reuse existing elements unchanged:
- Rota Import upload screen messages after a failed or cancelled read (the existing `.rota-error` line; "Reading stopped. Nothing was saved." uses the same line as a polite status).
- Sync badge "Can’t reach server" (existing warning badge) in household-server mode only; the demo still says "Offline" (approved `desktop-dark-15-sync-offline`).
- Account forms: connection messages in the existing alert banner (ISS-032).

To promote: copy the PNGs into `docs/design/approved/`, add their `MANIFEST.json` entries (full SHA-256 above), record the revision (source and reason, ADR-017 as amended), then delete them here.
