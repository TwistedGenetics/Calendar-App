# ui-007: What the UI's connection layer needs from @synclife/sync (v0.2) and the shells

Stream A (UI), against contract v0.2.0. Status: **proposed** (coordination notes; no contract types change).

## 1. createRemoteConnection
`apps/ui/src/services/remoteConnection.ts` feature-detects `createRemoteConnection({ baseUrl, secureStorage, fetch?, now? }) -> { auth, pairing, repository, close() }`. The UI additionally calls, when present on `repository`: `start()` (load cache, first sync), `whenIdle()`, `getRejectedOperations()`, `getLastError()`, `dispose()`. Please keep these names on the remote repository (as on today's `SyncClient`), or say which differ.

## 2. RepositoryAdapterV2 on SyncClient
Until the client has them, `apps/ui/src/services/repositoryV2.ts` (a) restores by updating a tombstone at its revision (documented v0.1 behaviour), (b) reports `updateCalendar` as unsupported, (c) applies offline rule 2 (batches etc. return `offline`), (d) fills `SyncState.rejected` / `authProblem`. Rule 1 matters for the UI: an online single-write conflict found by the client's local pre-check is not yet recorded in `SyncState.conflicts` (the UI opens the dialog from `error.current` anyway).

## 3. In-process AuthAdapter / PairingAdapter
The memory backend has token-based identity only, so the demo connection adds a small in-memory identity provider (salted SHA-256 for synthetic accounts) over `auth.registerUser` / `issueToken` and maps v0.1 `issues[{ path: 'invite' | 'auth' }]` to v0.2 `reason`. If Stream C ships an in-process `AuthAdapter`/`PairingAdapter`, the UI can switch to it in `demoConnection.ts`.

## 4. Shells (Stream E)
- The desktop and test CSP use `connect-src 'self'`; a household server on another origin needs its origin added at run time (or a main-process proxy).
- Web `capturePhoto` exists only where `'capture' in input` (not desktop browsers); the UI falls back to an image picker.
- OCR: register the native recogniser with `registerOcrEngine()` (`apps/ui/src/services/rota.ts`) or expose it as `PlatformServices.ocrEngine`.
