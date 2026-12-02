# Proposal: self-host Inter 4.0 (ISS-011) — evaluation only, not adopted

Stream A, sprint 3, 2 December 2026. **Status: proposal for the lead and the product owner. Nothing here is in `feature/ui`.** The prototype lives on a local branch, `proto/iss-011-inter-webfont` (`ec5105e`), which is not handed back.

## The problem
The approved Day and Night baseline (`docs/design/approved/`, 58 screens) was rendered in Chrome for Testing 158.0.8127.88 with Ubuntu `fonts-inter` 4.0+ds-1 installed as **system** fonts (static OTF instances of Inter and Inter Display). The stylesheet asks for `'Inter'` / `'Inter Display'` and falls back to `-apple-system`, SF Pro, Segoe UI, Roboto and `system-ui`. iPhones, Android phones and most Macs do not have Inter installed, so they show SF Pro or Roboto: different glyph shapes, widths and line breaks from the approved look.

Measured here: the same build with system Inter hidden from Chrome (fontconfig `rejectfont`, so Chrome falls back to DejaVu Sans on this machine) differs from **all 58** approved screens, by a median of **4.47 %** of pixels (worst 21.4 %, `mobile-*-10-calendars`). The fallback on a phone would be SF Pro or Roboto rather than DejaVu, but the scale of the change is similar: every screen.

## What was measured
`node apps/ui/scripts/visual.mjs` (thresholds unchanged: a pixel differs when a channel differs by more than 24; a screen passes at 0.02 %), same renderer and conditions as the baseline. For each variant, the fonts were bundled by esbuild (`loader: {'.woff2' | '.woff': 'file'}`, emitted to `dist/fonts/`, referenced relative to `app.css`, so `file://` keeps working and `font-src 'self'` is enough), `@font-face` with `font-display: block`, and the e2e capture waited for `document.fonts.ready`.

| Variant | Approved screens matching | Median differing pixels | Worst |
| --- | ---: | ---: | ---: |
| Today, device without Inter (fallback font) | 0 / 58 | 4.470 % | 21.357 % |
| A: release `web/Inter-*.woff2` (TrueType outlines), 10 faces | 0 / 58 | 0.413 % | 2.195 % |
| B: Latin subset of the release OTFs (CFF, same outlines as the baseline), `font-weight` 400/500/600/700/800 | 6 / 58 | 0.281 % | 2.088 % |
| **B′: as B, with weight ranges** (see below) | **34 / 58** (all 33 desktop, the tablet) | **0.000 %** | 1.940 % |
| B′ with system Inter hidden | 34 / 58, pixel counts identical to the row above | 0.000 % | 1.940 % |

The two pending sprint-3 proposals (`desktop-*-19-rota-reading`) also matched under B′.

### Findings
1. **The release's own web fonts (A) do not reproduce the baseline**: they are TrueType builds, rasterised differently from the CFF OTFs the baseline used. Every screen moves by 0.1–2 %.
2. **The release's OTFs are byte-identical to Ubuntu's `fonts-inter` 4.0+ds-1** (SHA-256 below), so a subset of them has exactly the baseline's outlines.
3. **Weight snapping must be reproduced.** The UI asks for in-between weights (450, 650, 750). With system fonts Chrome snaps 450→500, 650→700, **750→700** and 850→800 (measured with `measureText` widths). With plain `@font-face` weights, CSS matching snaps 750 to **800**, which is why B differed on every title at 750. Declaring ranges fixes it: Regular `400 449`, Medium `450 550`, SemiBold `551 649`, **Bold `650 750`**, ExtraBold `751 850`.
4. **B′ does not depend on the device's fonts**: hiding system Inter changes nothing, pixel for pixel. That is what we want on iPhone, Android and Macs.
5. **Open: the 24 mobile screens (390 × 844 @2x) still differ** by 0.2–1.9 %. The differences are confined to text at 17–18 CSS px (34–36 device px): for example "Back", the "Demo (on this device)" subtitle and the 18 px primary button on mobile Sign in. Text at 15–16 px and the large titles match exactly. Fontconfig gives Inter the same render settings at every size here (antialiased, unhinted, greyscale). So this looks like a size-specific difference between Chrome's system-font and web-font rasterisation paths on Linux, not between fonts. Not resolved in this sprint.

## Proposal
1. **Self-host Inter 4.0 as a Latin subset of the release OTFs (CFF), with the weight ranges above.** Seven faces cover what the UI uses: Inter Regular, Medium, SemiBold, Bold and ExtraBold, plus Inter Display Bold (for 750) and ExtraBold (for 800). No italics are used.
2. **Size:** WOFF (zlib), as produced here: **455.9 KB** for the seven faces (Inter 324.1 KB, Inter Display 131.8 KB); the ten faces of the prototype are 643.3 KB. WOFF2 would be smaller, but this machine's fontTools has no Brotli module, so WOFF2 was not produced or measured. Release WOFF2 for comparison (not subset, different outlines): about 110 KB per face. The fonts load from the app's own origin and are cached by the PWA; the app shell needs no network.
3. **Subset:** `U+0020-007E, U+00A0-017F, U+2010-2027, U+2030-203A, U+20AC, U+2122, U+2190-2193, U+2212`, all OpenType layout features kept (`--layout-features='*'`, so `tnum` tabular figures still work). Command used, per face (fontTools 4.67.0):
   `python3 -I -m fontTools.subset extras/otf/<Face>.otf --unicodes="<ranges above>" --layout-features='*' --flavor=woff --output-file=<Face>.woff`
   Characters outside the subset (for example a partner's name with letters beyond Latin Extended-A) fall back per glyph to the system font; widen the ranges if the owner wants that covered.
4. **Before adopting:** resolve finding 5, or accept a re-baseline of the 24 mobile screens. Under ADR-017 as amended, an unintended difference may not be re-baselined by the lead; this would need the owner's approval with the diff recorded. Desktop and tablet would be unchanged.
5. **Keep visual regression on the pinned Linux renderer** (ADR-018: Chrome for Testing 158 plus fonts-inter 4.0). On iOS (WebKit and CoreText) and Android (Chrome and Skia on Android), self-hosting gives the **same typeface, metrics and line breaks**, but not bit-identical pixels. Pixel tests cannot cover those devices, so they need a device check.

## Licence and third-party policy
- Inter is under the **SIL Open Font License 1.1**, copyright 2016 The Inter Project Authors. No Reserved Font Name is declared, so a subset may keep the name "Inter". The licence must ship with the fonts (`OFL.txt` next to them) and the fonts may not be sold on their own. Bundling in an app is allowed.
- **Policy gap:** the vendoring rule in `docs/WORKSTREAMS.md` (sprint 2) lists MIT, Apache-2.0, BSD and ISC. OFL-1.1 is not on that list, so **adoption needs the lead's or owner's decision to allow OFL-1.1 for fonts**, and an entry in `docs/THIRD-PARTY.md`. It is not copyleft for the app: the OFL covers the font files only.
- The fonts would be vendored under `apps/ui/src/fonts/` (Stream A's paths) with `OFL.txt`, the version, the source URL and the SHA-256 of each file. No CDN and no runtime download: `font-src 'self'` already allows them in the PWA and desktop CSPs. That should be confirmed with Stream E's `verify-pwa` and `verify-bundle` when adopted, since the PWA copies only `app.js` and `app.css` today (`apps/web/scripts/build.ts`, `UI_FILES`) and would need `fonts/` too.

## Provenance
Downloaded through the session's GitHub proxy from the rsms/inter v4.0 release: `https://github.com/rsms/inter/releases/download/v4.0/Inter-4.0.zip` (served from release-assets.githubusercontent.com).

| File | SHA-256 |
| --- | --- |
| `Inter-4.0.zip` (27,885,132 bytes) | `ff970a5d4561a04f102a7cb781adbd6ac4e9b6c460914c7a101f15acb7f7d1a4` |
| `LICENSE.txt` (OFL-1.1) | `262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a` |
| `extras/otf/Inter-Regular.otf` | `be6d709dcb730ddaf050cbdae6fe89bd56d5d14dc66885639bbf6f06bd03521b` |
| `extras/otf/Inter-Medium.otf` | `1e65171fccd6f445b7742728454620ec2867356c849af78e71bf2c4f0e3d97ba` |
| `extras/otf/Inter-SemiBold.otf` | `bd68706b7bf8b3c580ae57685a2116bb1704b3a9998309ccfec7cd486f8a593e` |
| `extras/otf/Inter-Bold.otf` | `00fd6f4691ee8884a33b46bf45851b341927c37c30064f558e1befb242971c49` |
| `extras/otf/Inter-ExtraBold.otf` | `2012ceaf1470372c415f95c00495a1ad1ebdcd1cd6a6225808f011d459a9b12a` |
| `extras/otf/InterDisplay-Bold.otf` | `4253eed76d9014a469d7449934e54250497ee007f4d58dab4ddefe9f759b1970` |
| `extras/otf/InterDisplay-ExtraBold.otf` | `7f233cb770bedfb0e4d1d5bada87dade7505513b020ca4b1ae2566fa358263b4` |

All ten OTFs used (Inter and Inter Display, Regular to ExtraBold) are byte-identical to `/usr/share/fonts/opentype/inter/` from Ubuntu `fonts-inter` 4.0+ds-1 on this machine.

Subsets produced by the command above (WOFF, bytes, SHA-256; re-run to verify):

| Face | Bytes | SHA-256 |
| --- | ---: | --- |
| Inter-Regular.woff | 60,560 | `1867e76ef7dff9a8431010b7275d956da6db9c9ac1cc4825ff9e40de93f68cc4` |
| Inter-Medium.woff | 65,036 | `0ed74c2bb019d9faaad3b0610b609198a0b33c7e80edaeda8f90f022bebadd37` |
| Inter-SemiBold.woff | 65,340 | `1c402fb60a59a93735730d194a5abbcf305be5bf04051ce965e79722fd7e56e6` |
| Inter-Bold.woff | 66,108 | `fb0ae01403a21b904a9b6626736e773a6d99976f65edac3924cf818f2f70ed79` |
| Inter-ExtraBold.woff | 67,128 | `ebcfe17318a5a28d43a36418278c2a39659c3cd704066f2d4335b4c607015fd6` |
| InterDisplay-Bold.woff | 65,636 | `36cb190f20b646a09820813f3ffe36d81158808f51acbaca8428d371d37e199b` |
| InterDisplay-ExtraBold.woff | 66,180 | `59f606d120a5c07a7fa35e8ef116e979bb5a6ed6a78f246c4da726ba5d9e1784` |

## Reproduction
1. `git checkout proto/iss-011-inter-webfont` (local branch in the Stream A worktree). The variants are the CSS files `apps/ui/src/styles/fonts-web.css` (A), `fonts-subset.css` (B) and `fonts-subset-ranges.css` (B′). Copy one over `apps/ui/src/styles/fonts.css`.
2. `npm run build && node apps/ui/scripts/visual.mjs`, then read `apps/ui/test-results/visual-report.json`.
3. System Inter hidden: run the same with `FONTCONFIG_FILE` pointing at a config that includes `/etc/fonts/fonts.conf` and adds `<selectfont><rejectfont><glob>/usr/share/fonts/opentype/inter/*</glob></rejectfont></selectfont>`. For the fallback row, run on `feature/ui` the same way.

## Per-screen results (percentage of differing pixels; "match" passes the 0.02 % rule)
| Screen | No Inter (fallback) | A: release WOFF2 | B: OTF subset | B′: OTF subset + weight ranges |
| --- | ---: | ---: | ---: | ---: |
| desktop-dark-01-month | 4.738% (61406 px) | 0.361% (4683 px) | 0.211% (2738 px) | match (0 px) |
| desktop-dark-02-notifications | 5.932% (76884 px) | 0.415% (5376 px) | 0.271% (3516 px) | match (0 px) |
| desktop-dark-03-week | 3.852% (49918 px) | 0.338% (4384 px) | 0.235% (3051 px) | match (0 px) |
| desktop-dark-04-day | 3.632% (47070 px) | 0.306% (3963 px) | 0.215% (2786 px) | match (0 px) |
| desktop-dark-05-event-readonly | 4.183% (54214 px) | 0.046% (597 px) | match (123 px) | match (0 px) |
| desktop-dark-06-agenda | 4.479% (58051 px) | 0.524% (6790 px) | 0.409% (5296 px) | match (0 px) |
| desktop-dark-07-together | 4.929% (63879 px) | 0.652% (8453 px) | 0.549% (7118 px) | match (0 px) |
| desktop-dark-08-availability | 4.622% (59906 px) | 0.359% (4655 px) | 0.236% (3060 px) | match (0 px) |
| desktop-dark-09-rota-upload | 5.663% (73389 px) | 0.201% (2612 px) | 0.069% (894 px) | match (0 px) |
| desktop-dark-10-rota-review | 5.359% (69457 px) | 0.403% (5220 px) | 0.263% (3412 px) | match (0 px) |
| desktop-dark-11-rota-review-blocked | 5.270% (68296 px) | 0.408% (5288 px) | 0.280% (3634 px) | match (0 px) |
| desktop-dark-12-calendars | 6.284% (81446 px) | 0.251% (3256 px) | 0.127% (1642 px) | match (0 px) |
| desktop-dark-13-search | 4.039% (52348 px) | 0.456% (5904 px) | 0.362% (4687 px) | match (0 px) |
| desktop-dark-14-settings | 3.691% (47837 px) | 0.197% (2549 px) | 0.119% (1541 px) | match (0 px) |
| desktop-dark-15-sync-offline | 5.233% (67814 px) | 0.372% (4826 px) | 0.211% (2738 px) | match (0 px) |
| desktop-dark-16-conflict | 2.466% (31956 px) | 0.058% (754 px) | match (3 px) | match (0 px) |
| desktop-dark-17-sign-in | 1.866% (24179 px) | 0.035% (452 px) | match (0 px) | match (0 px) |
| desktop-dark-18-household | 4.441% (57556 px) | 0.203% (2637 px) | 0.167% (2166 px) | match (0 px) |
| desktop-light-01-month | 4.756% (61637 px) | 0.371% (4809 px) | 0.214% (2779 px) | match (0 px) |
| desktop-light-02-notifications | 7.161% (92803 px) | 0.430% (5576 px) | 0.275% (3557 px) | match (0 px) |
| desktop-light-03-week | 3.873% (50190 px) | 0.349% (4530 px) | 0.239% (3095 px) | match (0 px) |
| desktop-light-04-day | 3.653% (47349 px) | 0.316% (4099 px) | 0.218% (2827 px) | match (0 px) |
| desktop-light-05-event-readonly | 4.400% (57024 px) | 0.053% (689 px) | match (142 px) | match (0 px) |
| desktop-light-06-agenda | 4.461% (57817 px) | 0.525% (6808 px) | 0.415% (5383 px) | match (0 px) |
| desktop-light-07-together | 4.914% (63680 px) | 0.664% (8609 px) | 0.550% (7124 px) | match (0 px) |
| desktop-light-08-availability | 4.632% (60028 px) | 0.379% (4911 px) | 0.240% (3109 px) | match (0 px) |
| desktop-light-09-rota-upload | 5.675% (73555 px) | 0.212% (2752 px) | 0.070% (912 px) | match (0 px) |
| desktop-light-10-rota-review | 5.376% (69678 px) | 0.412% (5334 px) | 0.264% (3418 px) | match (0 px) |
| desktop-light-11-rota-review-blocked | 5.276% (68380 px) | 0.415% (5376 px) | 0.281% (3640 px) | match (0 px) |
| desktop-light-12-calendars | 6.421% (83222 px) | 0.266% (3450 px) | 0.128% (1659 px) | match (0 px) |
| desktop-light-13-search | 3.995% (51770 px) | 0.457% (5923 px) | 0.364% (4719 px) | match (0 px) |
| desktop-light-14-settings | 4.126% (53472 px) | 0.215% (2780 px) | 0.122% (1582 px) | match (0 px) |
| desktop-light-17-sign-in | 1.888% (24467 px) | 0.040% (516 px) | match (0 px) | match (0 px) |
| mobile-dark-01-welcome | 4.364% (57462 px) | 0.447% (5889 px) | 0.393% (5169 px) | 0.393% (5169 px) |
| mobile-dark-02-month | 3.829% (50414 px) | 1.363% (17946 px) | 1.308% (17221 px) | 1.064% (14009 px) |
| mobile-dark-03-agenda | 5.605% (73797 px) | 1.961% (25816 px) | 1.918% (25256 px) | 1.261% (16608 px) |
| mobile-dark-04-import-rota | 3.076% (40498 px) | 0.764% (10061 px) | 0.698% (9184 px) | 0.618% (8136 px) |
| mobile-dark-05-review-shifts | 7.692% (101272 px) | 2.193% (28881 px) | 2.085% (27458 px) | 1.832% (24124 px) |
| mobile-dark-06-together-time | 3.370% (44365 px) | 1.401% (18441 px) | 1.376% (18120 px) | 0.837% (11026 px) |
| mobile-dark-07-availability | 3.781% (49780 px) | 1.695% (22315 px) | 1.670% (21993 px) | 1.120% (14749 px) |
| mobile-dark-08-menu | 2.154% (28360 px) | 0.740% (9749 px) | 0.727% (9568 px) | 0.727% (9568 px) |
| mobile-dark-09-event | 4.412% (58096 px) | 0.275% (3622 px) | 0.202% (2665 px) | 0.195% (2567 px) |
| mobile-dark-10-calendars | 19.218% (253030 px) | 2.111% (27799 px) | 2.069% (27242 px) | 1.928% (25379 px) |
| mobile-dark-11-settings | 6.301% (82959 px) | 1.150% (15141 px) | 1.077% (14179 px) | 0.814% (10716 px) |
| mobile-dark-12-sign-in | 4.994% (65747 px) | 0.378% (4978 px) | 0.308% (4061 px) | 0.308% (4061 px) |
| mobile-light-01-welcome | 3.862% (50844 px) | 0.446% (5870 px) | 0.391% (5142 px) | 0.391% (5142 px) |
| mobile-light-02-month | 3.836% (50512 px) | 1.367% (17993 px) | 1.308% (17218 px) | 1.065% (14028 px) |
| mobile-light-03-agenda | 5.562% (73238 px) | 1.919% (25263 px) | 1.881% (24769 px) | 1.227% (16151 px) |
| mobile-light-04-import-rota | 3.074% (40474 px) | 0.766% (10092 px) | 0.695% (9144 px) | 0.615% (8098 px) |
| mobile-light-05-review-shifts | 7.570% (99668 px) | 2.195% (28898 px) | 2.088% (27493 px) | 1.835% (24162 px) |
| mobile-light-06-together-time | 3.366% (44316 px) | 1.404% (18490 px) | 1.377% (18126 px) | 0.837% (11026 px) |
| mobile-light-07-availability | 3.779% (49750 px) | 1.699% (22370 px) | 1.672% (22012 px) | 1.122% (14768 px) |
| mobile-light-08-menu | 2.172% (28602 px) | 0.751% (9882 px) | 0.730% (9616 px) | 0.730% (9616 px) |
| mobile-light-09-event | 4.440% (58459 px) | 0.295% (3878 px) | 0.203% (2677 px) | 0.196% (2582 px) |
| mobile-light-10-calendars | 21.357% (281195 px) | 2.122% (27934 px) | 2.082% (27407 px) | 1.940% (25542 px) |
| mobile-light-11-settings | 7.011% (92305 px) | 1.171% (15424 px) | 1.082% (14251 px) | 0.817% (10762 px) |
| mobile-light-12-sign-in | 5.024% (66151 px) | 0.391% (5147 px) | 0.309% (4073 px) | 0.309% (4073 px) |
| tablet-light-01-month | 4.587% (36072 px) | 0.150% (1183 px) | match (0 px) | match (0 px) |
