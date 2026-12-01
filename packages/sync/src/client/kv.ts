// Minimal persistent key-value interface for the client cache and operation queue.
// Platform implementations (IndexedDB, SQLite, Capacitor Preferences, an
// encrypted file in Electron) only need these four async methods. Access tokens
// never go here: they belong in PlatformServices.secureStorage.

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** All keys starting with `prefix`. */
  keys(prefix: string): Promise<string[]>;
}

export interface MemoryKeyValueStore extends KeyValueStore {
  /** Test helper: copy of everything stored (simulates inspecting the device's disk). */
  snapshot(): Record<string, string>;
  /** Test helper: number of `set` calls so far. */
  readonly writes: number;
}

/** In-memory store. Survives client restarts within a process (pass the same instance to a new client). */
export function createMemoryKeyValueStore(initial: Record<string, string> = {}): MemoryKeyValueStore {
  const data = new Map<string, string>(Object.entries(initial));
  let writes = 0;
  return {
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      writes += 1;
      data.set(key, value);
    },
    async delete(key) {
      data.delete(key);
    },
    async keys(prefix) {
      return [...data.keys()].filter((k) => k.startsWith(prefix));
    },
    snapshot() {
      return Object.fromEntries(data);
    },
    get writes() {
      return writes;
    },
  };
}
