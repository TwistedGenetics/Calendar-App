# Installing SYNC LIFE on an iPhone without a paid Apple Developer membership

**Status:** written from the tools' documentation; **not yet tried on a device**. No Apple Developer Program membership is bought or needed for anything here (owner instruction, 2 Dec 2026). Overview of all options and costs: [DISTRIBUTION.md](DISTRIBUTION.md).

Two native routes, both with a **free Apple ID**:

| | A. Xcode, free Personal Team | B. Unsigned IPA + re-signing tool |
| --- | --- | --- |
| Needs | A Mac with Xcode 26 or later | Any Mac or Windows PC (Sideloadly, AltStore) or, after setup, only the phone (SideStore) |
| Build | On the Mac | GitHub Actions `platform-ios.yml` (macOS runner), no secrets |
| Re-sign every 7 days | Connect and press Run again | The tool refreshes (same Wi-Fi as the computer; SideStore on the phone) |
| Best for | Development and testing | Using the app day to day without Xcode |

A third route needs no signing at all: **install the web app (PWA)** from Safari (DISTRIBUTION.md).

## Limits of free signing (both routes)

- **7 days:** the free provisioning profile expires after 7 days. The app then will not open until it is re-signed; refreshing installs over the existing app and **keeps its data**.
- **3 apps:** a free Apple ID can have at most three sideloaded apps active on a device at once; AltStore or SideStore itself uses one of the three ([XDA](https://www.xda-developers.com/how-to-sideload-apps-on-iphone/)).
- **10 App IDs:** a free account can register up to 10 App IDs at a time, each expiring after a week ([AltStore FAQ](https://faq.altstore.io/altstore-classic/app-ids)). Re-installing under a different bundle ID uses up another.
- **Developer Mode:** iOS 16 and later require *Settings > Privacy & Security > Developer Mode* (the phone restarts).
- **Capabilities:** no push notifications, iCloud or App Groups with a free team. SYNC LIFE uses **local** notifications only (OS-scheduled reminders, `deliversWhenClosed: true`), which work.
- **Keychain:** the sync session token lives in the Keychain (`afterFirstUnlockThisDeviceOnly`, no iCloud). Items belong to the signing team: keep using the **same Apple ID and the same tool**, otherwise the app cannot read its token and the user signs in again.
- **Apple ID safety:** Sideloadly, AltStore and SideStore ask for the Apple ID password to request the free certificate from Apple. They are third-party tools; a **separate Apple ID used only for signing** limits the risk. Xcode (route A) is Apple's own.
- **App ID:** the placeholder bundle ID `com.example.synclife` must change before route A (Apple rejects `com.example`). The owner should pick a reverse-DNS name for a domain they control (see the open decision in REPORT.md). Re-signing tools may also alter the bundle ID; keep using the same tool so updates install over the existing app.

## A. Xcode with a free Personal Team

1. On the Mac: install **Xcode 26 or later** (free, Mac App Store; Capacitor 8 needs it) and Node.js 22.
2. In the repository (after the lead has installed the dependencies):
   ```sh
   npm install
   npm run build                                       # UI -> apps/ui/dist
   cd apps/mobile
   npx cap add ios                                     # first time only; creates apps/mobile/ios
   node --import tsx scripts/apply-native-config.ts    # camera/photo usage strings
   npx cap sync ios
   npx cap open ios
   ```
3. First time only, wire the on-device OCR plugin: add `native/ios/VisionTextRecognitionPlugin.swift` and `native/ios/SyncLifeBridgeViewController.swift` to the **App** target, and in `Main.storyboard` set the Bridge View Controller's class to `SyncLifeBridgeViewController` (apps/mobile/README.md). Commit `apps/mobile/ios/` afterwards so CI builds the same project.
4. *Xcode > Settings > Accounts*: add the Apple ID. Xcode creates "Your Name (Personal Team)".
5. Select the **App** target > *Signing & Capabilities*: tick *Automatically manage signing*, Team = the Personal Team, and set a unique *Bundle Identifier* (also set `appId` in `apps/mobile/capacitor.config.ts` to the same value).
6. Connect the iPhone by cable, unlock it, tap *Trust This Computer*, enable Developer Mode, choose the phone as the run destination and press **Run** (Cmd+R).
7. On the phone, the first time: *Settings > General > VPN & Device Management >* your Apple ID *> Trust*.
8. Every 7 days (or after an update): connect and press Run again. Data stays.

## B. Unsigned IPA from GitHub Actions, re-signed on your own iPhone

1. **Build** (owner): GitHub > *Actions > Platform iOS (manual, unsigned IPA) > Run workflow* (configuration *Release*). It runs on a macOS runner: free for public repositories on standard runners; for private repositories check the current Actions pricing first.
2. **Download** the artifact `synclife-ios-unsigned-Release` (kept 7 days). It contains `SyncLife-unsigned-Release.ipa` and `SHA256SUMS.txt`. Check it: `shasum -a 256 -c SHA256SUMS.txt`.
3. **Sign and install** with one of:
   - **Sideloadly** (macOS/Windows, closed-source freeware): connect the iPhone, drag the IPA in, enter the signing Apple ID, *Start*. Then trust the profile as in A.7. Re-sign within 7 days by repeating (or its optional auto-refresh with the computer on the same Wi-Fi).
   - **AltStore Classic** (open source; needs **AltServer** on a Mac or PC): install AltServer, use it to install AltStore on the phone with the Apple ID, then in AltStore *My Apps > +* pick the IPA (Files or AirDrop). AltStore refreshes in the background when AltServer is running on the same Wi-Fi, or with *Refresh All*.
   - **SideStore** (open source fork of AltStore): one-time setup with a computer (pairing file), then installs and refreshes **on the phone** through a local VPN app, no computer needed. Follow SideStore's own setup guide; add the IPA with *+*.
4. **Updates:** run the workflow again and install the new IPA with the **same tool and Apple ID**: it replaces the app and keeps its data.

Not supported or not chosen: TestFlight and the App Store (paid membership), enterprise certificates (not available to individuals, and against Apple's terms for this use), EU alternative app marketplaces (not available in the UK).

## Unverified until run on a Mac, CI or a phone

The workflow itself, Xcode 26 selection on the runner image, `cap add ios` with Capacitor 8 (Swift Package Manager by default), the unsigned archive and IPA layout, each tool's acceptance of the unsigned IPA, the Swift OCR plugin, Keychain behaviour after refreshes, notification delivery while closed, and the safe-area layout on a real notch/Dynamic Island screen.
