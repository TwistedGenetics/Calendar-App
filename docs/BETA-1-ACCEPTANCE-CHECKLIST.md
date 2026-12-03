# SYNC LIFE Beta 1: owner acceptance test checklist

For: Jamie (product owner). Build under test: see `docs/BETA-1.md` for the run, the files and their SHA-256.

**Rules for Beta 1**

- Use **fictional data only**. The apps open a demo household (Jamie and Sam, invented events). Do not enter real plans, and never photograph a real rota: use the synthetic printouts in `docs/platform/device-test/printouts/`.
- There is no household server yet. Nothing syncs between your devices; each app is on its own.
- DEMO_PERSISTENCE_LINE
- Mark each line **Pass**, **Fail** or **Skip**, and for a fail note the device, what you did and what you saw (a screenshot helps). Any fail in sections A to C on a device blocks that device's package.

Devices: tick the ones you test. ☐ Mac (DMG) ☐ iPhone (IPA) ☐ Android phone (APK) ☐ Browser (PWA)

## A. Install and first launch (every device)

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| A1 | Download the package and compare its SHA-256 with `docs/BETA-1.md` (Mac: `shasum -a 256 <file>`) | The values are the same | |
| A2 | Install by following `docs/INSTALL.md` for the device | Installs with only the warnings the guide describes | |
| A3 | Open the app | The welcome screen appears, styled as approved; no blank or unstyled screen | |
| A4 | Continue into the demo ("Continue as Jamie") | The month calendar opens with fictional events | |
| A5 | Close the app fully and reopen it | It opens again without an error | |
| A6 | Turn on aeroplane mode and reopen it | It opens and works: the demo needs no network | |
| A7 | (iPhone) Note the date you installed | The app stops opening after 7 days until refreshed in SideStore or rebuilt in Xcode: expected with a free Apple ID | |

## B. Look and readability

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| B1 | Settings > Appearance > Theme: Day, Night, System | Each theme applies at once; all text stays readable; nothing keeps the old colours | |
| B2 | Compare Month, Agenda and Settings with the approved pictures in `docs/design/approved/` | Same layout, colours and typeface (Inter) | |
| B3 | Settings > Text size: each size | Text grows; nothing is cut off or overlaps | |
| B4 | Phone: set the system text size to its largest | No screen needs sideways scrolling | |
| B5 | Phone: rotate to landscape and back | The layout recovers | |
| B6 | Mac: resize the window from small to full screen | The layout adapts; no clipped controls | |
| B7 | Mac: use only the keyboard (Tab, arrows, Enter, Esc; shortcuts listed in Settings) | Every control is reachable and the focus ring is always visible | |

## C. Calendar basics

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| C1 | Switch Month, Week, Day, Agenda; move forward, back, Today | Each view shows the same events on the right days | |
| C2 | New Event: title, date, start and end, calendar, location, notes; save | The event appears in every view at the right time | |
| C3 | Open it, edit the time and title, save | The change shows everywhere | |
| C4 | Create an all-day event and one that runs past midnight | Both are drawn on the right days | |
| C5 | Open a repeating event in the demo | It opens read-only and says repeating events can't be changed in this version yet (known limit) | |
| C6 | Delete an event, then press Undo in the message | It comes back with its notes and location | |
| C7 | Delete an event and let the message go | It stays deleted | |
| C8 | Search for a word from an event title | The event is found; choosing it opens it | |
| C9 | Calendars: hide and show a calendar; change a colour | Events hide and return; the colour changes everywhere | |
| C10 | Settings: Week starts on, Time format, Default view | The calendar follows each setting | |
| C11 | Settings > Viewing as: Sam | Sam's own calendars become editable; Jamie's work calendar is read-only | |

## D. Work, leave and time together

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| D1 | On your own work calendar, add a shift (Work) | It shows as a shift; Availability marks you busy then | |
| D2 | Add a night shift (22:00 to 06:00) | It belongs to its start date; the rest time after it follows Settings > Rest after night shifts | |
| D3 | Add all-day Leave on a day that has a shift, **without** ticking "This leave replaces my shifts" | The shift still counts as busy | |
| D4 | Edit that leave and tick "This leave replaces my shifts" | The shift on that day no longer blocks time together | |
| D5 | Availability: look at a week for both people | Busy, free and "not known" days are clearly different; days past the end of a rota are "not known", not free | |
| D6 | Together Time: Find Next Slot, several times | Each suggestion is free for both people, at least as long as Settings > Shortest window, and inside the awake hours | |
| D7 | Change Travel buffer and Shortest window, then repeat D6 | Suggestions change accordingly | |

## E. Rota import (synthetic printouts only)

On-device reading is on by default. Nothing is uploaded.

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| E1 | Rota Import: choose the PNG of printout A (`rota-a-jamie-week`) | It is read within about 15 s; the review lists the 5 days in `expected.json` with the right codes and times | |
| E2 | Phone: take a photo of printout A (printed, or shown full screen on another device), in good light | As E1; uncertain values are flagged, never silently wrong | |
| E3 | Start a read and press Cancel straight away | It stops at once; the app stays responsive | |
| E4 | While a photo is being read, scroll or tap elsewhere | The app does not freeze | |
| E5 | Viewing as Sam, read printout B (`rota-b-sam-fortnight`) | Only Sam's row is offered; the handwritten change is flagged with its end time unknown; no colleague's shifts appear | |
| E6 | In the review, correct one value and approve | Shifts are added to the work calendar exactly as reviewed | |
| E7 | Approve a review containing an all-day leave row: answer the "replaces my shifts" question both ways on two tries | The answer you gave is what the calendar does (as D3 and D4) | |
| E8 | Undo the import | Every shift it added is removed and nothing else changes | |
| E9 | Read the same printout again | Days already added are marked as such; approving adds no duplicates | |
| E10 | Aeroplane mode, then E1 | Works: reading never needs the network | |
| E11 | Choose a file that is not a rota (any other picture) | A clear message; nothing is added | |
| E12 | With "Delete original images after review" on, finish a review | The app keeps no copy of the picture | |

## F. Offline and conflict screens (demo)

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| F1 | Settings > Prototype > Simulate offline, then edit an event | The app says changes are waiting to sync; the edit is kept. (Rota import is unavailable while this simulation is on.) | |
| F2 | Turn the simulation off | The waiting changes clear | |
| F3 | Settings > Prototype > Simulate a conflict; open the conflict | Both versions are shown side by side; choosing one keeps exactly that version | |
| F4 | Settings > Prototype > Reset demo | The fictional household returns to its starting state | |

## G. Per-device checks

**Mac (DMG)**

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| G1 | Open the DMG, drag the app to Applications, open it as the guide says | Opens after the one-off Gatekeeper step; later launches open normally | |
| G2 | Quit with Cmd-Q, reopen; close the window, click the Dock icon | Behaves like a normal Mac app | |
| G3 | Menu bar and Cmd-C / Cmd-V in text fields | Work | |
| G4 | Activity Monitor while idle | No sustained CPU use | |

**iPhone (IPA)**

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| G5 | Install with SideStore (or build with Xcode and a free Apple ID) | App icon and name are right; it opens | |
| G6 | Rota Import > Take photo: allow the camera when asked | The permission text explains why; denying it gives a clear message, not a crash | |
| G7 | Notch, Dynamic Island and home indicator areas | Nothing is hidden under them | |
| G8 | Switch away for a few minutes and return | The app is where you left it | |

**Android phone (APK)**

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| G9 | Install the APK (allow installs from the browser or Files when asked) | Installs; Play Protect may warn about an unknown developer | |
| G10 | The system Back button and gesture | Goes back a screen or closes a dialog; leaves the app only from the top level | |
| G11 | Camera permission, as G6 | As G6 | |
| G12 | Dark theme and font size in Android settings | The app follows System theme; text stays readable | |

**Browser (PWA, served locally on the Mac as the guide says)**

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| G13 | Open it in Chrome and in Safari | Same behaviour in both | |
| G14 | Install it (Chrome: Install; Safari: Add to Dock) | Opens in its own window with the right icon | |
| G15 | Stop the local server, reopen the installed app | It still opens (it works offline once installed) | |

## H. Privacy and safety

| # | Do this | Expect | Result |
| --- | --- | --- | --- |
| H1 | With a network monitor, or simply in aeroplane mode, use every screen | No feature needs the network in Beta 1 | |
| H2 | Settings > Notifications: "Hide details in notification previews" | The setting is kept | |
| H3 | Uninstall the app | Its data goes with it | |

## Not in Beta 1 (do not test, do not report)

- Signing in to a household server, pairing with your partner, and syncing between devices. These are built and tested in CI but need the server, which is deferred until device testing is done.
- Real rota photos. The acceptance run on real rotas (`docs/rota-import/ACCEPTANCE.md`) is a separate, later step.
- App Store, TestFlight or notarised builds (these need a paid Apple membership).
- Push notifications from a server.
- Creating or editing repeating events, and clash warnings (the setting exists; the warning itself is not built yet).

## Sign-off

| Device | Model and OS version | Sections passed | Blocking fails | Date |
| --- | --- | --- | --- | --- |
| Mac | | | | |
| iPhone | | | | |
| Android | | | | |
| Browser | | | | |

Owner decision: ☐ Beta 1 accepted for continued testing ☐ Not accepted (list the blocking items)
