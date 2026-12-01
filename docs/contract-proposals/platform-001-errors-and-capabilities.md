# platform-001: typed platform errors and notification capability

**Stream:** E (Platform) · **Contract:** v0.1.0 → proposed v0.2 · **Status:** proposal, not merged

## Problem
1. `PlatformServices` methods reject with untyped errors. The UI cannot tell "file too large" from "permission denied" without string matching.
2. Web and Electron can only deliver reminders while the app runs (no OS "deliver at" API); iOS/Android deliver when closed. The UI cannot tell the user which applies.

## Proposed change (additive)
```ts
export type PlatformErrorCode = 'invalid_argument' | 'unsupported_type' | 'file_too_large'
  | 'permission_denied' | 'unavailable' | 'storage_unavailable' | 'internal';
export interface PlatformErrorShape { code: PlatformErrorCode; message: string } // message safe to show
export interface NotificationService {
  // ...existing members
  /** true where the OS delivers scheduled notifications while the app is closed. */
  readonly deliversWhenClosed: boolean;
}
```
`packages/platform` already throws `PlatformError` with these codes (`packages/platform/src/errors.ts`); moving the type into `@synclife/contracts` lets the UI import it without depending on the platform package.

## Impact
- UI: map codes to accessible messages; show "reminders need SYNC LIFE open" on web/desktop.
- Platform: re-export from contracts, add `deliversWhenClosed` (web false, Electron false, iOS/Android true).
- Other streams: none.
