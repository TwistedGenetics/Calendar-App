# Shared interface contract — v0.1 proposal
Lead turns this into versioned TypeScript types and runtime validators before fan-out. No agent invents incompatible models. IDs UUID strings; instants ISO 8601 UTC; zone IANA string; local dates YYYY-MM-DD. Use discriminated union for timed events (start/end instants + zone) and all-day events (start date inclusive, end date exclusive + zone). No implicit conversion of local times, especially DST. Event includes id, householdId, calendarId, title, kind, location?, notes?, breakMinutes?, recurrence?, revision, createdBy, updatedBy, timestamps and deletedAt?. Calendar includes id, householdId, kind work/family, ownerId (required for work), name, color. Household membership resolved from authenticated server identity, not caller-supplied role. Exactly two work calendars and one family calendar per household.
## Module boundaries
Calendar engine: validate event; expand recurrence in window; detect clashes; calculate availability from events, known rota coverage and buffers; calculate work hours. Pure functions, deterministic fixtures, no network.
Repository adapter: list events(window, calendar IDs); create/update/delete with expected revision and operation ID; subscribe to changes with cursor; return typed errors (unauthorized, invalid, conflict, offline, unknown). Durable queue/replay, tombstones, idempotency and conflict resolution belong to sync; server revalidates authorization. Mock adapter follows same observable interface.
Rota adapter: extract(input, template) -> DraftBatch with source fingerprint, candidate shifts, per-field evidence/confidence, unresolved required fields and warnings; compare(batch, existing) -> proposed additions/updates/possible cancellations; approve via explicit user action -> atomic repository batch, own work calendar only. No automatic deletions or fabricated fields. Undo via revision-aware inverse operations.
UI consumes adapters and engine through shared types, no direct database access. Platform provides camera/file picker, secure token storage, notifications and packaging interfaces. All errors surfaced accessibly; never log tokens or rota content.
## Contract tests
Cross-stream fixtures for overnight shifts, DST, recurrence exceptions, unknown availability, unauthorized writes, duplicate imports, conflicting edits, retries, offline replay and deletes. Lead owns fixtures shared between modules and coordinates schema changes. Real backend provider and costs remain provisional.

## Contract v0.3 notes (sprint 4)

The types are in `packages/contracts`; the compatibility tests are in `packages/contracts/tests/v03.test.ts`; the plan is `docs/contract-proposals/LEAD-v0.3-PLAN.md`.

**ICS extension properties** (engine export and import; other apps ignore them):

| Property | Meaning |
| --- | --- |
| `X-SYNCLIFE-EVENT-ID` | the event's UUID; re-importing the file updates the same event instead of duplicating it |
| `X-SYNCLIFE-KIND` | `EventKind` |
| `X-SYNCLIFE-ZONE` | IANA zone the event was planned in |
| `X-SYNCLIFE-SHIFT-CODE` | the employer's shift code |
| `X-SYNCLIFE-BREAK-MINUTES` | unpaid break in minutes |
| `X-SYNCLIFE-LEAVE-COVERS-WORK` | `TRUE`/`FALSE`: the owner confirmed this all-day leave replaces work (ISS-060). Files from other apps never carry it, so it is never inferred. |

**Rules:**
- **Predictions are never events.** Projected rota patterns (`projectPattern`) and ranked Together Time windows are suggestions only. They become events only when a person confirms them.
- **Connections (ui-007).** Switching household connection is transactional: the current household stays active until the new sign-in succeeds. Credentials and caches are namespaced per server origin (ISS-052, ui-008).
- **Offline restore (sync-004).** A restore made offline is queued like any other write. If it meets a newer revision it becomes a conflict (`local: { kind: 'restore' }`), never a silent overwrite.
- **Retention (ADR-021).** Deleted events can be restored for `Session.retention.deletedEventDays` (default 30). After that the restore fails with `restore_expired`.
