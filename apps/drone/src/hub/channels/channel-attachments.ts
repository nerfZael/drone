import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CHAT_ATTACHMENT_POLICY, chatAttachmentKind, normalizeChatAttachmentMime } from '@drone/assistant-chat';
import { droneRootPath } from '../../host/paths';
import { normalizeChatImageAttachments } from '../chat-attachments';
import type { ChannelMessageAttachment } from './channel-model';

/**
 * Files sent with channel and direct messages: kept on the Hub, one folder per message under the channel's own, and
 * read back by the Hub UI (as files) and by member agents (through read_message_file). They go with the channel.
 */
export function channelAttachmentsRoot(): string {
  return droneRootPath('channel-attachments');
}

const SAFE_SEGMENT = /^[A-Za-z0-9-]+$/;

function channelDir(root: string, channelId: string): string {
  if (!SAFE_SEGMENT.test(channelId)) throw new Error('invalid channel id');
  return path.join(root, channelId);
}

/**
 * Validates the attachments as chat attachments are (types, count and sizes) and writes them. The user's files come
 * inline, or uploaded ahead of the message (`uploadId`, with the uploaded-file limits); an agent's always inline.
 */
export async function storeChannelAttachments(
  channelId: string,
  raw: unknown,
  root = channelAttachmentsRoot(),
  opts: { allowUploads?: boolean } = {},
): Promise<ChannelMessageAttachment[]> {
  const attachments = normalizeChatImageAttachments(raw, { allowUploads: opts.allowUploads === true });
  if (!attachments.length) return [];
  const dir = crypto.randomUUID();
  const folder = path.join(channelDir(root, channelId), dir);
  await fs.mkdir(folder, { recursive: true });
  const stored: ChannelMessageAttachment[] = [];
  try {
    for (const attachment of attachments) {
      const target = path.join(folder, attachment.fileName);
      let size: number;
      let head: Buffer;
      if (attachment.sourcePath) {
        // Uploaded ahead: copied whole, its kind told from its start.
        await fs.copyFile(attachment.sourcePath, target);
        await fs.chmod(target, 0o600);
        size = (await fs.stat(target)).size;
        const handle = await fs.open(target, 'r');
        try {
          const buffer = Buffer.alloc(Math.min(8192, size));
          await handle.read(buffer, 0, buffer.length, 0);
          head = buffer;
        } finally {
          await handle.close();
        }
      } else {
        const bytes = Buffer.from(attachment.dataBase64 ?? '', 'base64');
        await fs.writeFile(target, bytes, { mode: 0o600 });
        size = bytes.length;
        head = bytes;
      }
      stored.push({
        name: attachment.name,
        mime: attachment.mime,
        size,
        fileName: attachment.fileName,
        dir,
        kind: sniffKind(attachment.mime, head),
      });
    }
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return stored;
}

/** Takes back files written for a message that was then refused. */
export async function discardChannelAttachments(channelId: string, attachments: readonly ChannelMessageAttachment[], root = channelAttachmentsRoot()) {
  for (const dir of new Set(attachments.map((attachment) => attachment.dir))) {
    if (!SAFE_SEGMENT.test(dir)) continue;
    await fs.rm(path.join(channelDir(root, channelId), dir), { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function removeChannelAttachments(channelId: string, root = channelAttachmentsRoot()): Promise<void> {
  await fs.rm(channelDir(root, channelId), { recursive: true, force: true }).catch(() => undefined);
}

/** The stored bytes of one attachment of a message, found by its file name. */
export async function readChannelAttachment(
  channelId: string,
  attachments: readonly ChannelMessageAttachment[],
  fileName: string,
  root = channelAttachmentsRoot(),
): Promise<{ attachment: ChannelMessageAttachment; bytes: Buffer } | null> {
  const attachment = attachments.find((item) => item.fileName === fileName || item.name === fileName);
  if (!attachment || !SAFE_SEGMENT.test(attachment.dir) || attachment.fileName !== path.basename(attachment.fileName)) return null;
  try {
    const bytes = await fs.readFile(path.join(channelDir(root, channelId), attachment.dir, attachment.fileName));
    return { attachment, bytes };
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
