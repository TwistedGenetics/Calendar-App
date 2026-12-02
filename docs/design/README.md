# Design reference

## Owner decisions (1 December 2026)
1. **23:20 — the original mockup is the visual reference:** [`mockups/sync-life-original-mockup.png`](mockups/sync-life-original-mockup.png) (supplied by the product owner). Enlarged crops for legibility are in [`mockups/crops/`](mockups/crops/). This supersedes the owner's 23:18 instruction to use the developer's Phase 1 screens, which were sent before the original was available.
2. **23:20 — keep a day/white (light) mode as well.** Dark mode follows the mockup; light mode is derived from it (same layout, components and calendar identities; off-white canvas, white panels, slate text; accessible contrast).

Mockup labels and example shifts are fictional and are used only as synthetic demonstration data (DESIGN.md). Where the mockup and DESIGN.md disagree, the mockup governs visuals; deviations needed for functional requirements are listed below for owner decision.

3. **2 Dec 00:36 — formal design approval.** The owner approved the latest desktop and mobile designs, Day Mode and Night Mode, as the definitive baseline: [`approved/`](approved/) (see DESIGN.md, "Approved visual baseline"). The checklist below is kept as the historical record of the fidelity pass.

## Fidelity checklist (gap analysis against the Phase 1 build)

### Desktop (crop: `desktop-window.png`)
- **Title bar:** traffic lights left; centred app icon (cyan calendar-with-people glyph) plus bold "SYNC LIFE".
- **Sidebar** (`desktop-sidebar.png`): logo icon plus "SYNC LIFE"; nav items with outline icons, in this order: **Calendar, Together Time, Rota Import, Availability, Settings**; active item is a filled blue pill. Then a **"Calendars" header with a "+" button**; rows with a square checkbox filled in the calendar colour, name, subtitle ("Owned by Jamie", "Owned by Sam", "Shared (Jamie & Sam)") and a trailing **lock** icon (work) or **people** icon (family). No search field and no demo-user switch in the sidebar.
- **Header, one row:** `‹ December 2026 ›` (chevrons flank the title); centred segmented **Month | Week | Day** with the active segment filled cyan; then a **search icon**, a **bell icon with a red dot**, a filled **"+ New Event"** button and an outlined **"Scan Rota"** button with a camera icon.
- **Month grid** (`desktop-month-grid.png`): weekday header band ("Mon" ... "Sun", centred); day number top-left; days outside the month muted. **Events are filled blocks in the calendar colour with white two-line text:** "Jamie – Day" / "08:00 – 16:00"; "Family" / "Cinema 19:00"; "Sam – OFF" single line. A suggested **"Together Time ✓ 14:00 – 18:00"** block in green-teal.
- **Right rail** (`desktop-right-rail.png`): "**Upcoming** (Next 7 Days)" list with a colour bar, date column ("Tue 1 Dec") and title ("Jamie – Day Shift") over time; then a **Together Time** card: heart icon, "Next shared availability", a highlighted slot ("Sun 20 Dec", "14:00 – 18:00 (4 h)", check mark) and an outlined **"Find Next Together Time"** button with a sparkle icon. No stat tiles.

### Mobile (crops: `mobile-1` to `mobile-6`)
1. **Welcome:** large app icon, "SYNC LIFE", "The Shared Household Calendar", three rows (Work (your own), Family (shared), Together Time), cyan **Get Started** button, "Sign in or Create Account" link.
2. **Month:** top bar with a calendar icon left, "December 2026" centred, "+" right; segmented **Month | Agenda | Availability**; compact month grid with coloured dots and the selected date filled cyan; below it the **calendar list** (checkbox, name, lock or people icon, "⋯").
3. **Agenda:** "Today • Tue 1 Dec" heading; **filled cards in the calendar colour** with an icon tile, title ("Jamie – Day Shift") and time; day headings.
4. **Import Rota:** back arrow and title; **camera viewfinder** with corner brackets framing the rota; "Take a photo of your rota (or choose from your library)"; gallery button, large white shutter, flash button.
5. **Review Shifts:** "We found 5 shifts in your rota. Check the times below and confirm."; rows with checkbox, date, shift name and time, and a **green check** or **amber warning**; the uncertain row tinted amber; an amber **"Uncertain time"** card ("… may be incorrect (67% confidence). Please check and adjust."); **Edit Time** (secondary) and **Import 5 Shifts** (primary) buttons. The list sits on light surfaces.
6. **Together Time / Availability:** week selector card ("This Week", "Mon 1 Dec – Sun 7 Dec", ‹ ›); a row per partner (avatar, name, **7-segment day strip**); legend **Both available / One busy / Both busy**; "Suggested Together Time" card (heart, date, time and duration, check); cyan **Find Next Slot** button.

### Synthetic data shown in the mockup (December 2026)
Both partners work rota shifts: **Day 08:00–16:00, Late 14:00–22:00, Night 22:00–06:00, OFF**. Month view: 1 Jamie Day; 3 Sam Late; 4 Jamie Day; 6 Family Cinema 19:00; 8 Sam Day; 9 Jamie Night; 11 Jamie Night; 12 Family BBQ 13:00; 14 Sam OFF; 15 Jamie OFF; 17 Sam Day; 18 Jamie Day; 20 Together Time 14:00–18:00; 22 Sam Late; 23 Jamie Day; 24 Family Xmas Eve; 25 Family Christmas Day; 28 Jamie Day; 29 Sam Day; 31 Family NYE @ Home. Sample rota (Jamie, w/c 7 Dec): Mon 7 Day, Tue 8 Night, Wed 9 Night, Thu 10 Off, Fri 11 Day (uncertain, 67% confidence).

### Known tensions (owner to confirm)
- **Agenda on desktop:** the mockup's desktop switcher has Month/Week/Day only, but an Agenda view is required. Proposed: the "Upcoming (Next 7 Days)" heading opens the Agenda view (plus keyboard `A`).
- **Calendar management:** the mockup has no "Calendars" page; ownership controls and colour customisation are reached from the sidebar's Calendars "+" and each calendar row.
- **Mobile bottom navigation:** DESIGN.md asks for it; the mockup phones show none. To be decided by the owner; the fidelity pass records its choice.
- **White text on calendar colours:** the mockup's mid-tone blue/purple/green fills with white text fall below WCAG AA (about 3.3:1 for `#4389EE`). Fills are darkened slightly to reach 4.5:1 while keeping each calendar's identity (DESIGN.md allows shade adjustments).
- **Computed values:** Together Time windows and similar figures come from the engine, so they may differ from the mockup's illustrative "14:00 – 18:00 (4 h)".

### Baseline revisions after approval
The approved baseline is 60 screens (58 approved by the owner on 2 Dec 00:36 plus revisions) (`approved/MANIFEST.json`, SHA-256 per file). Changes that alter only copy, data or a newly working control in an existing component style are promoted by the lead without re-approval, under the owner's 2 Dec 00:36 instruction. Each promotion is recorded in `MANIFEST.json` `revisions` (ADR-017). Layout, colour, type or component changes go back to the owner. Revisions on 2 Dec: 15 sprint 2 proposals promoted (sign-in and household screens, updated rota/settings/conflict/calendars copy); six screens rebaselined for copy and the "Export calendar (.ics)" control.
Sprint 3 (2 Dec): two new screen states added, `desktop-{dark,light}-19-rota-reading` (Rota Import while an on-device engine reads a photo). They use existing components only and replace no approved screen. They are flagged for ChatGPT and owner veto.
