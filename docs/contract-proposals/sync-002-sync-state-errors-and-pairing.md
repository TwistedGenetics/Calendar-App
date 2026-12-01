# Contract proposal sync-002: rejected operations, error reasons, feed paging and pairing

**Stream:** C (Sync). **Status:** proposed, for lead review. **Contract:** v0.1.0 to v0.2.0 (additive).

## Problems

1. **Permanent failures during background replay.** `SyncState` has `conflicts`, but no place for a queued write that the server refuses for another reason (for example permission removed while offline, or a queued rota-import batch whose revisions changed). It cannot be retried, and `ConflictRecord` does not fit (it needs a single `remote` event). Today sync exposes these through `SyncClient.getRejectedOperations()` outside the contract.
2. **Machine-readable reasons.** `unauthorized` covers very different situations the UI must handle differently: expired token (sign in again, keep the queue), membership revoked (wipe the cache), invite expired/used/self/full. Sync currently puts a stable reason in `issues: [{ path: 'auth' | 'invite', message: <reason> }]`.
3. **Feed paging.** `ChangeSet` has no way to say "more to come"; a first pull of a large household is one response.
4. **Pairing is not in the contract.** Households, invites and revocation are specified (SPECIFICATION.md) but no interface exists for the UI's pairing screens.

## Proposed change

```ts
// repository.ts
export interface RejectedOperation {
  operationId: OperationId;
  kind: 'create' | 'update' | 'delete' | 'batch';
  eventIds: EventId[];
  error: Omit<ContractError, 'current'>;
  rejectedAt: Instant;
}
export interface SyncState {
  // existing fields...
  rejected: RejectedOperation[];          // until dismissed
  authProblem?: 'invalid_token' | 'membership_revoked' | 'household_not_paired';
}
export interface RepositoryAdapter {
  // existing methods...
  dismissRejected(operationId: OperationId): Promise<void>;
  clear(): Promise<void>;                 // sign-out: wipe cache and queue
}
export interface ChangeSet {
  // existing fields...
  hasMore?: boolean;                      // pull again with `cursor` until false
}

// primitives.ts
export interface ContractError {
  // existing fields...
  reason?: string;                        // stable machine-readable reason, e.g. 'invite_expired'
}

// pairing.ts (new)
export interface PairingAdapter {
  getAccount(): Promise<Result<AccountInfo>>;
  createHousehold(input: CreateHouseholdInput): Promise<Result<AccountInfo>>;
  createInvite(input?: { ttlMinutes?: number }): Promise<Result<{ code: string; expiresAt: Instant }>>;
  acceptInvite(input: { code: string; workCalendar: { name: string; color: HexColor } }): Promise<Result<Session>>;
  revokeInvite(code: string): Promise<Result<null>>;
  leaveHousehold(): Promise<Result<null>>;
  removePartner(): Promise<Result<null>>;
}
```

`AccountInfo`, `CreateHouseholdInput` and the reason lists can be lifted from `packages/sync/src/backend/types.ts`.

## Impact

- **Sync:** maps its existing `getRejectedOperations`, `issues` reasons and backend pairing calls onto these types; small change.
- **UI:** gains a contract for the sync banner (rejected changes, "sign in again") and the pairing/invite screens; the mock adapter adds empty `rejected` and no-op `dismissRejected` / `clear`.
- **Rota import:** can show "this import could not be saved, compare again" from `rejected`.
- **Platform:** none (tokens stay in `SecureStorage`).
