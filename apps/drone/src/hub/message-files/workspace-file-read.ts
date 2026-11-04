import crypto from 'node:crypto';
/** A workspace's guarded file reader, as `CompanionWorkspaceService.fileSource` gives it. */
export type WorkspaceFileSource = {
  stat(path: string): Promise<{ type?: string; size?: number | string } | null | undefined>;
  readChunk(path: string, offset: number, length: number): Promise<{ dataBase64?: string } | null | undefined>;
};

/** A file read for a message: where it is, and its bytes unless it is over the size asked for. */
export type WorkspaceFileRead = {
  workspaceId: string;
  workspaceName: string;
  path: string;
  name: string;
  size: number;
  /** Null when the file is larger than the read allowed. */
  bytes: Buffer | null;
};

const CHUNK = 1024 * 1024;

/** Reads `path` whole in chunks, or only its size when it is over `maxBytes`. Throws when it is not a file. */
export async function readSourceFile(
  source: WorkspaceFileSource,
  path: string,
  maxBytes: number,
): Promise<{ size: number; bytes: Buffer | null }> {
  const info = await source.stat(path).catch((error) => {
    // Said plainly: the workspace's own wording ("transfer source was not found") means nothing to a reader.
    if (/not found|ENOENT|no such file/i.test(String((error as Error)?.message ?? error))) return null;
    throw error;
  });
  if (!info) throw new Error(`${path} does not exist.`);
  if (info?.type === 'directory') throw Object.assign(new Error(`${path} is a folder.`), { code: 'IS_DIRECTORY' });
  if (info?.type !== 'file') throw new Error(`${path} is not a file.`);
  const size = Number(info.size) || 0;
  if (size > maxBytes) return { size, bytes: null };
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < size; ) {
    const chunk = await source.readChunk(path, offset, Math.min(CHUNK, size - offset));
    const bytes = Buffer.from(String(chunk?.dataBase64 ?? ''), 'base64');
    if (!bytes.length) break;
    chunks.push(bytes);
    offset += bytes.length;
  }
  return { size, bytes: Buffer.concat(chunks) };
}

export function fileNameOf(path: string): string {
  return path.split('/').filter(Boolean).pop() || path;
}

/** A workspace's guarded file writer, as `CompanionWorkspaceService.fileDestination` gives it. */
export type WorkspaceFileDestination = {
  createDirectory(path: string): Promise<void>;
  prepareFile(input: { path: string; transferId: string; size: number; overwrite: boolean }): Promise<{ offset: number }>;
  writeChunk(input: { path: string; transferId: string; offset: number; dataBase64: string }): Promise<{ offset: number }>;
  commitFile(input: { path: string; transferId: string; size: number; overwrite: boolean }): Promise<void>;
  abortFile?(input: { path: string; transferId: string }): Promise<void>;
};

const WRITE_CHUNK = 128 * 1024;

/** Writes `bytes` to `path` (its folders made first), in chunks; refuses to replace a file unless `overwrite`. */
export async function writeDestinationFile(
  destination: WorkspaceFileDestination,
  path: string,
  bytes: Buffer,
  overwrite: boolean,
): Promise<void> {
  const parts = path.split('/').filter(Boolean);
  for (let depth = 1; depth < parts.length; depth += 1) {
    await destination.createDirectory(`${path.startsWith('/') ? '/' : ''}${parts.slice(0, depth).join('/')}`);
  }
  const transferId = `message-file-${crypto.randomUUID()}`;
  const size = bytes.length;
  try {
    let { offset } = await destination.prepareFile({ path, transferId, size, overwrite });
    while (offset < size) {
      const chunk = bytes.subarray(offset, Math.min(size, offset + WRITE_CHUNK));
      ({ offset } = await destination.writeChunk({ path, transferId, offset, dataBase64: chunk.toString('base64') }));
    }
    await destination.commitFile({ path, transferId, size, overwrite });
  } catch (error) {
    await destination.abortFile?.({ path, transferId }).catch(() => undefined);
    throw error;
  }
}
