import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CHAT_ATTACHMENT_POLICY, chatAttachmentKind, normalizeChatAttachmentMime } from '@drone/assistant-chat';
import { droneRootPath } from '../../host/paths';
import { normalizeChatImageAttachments } from '../chat-attachments';
import type { ChannelMessageAttachment } from './channel-model';

/**
 * Files sent with channel and direct messages, and copies of files they link: kept on the Hub under the channel's
 * folder, once per distinct content (`blobs/<sha256>`), and read back by the Hub UI (as files) and by member agents
 * (read_message_file). They go with the channel (into the archive when it is deleted).
 */
export function channelAttachmentsRoot(): string {
  return droneRootPath('channel-attachments');
}

const SAFE_SEGMENT = /^[A-Za-z0-9-]+$/;

function channelDir(root: string, channelId: string): string {
  if (!SAFE_SEGMENT.test(channelId)) throw new Error('invalid channel id');
  return path.join(root, channelId);
}

const BLOB = /^[0-9a-f]{64}$/;

/** Where a channel's files are kept, one copy per distinct content: the same file sent or linked again costs nothing. */
function blobPath(root: string, channelId: string, blob: string): string {
  if (!BLOB.test(blob)) throw new Error('invalid file id');
  return path.join(channelDir(root, channelId), 'blobs', blob);
}

/** How much the channels' files take, kept as they are added and removed (read from disk once). */
const usageByRoot = new Map<string, Promise<number>>();

async function folderBytes(folder: string): Promise<number> {
  let total = 0;
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(folder, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) total += await folderBytes(full);
    else if (entry.isFile()) total += (await fs.stat(full).catch(() => null))?.size ?? 0;
  }
  return total;
}

export function channelAttachmentsUsage(root = channelAttachmentsRoot()): Promise<number> {
  let usage = usageByRoot.get(root);
  if (!usage) {
    usage = folderBytes(root);
    usageByRoot.set(root, usage);
  }
  return usage;
}

function adjustUsage(root: string, delta: number): void {
  const usage = usageByRoot.get(root);
  if (usage) usageByRoot.set(root, usage.then((bytes) => Math.max(0, bytes + delta)));
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates the attachments as chat attachments are (types, count and sizes) and keeps each in the channel's store
 * by its content. The user's files come inline, or uploaded ahead of the message (`uploadId`, with the uploaded-file
 * limits); an agent's always inline. `quotaBytes`: what all channels' files may take together; past it, refused.
 */
export async function storeChannelAttachments(
  channelId: string,
  raw: unknown,
  root = channelAttachmentsRoot(),
  opts: { allowUploads?: boolean; quotaBytes?: number | null } = {},
): Promise<ChannelMessageAttachment[]> {
  const attachments = normalizeChatImageAttachments(raw, { allowUploads: opts.allowUploads === true });
  if (!attachments.length) return [];
  const blobs = path.join(channelDir(root, channelId), 'blobs');
  await fs.mkdir(blobs, { recursive: true });
  const stored: ChannelMessageAttachment[] = [];
  for (const attachment of attachments) {
    // Inline bytes, or a file uploaded ahead (up to 100 MB), which is streamed rather than held in memory.
    const inline = attachment.sourcePath ? null : Buffer.from(attachment.dataBase64 ?? '', 'base64');
    const { blob, size, head } = inline
      ? { blob: crypto.createHash('sha256').update(inline).digest('hex'), size: inline.length, head: inline.subarray(0, 8192) }
      : await hashFile(attachment.sourcePath!);
    const target = blobPath(root, channelId, blob);
    if (!(await exists(target))) {
      if (opts.quotaBytes != null) {
        const used = await channelAttachmentsUsage(root);
        if (used + size > opts.quotaBytes) {
          throw new Error(
            `Channel file storage is full (${formatSize(used)} of ${formatSize(opts.quotaBytes)}). ` +
              'Delete channels you no longer need, purge archived channel files in Settings → Archive, or raise the limit there.',
          );
        }
      }
      // Written aside and moved in, so a reader never sees half a file.
      const partial = `${target}.${process.pid}.${crypto.randomUUID()}.partial`;
      try {
        if (inline) await fs.writeFile(partial, inline, { mode: 0o600 });
        else {
          await fs.copyFile(attachment.sourcePath!, partial);
          await fs.chmod(partial, 0o600);
        }
        await fs.rename(partial, target);
      } catch (error) {
        await fs.rm(partial, { force: true }).catch(() => undefined);
        throw error;
      }
      adjustUsage(root, size);
    }
    stored.push({
      name: attachment.name,
      mime: attachment.mime,
      size,
      fileName: attachment.fileName,
      dir: 'blobs',
      blob,
      kind: sniffKind(attachment.mime, head),
    });
  }
  return stored;
}

/** A file's sha256, size and first 8 KB, read as a stream. */
async function hashFile(file: string): Promise<{ blob: string; size: number; head: Buffer }> {
  const hash = crypto.createHash('sha256');
  let size = 0;
  const chunks: Buffer[] = [];
  let headBytes = 0;
  const handle = await fs.open(file, 'r');
  try {
    for await (const chunk of handle.createReadStream()) {
      const buffer = chunk as Buffer;
      hash.update(buffer);
      size += buffer.length;
      if (headBytes < 8192) {
        chunks.push(buffer.subarray(0, 8192 - headBytes));
        headBytes += Math.min(buffer.length, 8192 - headBytes);
      }
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  return { blob: hash.digest('hex'), size, head: Buffer.concat(chunks) };
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

/**
 * Takes back files written for a message that was then refused. Kept by content, a file may be another message's
 * too: those stay, and the rest go with the channel.
 */
export async function discardChannelAttachments(channelId: string, attachments: readonly ChannelMessageAttachment[], root = channelAttachmentsRoot()) {
  for (const dir of new Set(attachments.filter((attachment) => !attachment.blob).map((attachment) => attachment.dir))) {
    if (!SAFE_SEGMENT.test(dir) || dir === 'blobs') continue;
    await fs.rm(path.join(channelDir(root, channelId), dir), { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Removes files of the channel no message keeps any more (`kept`: what its remaining messages keep), for a deleted
 * message's files; an empty store folder goes too.
 */
export async function removeUnkeptChannelFiles(
  channelId: string,
  blobs: readonly string[],
  kept: ReadonlySet<string>,
  root = channelAttachmentsRoot(),
): Promise<void> {
  for (const blob of new Set(blobs)) {
    if (kept.has(blob) || !BLOB.test(blob)) continue;
    const file = blobPath(root, channelId, blob);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat) continue;
    await fs.rm(file, { force: true });
    adjustUsage(root, -stat.size);
  }
  await fs.rmdir(path.join(channelDir(root, channelId), 'blobs')).catch(() => undefined);
}

/** A channel's files, gone with it (or moved to the archive by the caller first). */
export async function removeChannelAttachments(channelId: string, root = channelAttachmentsRoot()): Promise<void> {
  const folder = channelDir(root, channelId);
  const bytes = await folderBytes(folder);
  await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
  adjustUsage(root, -bytes);
}

/** A channel's files folder, for the archive to take; its bytes leave the channels' total. */
export async function takeChannelAttachmentsFolder(channelId: string, root = channelAttachmentsRoot()): Promise<{ folder: string; bytes: number } | null> {
  const folder = channelDir(root, channelId);
  if (!(await exists(folder))) return null;
  return { folder, bytes: await folderBytes(folder) };
}

export function forgetChannelAttachmentBytes(root: string, bytes: number): void {
  adjustUsage(root, -bytes);
}

/**
 * Cleans up channel files: folders of channels that no longer exist, and files in a channel's store that no message
 * keeps (a message refused after its files were written), once they are an hour old. Answers what was freed.
 */
export async function sweepChannelAttachments(
  kept: ReadonlyMap<string, ReadonlySet<string>>,
  root = channelAttachmentsRoot(),
): Promise<{ channels: number; files: number; bytes: number }> {
  let channels = 0;
  let files = 0;
  let bytes = 0;
  let entries: string[] = [];
  try {
    entries = await fs.readdir(root);
  } catch {
    return { channels, files, bytes };
  }
  const cutoff = Date.now() - 60 * 60_000;
  for (const channelId of entries) {
    if (!SAFE_SEGMENT.test(channelId)) continue;
    const blobsKept = kept.get(channelId);
    if (!blobsKept) {
      // No channels at all means the list could not be read: no folder is taken for that.
      if (kept.size === 0) continue;
      // A channel made after the list was read has a fresh folder: left for the next sweep.
      const folderStat = await fs.stat(path.join(root, channelId)).catch(() => null);
      if (!folderStat || folderStat.mtimeMs > cutoff) continue;
      const folderBytesGone = await folderBytes(path.join(root, channelId));
      await fs.rm(path.join(root, channelId), { recursive: true, force: true }).catch(() => undefined);
      adjustUsage(root, -folderBytesGone);
      channels += 1;
      bytes += folderBytesGone;
      continue;
    }
    const blobs = path.join(root, channelId, 'blobs');
    let names: string[] = [];
    try {
      names = await fs.readdir(blobs);
    } catch {
      continue;
    }
    for (const name of names) {
      if (blobsKept.has(name)) continue;
      const file = path.join(blobs, name);
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile() || stat.mtimeMs > cutoff) continue;
      await fs.rm(file, { force: true });
      adjustUsage(root, -stat.size);
      files += 1;
      bytes += stat.size;
    }
  }
  return { channels, files, bytes };
}

/** The stored bytes of one attachment of a message, found by its file name. */
export async function readChannelAttachment(
  channelId: string,
  attachments: readonly ChannelMessageAttachment[],
  fileName: string,
  root = channelAttachmentsRoot(),
): Promise<{ attachment: ChannelMessageAttachment; bytes: Buffer } | null> {
  const attachment = attachments.find((item) => item.fileName === fileName || item.name === fileName);
  if (!attachment) return null;
  let file: string;
  if (attachment.blob) {
    if (!BLOB.test(attachment.blob)) return null;
    file = blobPath(root, channelId, attachment.blob);
  } else {
    // Kept per message before files were kept by content.
    if (!SAFE_SEGMENT.test(attachment.dir) || attachment.fileName !== path.basename(attachment.fileName)) return null;
    file = path.join(channelDir(root, channelId), attachment.dir, attachment.fileName);
  }
  try {
    return { attachment, bytes: await fs.readFile(file) };
  } catch {
    return null;
  }
}

/**
 * A file an agent attaches from one of its workspaces, as the composers send them: an image by its extension, readable
 * UTF-8 (code, Markdown, logs) as text, anything else as a file.
 */
export function attachmentFromBytes(name: string, bytes: Buffer): { name: string; mime: string; size: number; dataBase64: string } {
  const image = normalizeChatAttachmentMime('', name);
  const head = bytes.subarray(0, 8192);
  const text = !image.startsWith('image/') && !hasControlBytes(head) && isUtf8Start(head);
  return {
    name,
    mime: image.startsWith('image/') ? image : text ? 'text/plain' : 'application/octet-stream',
    size: bytes.length,
    dataBase64: bytes.toString('base64'),
  };
}

/** Valid UTF-8, allowing a character cut off at the end of the sample. */
function isUtf8Start(bytes: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
    return true;
  } catch {
    return false;
  }
}

const TEXT_LIKE_MIME = /^(?:$|text\/|application\/(?:octet-stream|json|ld\+json|xml|x?-?yaml|toml|javascript|typescript|x-sh|x-shellscript|sql|graphql|x-ndjson|csv)\b)/i;

/**
 * An image by its type. A file typed as something specific and not text (a zip, a PDF) stays a file. Otherwise its
 * bytes decide: UTF-8 without control bytes is text, whatever type it came with, and is served as plain text.
 */
function sniffKind(mime: string, bytes: Buffer): 'image' | 'text' | 'file' {
  const declared = chatAttachmentKind({ mime });
  if (declared === 'image') return 'image';
  // Typed as something specific and not text (a zip, a PDF), it stays a file; text-like or untyped, the bytes decide.
  if (declared === 'file' && !TEXT_LIKE_MIME.test(mime)) return 'file';
  const head = bytes.subarray(0, 8192);
  return !hasControlBytes(head) && isUtf8Start(head) ? 'text' : 'file';
}

/** NUL and the other C0 controls that text does not carry (tab, newlines, form feed and escape aside). */
function hasControlBytes(bytes: Buffer): boolean {
  for (const byte of bytes) {
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d && byte !== 0x1b) return true;
  }
  return false;
}

/** A file read live (a linked file): its type as an attachment of it would have, and how a reader gets it. */
export function describeFileBytes(name: string, bytes: Buffer): { mime: string; kind: 'image' | 'text' | 'file' } {
  const { mime } = attachmentFromBytes(name, bytes.subarray(0, 8192));
  return { mime, kind: sniffKind(mime, bytes) };
}

export function channelAttachmentKind(attachment: Pick<ChannelMessageAttachment, 'mime' | 'kind'>): 'image' | 'text' | 'file' {
  return attachment.kind ?? chatAttachmentKind({ mime: attachment.mime });
}

export const CHANNEL_ATTACHMENT_LIMITS = {
  count: CHAT_ATTACHMENT_POLICY.maxCount,
  bytesEach: CHAT_ATTACHMENT_POLICY.maxBytesEach,
  bytesTotal: CHAT_ATTACHMENT_POLICY.maxBytesTotal,
};
