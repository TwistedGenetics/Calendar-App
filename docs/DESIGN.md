# Visual design contract
Working name SYNC LIFE. User approved proceeding from dark visual concepts in chat; original generated mockup image assets are not yet committed, so do not claim pixel fidelity until owner supplies/approves reference assets. Treat mockup labels and example shifts as fictional, not data. No store availability claims.
Desktop: native macOS window chrome, left navigation (Calendar, Together Time, Scan Rota, Calendars, Settings), calendar toggles with names and ownership indicators; central Monday-first month grid; top previous/next/today, Month/Week/Day, New Event and Scan Rota; right rail Upcoming Events and Together Time. Compact but readable event pills with time, owner and title. Mobile: month/agenda toggle, date selection, selected-day agenda, bottom navigation, camera capture, editable import preview and availability view.
Dark palette proposal: canvas #101622, panels #192131, borders #2B3545, primary text #F1F5F9, muted #AAB6C5, accent #16D9CE; work A #4389EE, work B #A16CE5, family #32B99B. Accessible contrast must be tested; adjust shades without changing identity. Light mode: neutral off-white canvas, white panels, slate text, muted borders, same calendar identities with accessible foregrounds. System theme plus explicit override. Use consistent spacing, 8–12px corner radius, subtle shadows, restrained gradients, clear focus indicators, no excessive animation. Custom calendar colours; labels/icons supplement colour. Responsive breakpoints and large text support. Build design tokens and reusable components; avoid clutter. Deliver screenshots at desktop 1440x900 and mobile 390x844 plus light mode before implementing real data. Owner approval needed for visual deviations. 

Reference assets (added 1 Dec 2026): the owner supplied the original mockup, now in [design/mockups/](design/mockups/), and asked for a day/white mode alongside it. Decisions, fidelity checklist and known tensions: [design/README.md](design/README.md).

## Approved visual baseline (formal approval, 2 December 2026 00:36)
The product owner formally approved the latest desktop and mobile designs in **Day Mode and Night Mode** as the **definitive visual design baseline**:
- Approved screens: [design/approved/](design/approved/) (53 screens, Night and Day, desktop 1440 x 900, mobile 390 x 844, tablet 1024 x 768) with checksums in `MANIFEST.json`.
- Source mockup: [design/mockups/sync-life-original-mockup.png](design/mockups/sync-life-original-mockup.png).
- The deviations from the original mockup that are visible in the approved screens (docs/ui/REPORT.md, ISS-020) are approved as shown.

Rules from this point:
1. The appearance must be preserved across macOS, iPhone and Android. Automated visual regression tests compare new renders against `design/approved/`.
2. Themes: **Day**, **Night** and automatic **System** (follows the operating system).
3. No further visual approval is needed unless a **significant** design change is necessary. Any intended visual change updates the baseline in the same commit, with the reason in the commit message and in `docs/ui/REPORT.md`, and is listed in the next review request.
