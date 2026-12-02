# sync-003: backup adapter, reason registry and restore conflicts

Stream C (Sync), against contract v0.2.0. Status: **proposed**, needs lead review. All changes are additive.

## 1. `BackupAdapter` (spec: "JSON backup; test restore")
The sync package implements it today as `connection.backup` (outside the contract), so the UI mock cannot implement the same interface.

```ts
export interface HouseholdBackup {
  format: 'synclife.household-backup'; version: 1; exportedAt: Instant; exportedBy: UserId;
  household: { id: HouseholdId; name: string; createdAt: Instant };
  members: { userId: UserId; displayName: string; initials: string }[];
  calendars: Calendar[]; events: CalendarEvent[]; // tombstones included
}
export interface RestoreSummary { restoredEvents: number; tombstonedEvents: number; unchangedEvents: number; renamedCalendars: number; skippedCalendars: CalendarId[] }
export interface BackupAdapter {
  exportHousehold(): Promise<Result<HouseholdBackup>>;
  /** Only calendars the caller may write; non-destructive (tombstones); server-managed fields never come from the file. */
  restoreHousehold(backup: HouseholdBackup): Promise<Result<RestoreSummary>>;
}
```
Impact: UI (export/restore screens, mock), lead (types and fixtures). No change for engine, rota or platform.

## 2. Registry of `ContractError.reason` values
`reason` is a free string. Proposal: a documented union (still `string`-compatible) so the UI can map reasons to copy: `invalid_token`, `invalid_credentials`, `signup_refused`, `not_a_member`, `household_not_paired`, `membership_revoked`, `already_member`, `invite_not_found`, `invite_expired`, `invite_used`, `invite_revoked`, `self_invite`, `household_full`, `household_not_pending`, `forbidden`, `revision_mismatch`, `event_deleted`, `not_deleted`, `id_in_use`, `operation_id_reused`, `invalid_cursor`, `rate_limited`, `body_too_large`, `unsupported_media_type`, `malformed_json`, `origin_not_allowed`, `backup_format`, `backup_other_household`.
Rate limiting uses `code: 'unknown'` (temporary; the client keeps its queue and retries) with `reason: 'rate_limited'`. Alternative for review: a new `ErrorCode` `'rate_limited'`.

## 3. Conflicts of a plain `restoreEvent`
`ConflictRecord.local` has no `restore` form, so the client returns restore conflicts to the caller without recording them (restore is online-only, so the caller always sees the error). Option for review: add `{ kind: 'restore' }` to `ConflictRecord.local`.

## 4. Later, after owner decisions (not for v0.3 unless approved)
`AuthAdapter.changePassword`, `requestPasswordReset` (needs an e-mail provider), `deleteAccount`; optional session refresh. `PairingAdapter.createHousehold` could accept an optional `familyCalendar` (the server already does; default "Family", `#32B99B`).
