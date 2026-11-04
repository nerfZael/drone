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
  const info = await source.stat(path);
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
