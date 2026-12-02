# Contract v0.3.0: lead consolidation plan (DRAFT for ChatGPT review)

**Status:** draft. ChatGPT review 01 (`fb58de2`) approved drafting a consolidated v0.3, not unconditional acceptance (ISS-035). Nothing below is adopted until reviewed. v0.2.0 stays in force.

**Principles** (as for v0.2):
- **Additive only.** Every v0.2 payload must still parse under the v0.3 validators, and every v0.2 producer stays valid.
- **One owner per type.** Types live in `@synclife/contracts`; packages re-export them, and duplicates are deleted.
- **Explicitly versioned.** `CONTRACT_VERSION` becomes `0.3.0`, and the database migrations are numbered and tested.
- **Each change ships with zod validators, fixtures and tests.**

## Inputs

| Proposal | Stream | Disposition |
| --- | --- | --- |
| engine-003 §1 (CalendarEngineV3 with Sprint 2 functions) | B | **Adopt** (items 5) |
| engine-003 §2 (`EventSource.type: 'ics-import'`) | B | **Adopt** (item 6), with a DB migration |
| engine-003 §3 (absences never block) | B | **Superseded** by review 01 ruling (ISS-043): unknown coverage stays unknown; a timed absence frees time only with confirmed coverage and explicit absence semantics. Awaits engine-004 (sprint 3) |
| engine-003 §4 (ICS X- properties) | B | **Adopt** as documentation in `docs/INTERFACES.md` |
| engine-003 §5 (`DayAvailability.wake` required) | B | **Defer** to 1.0 (making an optional field required breaks v0.2 producers) |
| engine-003 §6 (predictions are not events) | B | **Adopt** as a documented rule in `docs/INTERFACES.md` |
| ui-005 (engine function shapes) | A | **Superseded** by engine-003 §1 (the engine's real signatures); the UI adapter `engineExtras.ts` stays |
| sync-003 §1 (`BackupAdapter`) | C | **Adopt** (item 8) |
| sync-003 §2 (error reason registry) | C | **Adopt** as a documented union `KnownErrorReason` while `ContractError.reason` stays `string` (item 9); rate limiting stays `code: 'unknown'`, `reason: 'rate_limited'` |
| sync-003 §3 (restore conflicts) | C | **Adopt** `ConflictRecord.local` `{ kind: 'restore' }` (item 10); needed for SL-DATA-001 offline undo |
| sync-003 §4 (password reset, delete account, refresh) | C | **Not in v0.3**: owner decisions (account lifecycle, session lifetime) |
| platform-004 §1 (`AppInstallService`) | E | **Adopt** as optional `PlatformServices.install` (item 11) |
| platform-004 §2 (HttpOnly refresh cookie) | E/C | **Not in v0.3**: owner decision on session lifetime; recorded as the preferred design |
| platform-004 §3 (WASM for browser OCR) | E | **Handled by ADR-014** (conditionally approved); no contract type |
| platform-005 + rota-003 §1 (OCR engine boundary) | E, D | **Adopt, deduplicated** (item 1) |
| rota-003 §2 (`DraftBatch.page`) | D | **Adopt** (item 2) |
| rota-003 §3 (`ShiftCodeDef.aliases`) | D | **Adopt** (item 3) |
| ui-006 §1 (markers in compare) | A | **Done** in sprint 2 (ADR-015); no type change |
| ui-006 §2 (day-per-row personal rotas) | A | **Done** by Stream D (personal multi-week grids, `655861b`); no type change |
| ui-006 §3 (`FieldEvidence.source`) | A | **Adopt** (item 4) |
| ui-006 §4 (restore in undo) | A | **Done** (rota-002 in v0.2) |
| ui-007 (connection coordination) | A | No type change; recorded in `docs/INTERFACES.md` |

## Changes

### 1. OCR engine boundary (rota-003 §1 + platform-005, deduplicated)
Move these into `rota.ts`. `rota-import` re-exports them; `apps/mobile` deletes its `NativeOcrEngine`.

```ts
export interface OcrPixels { width: number; height: number; channels: 1 | 4; data: Uint8Array | Uint8ClampedArray }
export interface OcrImage { bytes: Uint8Array; mimeType: string; pixels?: OcrPixels }
export interface OcrRecognizeOptions { signal?: AbortSignal; /** the image was already straightened and cleaned */ preprocessed?: boolean }
export interface OcrEngine {
  /** Short identifier for reports; never document content. */
  readonly name: string;
  /** Reads `pixels` directly (no PNG encoding needed). */
  readonly acceptsPixels?: boolean;
  /** false: word confidence is a fixed placeholder, not a measurement (ML Kit today). */
  readonly reportsConfidence?: boolean;
  /** Extra input types the engine decodes itself, e.g. ['image/heic'] for Apple Vision. */
  readonly acceptsMimeTypes?: readonly string[];
  /** Boxes in pixels, origin top-left, of the upright image (EXIF orientation applied). Never throws; honours signal. */
  recognize(image: OcrImage, options?: OcrRecognizeOptions): Promise<Result<OcrDocument>>;
  dispose?(): Promise<void>;
}
```

Rules, documented on the types:
- coordinates as in the comment above;
- confidence is 0..1;
- when `reportsConfidence === false`, rota-import does not use OCR confidence for the low-confidence flag (parsing evidence still flags);
- on-device only; no network.

### 2. `DraftBatch.page?: { width: number; height: number; kind: 'source' | 'normalised' | 'pdf' }`
This states which image the evidence boxes refer to. Batches are device-local, so there is no database impact.

### 3. `ShiftCodeDef.aliases?: string[]`
- At most 10 aliases, each at most 12 characters, unique across the template after normalisation, and no alias may equal another code.
- Matching uses aliases; events keep the canonical code.
- Templates are private (`shared: false`). If templates are ever synced, this needs a schema change; today it needs none.

### 4. `FieldEvidence.source?: 'printed' | 'template' | 'user' | 'inferred'`
Machine-readable provenance. The UI stops matching note wording.

### 5. `CalendarEngineV3 extends CalendarEngineV2`
This adds:
- `findNextTogetherWindow`
- `rankTogetherWindows`
- `exportCalendarIcs`
- `importIcs`
- `detectShiftPattern`
- `projectPattern`

Their types move verbatim from the engine, with docs. engine-004 (sprint 3) adds whatever absence-semantics fields it needs. `UiEngine` may widen.

### 6. `EventSource.type: 'ics-import'`
- Uses `importBatchId` and `sourceFingerprint` (a hash of the file, never its content).
- **Migration:**
  - PostgreSQL `0003` (additive): widen the check constraint;
  - SQLite server schema version +1, applied by the server at start with an automatic backup first (CLAUDE.md: no destructive migration without backup; this one is not destructive, but the backup is taken anyway).

### 7. Documentation in `docs/INTERFACES.md`
- ICS `X-SYNCLIFE-*` properties;
- predictions are never events until confirmed;
- ui-007 connection notes.

### 8. `BackupAdapter`, `HouseholdBackup`, `RestoreSummary` (sync-003 §1)
Restore is non-destructive and owner-scoped. Server-managed fields never come from the file.

### 9. `KnownErrorReason` union (sync-003 §2)
A documented list. `ContractError.reason` stays `string`, so unknown reasons from newer servers are tolerated.

### 10. `ConflictRecord.local` gains `{ kind: 'restore' }`
Needed so that an offline undo which meets a partner's edit is recorded and explained, never silently overwritten (SL-DATA-001, ISS-031).

### 11. `PlatformServices.install?: AppInstallService` (platform-004 §1)
Optional. Any install or update affordance in the UI must follow the approved-baseline rules.

## Versioning and migration tests (required before adoption)
1. **Backward parsing:** every v0.2 fixture, and a captured v0.2 payload of each wire type, parses under the v0.3 validators. Strict objects only gain optional keys.
2. **Forward guard:** a v0.3 payload with only v0.2 fields parses under v0.2 (proves additivity).
3. **Database:**
   - PostgreSQL `0003` is applied over a `0002` database that holds synthetic data; the RLS suite then runs and the data is unchanged.
   - A SQLite server database created by the v0.2 server upgrades at start: a backup file is written first, `PRAGMA user_version` is bumped, rows are preserved, and a restart is a no-op.
   - Downgrade is not supported and is refused with a clear message.
4. **`CONTRACT_VERSION`:** `0.3.0` is asserted in the contract tests. The server reports its contract version in `/v1/health`. A client warns on a major mismatch.

## Order of work (after review)
1. Lead lands the contracts, validators, fixtures and the version tests.
2. Streams adopt in parallel:
   - D and E: OCR types;
   - B: engine V3;
   - C: backup, reasons, restore conflict, migrations;
   - A: provenance and install.
3. Duplicates are deleted only after adoption.

## Open for the reviewer
- Error reasons: is a reason registry (with `rate_limited` as a reason) acceptable, or do you prefer a new `ErrorCode`?
- Should `acceptsMimeTypes` be in v0.3? It would mean rota-import accepts HEIC only when the injected engine declares it.
- Should engine-004's absence fields be folded into this version, or wait for v0.4?

---

# v0.3.0: implementation shape (sprint 4)

**Authority.** ChatGPT's sprint 3 review (relayed by the owner, 2 Dec 10:39) conditionally approved v0.3 for implementation, with backward-compatibility and migration testing. sync-004 and ui-008 are approved. All-day leave overrides shifts only when explicitly confirmed, and deleted-event retention must be bounded and documented. Names below are final; streams code against them.

**Ownership.** The lead lands every file in `packages/contracts` **except `engine.ts`**. Stream B moves the engine types into `engine.ts` (items 5 and 12) and touches no other contracts file.

## Additive items

| # | Item | Shape | Implemented by |
|---|---|---|---|
| 1 | OCR boundary (rota.ts) | `OcrPixels`, `OcrImage`, `OcrRecognizeOptions`, `OcrEngine` as in item 1 above. `OcrFailureReason = 'engine_unavailable' \| 'engine_failed' \| 'timeout' \| 'cancelled' \| 'unreadable_image' \| 'image_too_large' \| 'image_too_small' \| 'unsupported_type'` (ui-008), returned as `ContractError.reason`. | Lead; adopted by D, E, A |
| 2 | `DraftBatch.page?` | `{ width: number; height: number; kind: 'source' \| 'normalised' \| 'pdf' }` | Lead; D |
| 3 | `ShiftCodeDef.aliases?` | `string[]` (at most 10, each at most 12 characters, unique, never another code) | Lead; D |
| 4 | `FieldEvidence.source?` | `'printed' \| 'template' \| 'user' \| 'inferred'` | Lead; D, A |
| 5 | `CalendarEngineV3` | Sprint 2/3 engine functions and their types, plus `explainAbsences`. Optional `eventTime`/`absenceEventId` on `event-starts`/`event-ends` reasons (engine-004). | **Stream B** |
| 6 | `EventSource.type` adds `'ics-import'` | Migrations: PostgreSQL `0003`; SQLite server schema version +1 with a backup file first | Lead (type); C (migrations) |
| 7 | `BackupAdapter`, `HouseholdBackup`, `RestoreSummary` | As in `packages/sync/src/backend/types.ts`. `BackupAdapter { exportHousehold(): Promise<Result<HouseholdBackup>>; restoreHousehold(backup: HouseholdBackup): Promise<Result<RestoreSummary>> }` | Lead; C |
| 8 | `KnownErrorReason` | Documented union: sync and server reasons (including `rate_limited`, `server_busy`, `https_required`, `restore_expired`, `session_expired`, `device_key_mismatch`), transport reasons (`device_offline`, `network`, `timeout`, `server_error`, `bad_response`; ui-008), and `OcrFailureReason`. `ContractError.reason` stays `string`. Optional `ContractError.status?: number` (HTTP status, transport only). | Lead; C, A |
| 9 | Restore conflicts and offline restore (sync-004) | `ConflictRecord.local` adds `{ kind: 'restore' }`. Repository rule 2 changes: an offline `restoreEvent` is validated locally, applied optimistically, queued durably and returns the optimistic event. A restore that meets a newer revision is recorded as a conflict and never overwrites. | Lead (type and rule text); C |
| 10 | Deleted-event retention | `Session.retention?: { deletedEventDays: number }`. Restoring a purged tombstone returns `not_found` with reason `restore_expired`. Default 30 days, server-configurable, documented (ADR-021). | Lead; C, A, D |
| 11 | Persistent sign-in | `AuthAdapter.resumeSession?(): Promise<Result<AuthSession \| null>>`. `signIn`/`signUp` inputs gain `persist?: boolean`. `AuthSession` gains `persistent?: boolean` and `renewableUntil?: Instant`. `SecureStorage.protection?: 'hardware' \| 'os' \| 'non-extractable-key' \| 'memory'`. The UI offers "stay signed in" only when protection is not `memory` (ADR-020). | Lead; C, E, A |
| 12 | All-day leave confirmation | Event field `leaveCoversWork?: boolean` (clearable), also on `Occurrence` (copied by `expandEvents` only when true; Stream B request). Meaningful only on an all-day `leave` event on a work calendar. `true` means the owner confirmed the leave replaces work recorded on those dates; absent or `false` is conservative (work stays busy). Unknown coverage stays unknown. | Lead (model and schemas); **B** (engine); A (editor); D (rota review may set it only on explicit confirmation) |
| 13 | `PlatformServices.install?: AppInstallService` | `AppInstallState` and `AppInstallService` as in platform-004 | Lead; E, A |
| 14 | `CONTRACT_VERSION = '0.3.0'` | The server reports `contractVersion` in `/v1/health`. A client warns on a major mismatch. | Lead; C |

## Required tests (before streams adopt)

- **Backward parsing:** every v0.2 fixture and a captured v0.2 payload of each wire type parse under the v0.3 validators.
- **Forward guard:** a frozen copy of the v0.2 validators parses v0.3 payloads that carry only v0.2 fields.
- **Strictness:** new optional keys are validated (types, bounds), and unknown keys are still refused.
- **Database:** migration tests belong to C, as listed in the plan above.
