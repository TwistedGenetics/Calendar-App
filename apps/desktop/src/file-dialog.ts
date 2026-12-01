// Native "Open" dialog for the main process. The renderer never supplies a path:
// the user chooses the file, and main checks type, size and content before
// sending the bytes back over IPC.
import path from 'node:path';
import {
  contentMatchesMimeType,
  DEFAULT_MAX_FILE_BYTES,
  extensionsForMimeTypes,
  PlatformError,
  resolveAcceptedMimeType,
  sanitizeFileName,
  type BridgeFile,
} from '@synclife/platform';
import type { OpenDialogOptionsLike } from './electron-api';

export interface FileDialogDeps {
  showOpenDialog(options: OpenDialogOptionsLike): Promise<{ canceled: boolean; filePaths: string[] }>;
  stat(filePath: string): Promise<{ size: number; isFile(): boolean }>;
  readFile(filePath: string): Promise<Uint8Array>;
  maxBytes?: number;
}

export function buildOpenDialogOptions(acceptMimeTypes: readonly string[]): OpenDialogOptionsLike {
  return {
    title: 'Choose a file',
    buttonLabel: 'Choose',
    properties: ['openFile'],
    filters: [{ name: 'Supported files', extensions: extensionsForMimeTypes(acceptMimeTypes) }],
  };
}

/** acceptMimeTypes must already be normalised (normalizeAccept). */
export async function pickFileWithDialog(deps: FileDialogDeps, acceptMimeTypes: string[]): Promise<BridgeFile | null> {
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_FILE_BYTES;
  const result = await deps.showOpenDialog(buildOpenDialogOptions(acceptMimeTypes));
  const filePath = result.filePaths[0];
  if (result.canceled || !filePath) return null;
  const name = sanitizeFileName(path.basename(filePath));
  const mimeType = resolveAcceptedMimeType(name, '', acceptMimeTypes);
  let info: { size: number; isFile(): boolean };
  try {
    info = await deps.stat(filePath);
  } catch {
    throw new PlatformError('internal', 'The selected file could not be read');
  }
  if (!info.isFile()) throw new PlatformError('unsupported_type', 'Please choose a file');
  if (info.size > maxBytes) throw new PlatformError('file_too_large', 'File is too large');
  let data: Uint8Array;
  try {
    data = await deps.readFile(filePath);
  } catch {
    throw new PlatformError('internal', 'The selected file could not be read');
  }
  if (data.byteLength > maxBytes) throw new PlatformError('file_too_large', 'File is too large');
  if (!contentMatchesMimeType(data, mimeType)) {
    throw new PlatformError('unsupported_type', 'File content does not match its type');
  }
  return { name, mimeType, size: data.byteLength, data };
}
