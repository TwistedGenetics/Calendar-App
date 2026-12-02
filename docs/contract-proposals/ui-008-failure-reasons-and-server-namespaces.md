# ui-008: Failure reasons the UI needs (transport, OCR) and one namespace per household server

Stream A (UI), sprint 3, against contract v0.2.0. Status: **proposed**. Input for the v0.3 plan (ISS-035). Today the UI works around every gap below inside `apps/ui`; nothing here blocks sprint 3.

## 1. `@synclife/sync` HTTP transport: say why a request failed (ISS-032)
**Problem.** `createHttpTransport` (`packages/sync/src/client/http-transport.ts`) reports four different situations with codes the UI can't tell apart:

| Situation | Today | What the user should be told |
| --- | --- | --- |
| Device offline (`navigator.onLine === false`) | `offline` "You are offline" | You're offline. |
| Server unreachable: DNS, TLS, refused, `connect-src` block, timeout | `offline` "Cannot reach the sync server" (and the transport then latches offline, so later calls say "You are offline") | Can't reach *host*. Check the address or try again later. |
| Server answered 5xx without JSON | `unknown` "The sync server had a problem; will retry" | *host* had a problem. Try again later. |
| Something answered, but not a SYNC LIFE server (404 page, HTML, non-JSON 2xx/4xx) | `unknown` "The server sent an unreadable response" | *host* doesn't look like a SYNC LIFE server. Check the address. |

The HTTP status is dropped, and the messages are not a stable interface.

**Workaround in the UI (sprint 3).** `apps/ui/src/services/remoteConnection.ts` passes an observed `fetch` to `createRemoteConnection` and remembers how the last request ended: network error, abort/timeout, or HTTP status and content type. Together with `navigator.onLine` this tells the four cases apart (`diagnose()`, unit tests in `apps/ui/tests/unit/switching.test.ts`).

**Proposed change (additive).** On every transport failure, set `ContractError.reason`:
- `device_offline`: not sent, because the platform reports no network;
- `network`: fetch rejected (DNS, TLS, refused, blocked by CSP; the browser does not say which);
- `timeout`: aborted by the transport's own timer;
- `server_error`: 5xx (`status` in `issues[0].message` or a new optional `ContractError.status`);
- `bad_response`: the response was not the protocol's JSON (include the status);
- `rate_limited`: already used.

Also: keep the latch, but report `reason: 'network'` (not "You are offline") while the latch is set because of a network failure rather than `navigator.onLine`. The health probe could expose `lastFailure()` for the sync badge.

**Impact.** C: a few lines in `call()` and the probe. UI: `diagnose()` reads `reason` first and keeps the fetch observer as a fallback for older clients. No server change.

## 2. One namespace per household server (ISS-030)
**Problem.** `createRemoteConnection` stores the session under one fixed secure-storage key (`SESSION_KEY = 'synclife.session.v1'`). By default it keeps the cache and queue in one IndexedDB database (`synclife-sync`), whatever the server. When a second server is tried:
- the new connection reads the first server's token at creation and starts background sync **against the second server with the first server's token** (a credential sent to the wrong server);
- a sign-in there overwrites the first server's token;
- a successful one makes the sync client `clear()` the shared cache and **queue** (`refreshSession`: different user or household).

**Workaround in the UI (sprint 3).** Each server gets `secureStorage` keys `<key>:<ns>` and the IndexedDB database `synclife-sync-<ns>`, where `ns` is the first 128 bits of `SHA-256("synclife-server:" + normalised base URL)` (`namespacedSecureStorage`, `serverNamespace`). Tested in `switching.test.ts`: a failed sign-in elsewhere neither reads, sends nor replaces server A's token. Data written before this change under the old key and database is left in place, unused (nothing is deleted). No real deployment exists, so no real user is affected.

**Proposed change.** Do the same inside `createRemoteConnection` (key and default database derived from `baseUrl`), so every client of `@synclife/sync` is safe by default. The UI then drops its wrapper.

## 3. OCR engine errors: typed reasons (ISS-028; add to rota-003 / platform-005)
**Problem.** `OcrEngine.recognize` returns `invalid` or `unknown` with free text. The UI must tell the user, differently: the engine **could not start** (assets missing, blocked by CSP, WebAssembly failed to compile), the engine **timed out**, the read was **cancelled**, the image is **unreadable**, the image is **too large**. Today the worker engine says "Text recognition could not start." / "took too long." / "was cancelled." only in the message.

**Workaround in the UI (sprint 3).** `apps/ui/src/services/rotaReader.ts` keeps its own time-out and cancel (so it knows those two itself), checks size, type and declared dimensions before decoding, and falls back to matching today's messages to recognise "could not start". Unit tests: `apps/ui/tests/unit/ocr.test.ts`.

**Proposed change (additive).** `ContractError.reason` on engine failures: `engine_unavailable`, `timeout`, `cancelled`, `unreadable_image`, `image_too_large`. The UI already reads these reasons first. Optionally, `OcrEngine.prepare?(signal): Promise<Result<void>>` so a shell can load assets before the first photo, and the UI can show "getting text recognition ready" separately from "reading".

## 4. Contract rule 2 and import undo (ISS-031, for C and D)
Rule 2 refuses `applyBatch` offline, so an import undo cannot be queued in the sync client. The UI now keeps such an undo **pending** (one operation ID, no optimistic change) and runs it after reconnect, once this device's queue has replayed. If C changes rule 2 so batches queue offline, the UI needs only this: the optimistic result of a queued restore must carry every field (notes and location included), because the UI compares the calendar after undo with what it was before the import before saying "back as it was". A `test.todo` in `apps/ui/tests/unit/undo.test.ts` covers the single-event case.
