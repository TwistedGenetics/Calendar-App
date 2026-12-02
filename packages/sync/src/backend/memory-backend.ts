// Authoritative in-process backend: the shared domain core (src/core/core.ts)
// over an in-memory store. The self-hosted server (backend/server) runs the same
// core over node:sqlite, so both enforce exactly the same rules. Browser-safe, so
// the UI can run the whole stack locally as its demo backend.
import { createSyncCore } from '../core/core';
import { createMemoryStore } from '../core/memory-store';
import type { MemoryBackend, MemoryBackendOptions } from './types';

export function createMemoryBackend(options: MemoryBackendOptions = {}): MemoryBackend {
  return createSyncCore({ ...options, store: createMemoryStore() });
}
