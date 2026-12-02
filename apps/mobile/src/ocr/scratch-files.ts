// Private scratch copies of rota images for the native OCR call, written with
// @capacitor/filesystem into the app's cache directory (not backed up, not
// visible to other apps), under random names, and deleted after each call.
// purgeAll() removes leftovers after a crash; call it at app start.
import type { FilesystemLike, OcrScratchFiles } from './types';

export const OCR_SCRATCH_DIR = 'synclife-ocr';
/** @capacitor/filesystem Directory.Cache */
export const CACHE_DIRECTORY = 'CACHE';

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function randomName(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export interface CapacitorScratchFiles extends OcrScratchFiles {
  purgeAll(): Promise<void>;
}

export function createCapacitorScratchFiles(fs: FilesystemLike & { rmdir?(options: { path: string; directory: string; recursive: boolean }): Promise<void> }, name: () => string = randomName): CapacitorScratchFiles {
  const written = new Map<string, string>(); // file URL -> relative path
  return {
    async write(bytes, extension) {
      if (!/^[a-z0-9]{2,5}$/.test(extension)) throw new Error('Invalid extension');
      const id = name();
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw new Error('Invalid scratch name');
      const path = `${OCR_SCRATCH_DIR}/${id}.${extension}`;
      const { uri } = await fs.writeFile({ path, data: bytesToBase64(bytes), directory: CACHE_DIRECTORY, recursive: true });
      written.set(uri, path);
      return uri;
    },
    async remove(fileUrl) {
      const path = written.get(fileUrl);
      if (!path) return; // only ever deletes files this instance wrote
      written.delete(fileUrl);
      await fs.deleteFile({ path, directory: CACHE_DIRECTORY });
    },
    async purgeAll() {
      written.clear();
      await fs.rmdir?.({ path: OCR_SCRATCH_DIR, directory: CACHE_DIRECTORY, recursive: true }).catch(() => undefined);
    },
  };
}
