// @synclife/sync - Stream C. Public API (documented in packages/sync/README.md).
//
//  Backend (authoritative, in-process simulation of the hosted server):
//    createMemoryBackend({ seed, clock })   -> MemoryBackend (token-authenticated BackendApi)
//    createFixtureSeed()                     -> BackendSeed built from @synclife/contracts/fixtures
export const SYNC_PACKAGE_STATUS = 'backend' as const;

export { createMemoryBackend } from './backend/memory-backend';
export { createFixtureSeed, SYNC_IDS } from './backend/fixture-seed';
export type {
  AcceptInviteInput,
  AccessToken,
  AccountInfo,
  AuthFailureReason,
  BackendApi,
  BackendSeed,
  CalendarSetup,
  CreateHouseholdInput,
  CreateInviteInput,
  HouseholdStatus,
  InviteFailureReason,
  InviteTicket,
  MemoryBackend,
  MemoryBackendOptions,
  SeedHousehold,
  SeedInvite,
  SeedUser,
} from './backend/types';

export { CLEARABLE_KEYS, PATCHABLE_KEYS, decodePatch, encodePatch } from './validation';
export type { WireBatch, WireBatchOperation, WirePatch } from './validation';

