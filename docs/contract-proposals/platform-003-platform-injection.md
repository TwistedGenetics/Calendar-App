# platform-003: how the UI obtains PlatformServices

**Stream:** E (Platform), for the lead and Stream A (UI) · **Status:** proposal, not merged

## Problem
The UI does not yet use `PlatformServices`. Web and Electron can be detected at runtime, but Capacitor plugins are reached through their JavaScript packages, so the bundle Capacitor loads must import them. The UI currently detects Electron by user agent only.

## Proposed change
1. UI gets its services once at start-up and passes them down (React context):
   - Web/Electron: `createDefaultPlatform()` from `@synclife/platform` (uses the preload bridge `window.synclifeDesktop` when present, otherwise the web adapter).
   - Mobile: a mobile entry (or a `--target mobile` UI build) imports the Capacitor plugins and calls `createMobilePlatform(...)` from `apps/mobile/src/mobile-platform.ts` (example in `apps/mobile/README.md`).
2. Electron detection: prefer "bridge present" (`getElectronBridge()`) over the user agent for the title-bar decision; keep the UA check as a fallback.
3. Dependency requests for the mobile build go to the lead (see `apps/mobile/package.json`).

## Impact
- UI: one provider at the root; rota upload and settings call `pickFile`, `capturePhoto`, `notifications`.
- Lead: decide where the mobile entry lives (UI build target vs `apps/mobile`), since `capacitor.config.ts` points `webDir` at `apps/ui/dist`.
