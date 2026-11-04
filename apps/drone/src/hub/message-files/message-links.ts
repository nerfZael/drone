import crypto from 'node:crypto';
import { parseWorkspaceLink } from '@drone/assistant-chat';
import { CHAT_ATTACHMENT_POLICY } from '@drone/assistant-chat';
import type { WorkspaceFileRead } from './workspace-file-read';

/** At most this many links in one message are looked up and kept; the rest stay plain links. */
export const MESSAGE_LINKS_MAX = 8;
/** A linked file over this is linked only: its version is not recorded and no copy is kept. */
export const MESSAGE_LINK_COPY_MAX_BYTES = CHAT_ATTACHMENT_POLICY.maxBytesEach;

const LINK_PATTERN = /workspace:\/\/[^\s()<>[\]"'`]+/gi;

/**
 * The workspace links in a message's text, in order and once each (by workspace and path; a line anchor does not make
 * another file): in Markdown links, inline code or bare. Links to a workspace itself, not a file, are left out.
 */
export function extractWorkspaceLinks(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of String(text ?? '').matchAll(LINK_PATTERN)) {
    const link = match[0].replace(/[.,;:!?]+$/, '');
    const parsed = parseWorkspaceLink(link);
    if (!parsed?.path) continue;
    const key = `${parsed.workspace}\u0000${parsed.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
}

export function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export type LinkedFile<Copy> = {
  link: string;
  workspaceId: string | null;
  workspaceName: string | null;
  path: string | null;
  name: string;
  size: number | null;
  sha256: string | null;
  copy: Copy | null;
  unavailable?: string;
  /** The link names a folder. */
  folder?: boolean;
};

/**
 * Looks up each link as its author can read it and keeps a copy of each file small enough (`keep`, given the bytes),
 * so readers without access, or after the file changes or goes, still get what was sent. A link the author cannot
 * read is recorded with why; it never refuses the message.
 */
export async function snapshotLinks<Copy>(
  links: readonly string[],
  read: (link: string, maxBytes: number) => Promise<WorkspaceFileRead>,
  keep: (name: string, bytes: Buffer) => Promise<Copy>,
): Promise<LinkedFile<Copy>[]> {
  const out: LinkedFile<Copy>[] = [];
  for (const link of links.slice(0, MESSAGE_LINKS_MAX)) {
    const parsed = parseWorkspaceLink(link);
    const fallbackName = parsed?.path.split('/').filter(Boolean).pop() || link;
    try {
      const file = await read(link, MESSAGE_LINK_COPY_MAX_BYTES);
      out.push({
        link,
        workspaceId: file.workspaceId,
        workspaceName: file.workspaceName,
        path: file.path,
        name: file.name,
        size: file.size,
        sha256: file.bytes ? sha256Hex(file.bytes) : null,
        copy: file.bytes ? await keep(file.name, file.bytes) : null,
      });
    } catch (error) {
      // A linked folder is a place to look, not a file: no copy, and nothing wrong with it.
      if ((error as { code?: string })?.code === 'IS_DIRECTORY') {
        out.push({ link, workspaceId: null, workspaceName: null, path: parsed?.path ?? null, name: fallbackName, size: null, sha256: null, copy: null, folder: true });
        continue;
      }
      out.push({
        link,
        workspaceId: null,
        workspaceName: null,
        path: parsed?.path ?? null,
        name: fallbackName,
        size: null,
        sha256: null,
        copy: null,
        unavailable: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return out;
}
