// Encrypted key-value store for the main process. Values are encrypted with
// Electron safeStorage (on macOS the key lives in the login Keychain) and kept
// as base64 ciphertext in one JSON file under userData, written atomically with
// owner-only permissions. Plaintext never touches disk and is never logged.
import { PlatformError } from '@synclife/platform';
import type { SafeStorageLike } from './electron-api';

export interface SecureStoreFs {
  readFile(filePath: string): Promise<string>;
  writeFile(filePath: string, data: string, options: { mode: number }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
}

export interface SecureStoreDeps {
  filePath: string;
  safeStorage: SafeStorageLike;
  fs: SecureStoreFs;
  /** Linux only: Electron's selected backend; 'basic_text' means no real encryption. */
  storageBackend?: () => string;
}

export const MAX_SECURE_ENTRIES = 64;
const FILE_VERSION = 1;

interface StoreFile {
  v: number;
  entries: Record<string, string>;
}

export interface EncryptedStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

export function createEncryptedStore(deps: SecureStoreDeps): EncryptedStore {
  let chain: Promise<unknown> = Promise.resolve();
  let tmpCounter = 0;

  /** Serialises operations so concurrent writes cannot interleave. */
  const exclusive = <T>(op: () => Promise<T>): Promise<T> => {
    const next = chain.then(op, op);
    chain = next.catch(() => undefined);
    return next;
  };

  const assertEncryption = (): void => {
    if (!deps.safeStorage.isEncryptionAvailable() || deps.storageBackend?.() === 'basic_text') {
      throw new PlatformError('storage_unavailable', 'Secure storage is not available on this system');
    }
  };

  const load = async (): Promise<Record<string, string>> => {
    let text: string;
    try {
      text = await deps.fs.readFile(deps.filePath);
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') return {};
      throw new PlatformError('storage_unavailable', 'Secure storage could not be read');
    }
    try {
      const parsed = JSON.parse(text) as Partial<StoreFile>;
      if (parsed.v !== FILE_VERSION || typeof parsed.entries !== 'object' || parsed.entries === null) return {};
      const entries: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.entries)) if (typeof v === 'string') entries[k] = v;
      return entries;
    } catch {
      return {}; // unreadable file: treated as empty; the next write replaces it
    }
  };

  const save = async (entries: Record<string, string>): Promise<void> => {
    const tmp = `${deps.filePath}.${process.pid}.${++tmpCounter}.tmp`;
    const data = JSON.stringify({ v: FILE_VERSION, entries } satisfies StoreFile);
    try {
      await deps.fs.writeFile(tmp, data, { mode: 0o600 });
      await deps.fs.rename(tmp, deps.filePath);
    } catch {
      await deps.fs.unlink(tmp).catch(() => undefined);
      throw new PlatformError('storage_unavailable', 'Secure storage could not be written');
    }
  };

  return {
    get: (key) =>
      exclusive(async () => {
        assertEncryption();
        const cipher = (await load())[key];
        if (cipher === undefined) return null;
        try {
          return deps.safeStorage.decryptString(Buffer.from(cipher, 'base64'));
        } catch {
          return null; // e.g. the Keychain key was reset; the entry is unusable
        }
      }),
    set: (key, value) =>
      exclusive(async () => {
        assertEncryption();
        const entries = await load();
        if (!(key in entries) && Object.keys(entries).length >= MAX_SECURE_ENTRIES) {
          throw new PlatformError('storage_unavailable', 'Secure storage is full');
        }
        entries[key] = deps.safeStorage.encryptString(value).toString('base64');
        await save(entries);
      }),
    delete: (key) =>
      exclusive(async () => {
        const entries = await load();
        if (!(key in entries)) return;
        delete entries[key];
        await save(entries);
      }),
    clear: () =>
      exclusive(async () => {
        try {
          await deps.fs.unlink(deps.filePath);
        } catch (error) {
          if ((error as { code?: unknown }).code !== 'ENOENT') {
            throw new PlatformError('storage_unavailable', 'Secure storage could not be cleared');
          }
        }
      }),
  };
}
