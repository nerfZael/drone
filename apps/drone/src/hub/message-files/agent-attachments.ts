import { CHAT_ATTACHMENT_POLICY } from '@drone/assistant-chat';
import { attachmentFromBytes } from '../channels/channel-attachments';

/** How an agent names a file to attach: a path in its default workspace, a workspace link, or `{ path, workspace, name }`. */
export type AgentAttachmentRef = string | { path?: unknown; workspace?: unknown; name?: unknown };

export type AgentAttachmentPayload = ReturnType<typeof attachmentFromBytes>;

/**
 * The files an agent attaches, read with its own access (`read`), as attachments with their bytes: the same limits as
 * the user's attachments. One it cannot read refuses them all, so nothing is sent short.
 */
export async function readAgentAttachments(
  refs: readonly unknown[],
  read: (file: { workspace?: string; path: string }, maxBytes: number) => Promise<{ name: string; bytes: Buffer }>,
): Promise<AgentAttachmentPayload[]> {
  if (refs.length > CHAT_ATTACHMENT_POLICY.maxCount) throw new Error(`attach at most ${CHAT_ATTACHMENT_POLICY.maxCount} files`);
  const out: AgentAttachmentPayload[] = [];
  let total = 0;
  for (const ref of refs) {
    const file = typeof ref === 'string' ? { path: ref } : ((ref ?? {}) as { path?: unknown; workspace?: unknown; name?: unknown });
    const path = String(file.path ?? '').trim();
    if (!path) throw new Error('each attachment needs a path in one of your workspaces');
    const workspace = typeof file.workspace === 'string' && file.workspace.trim() ? file.workspace.trim() : undefined;
    const found = await read({ path, ...(workspace ? { workspace } : {}) }, CHAT_ATTACHMENT_POLICY.maxBytesEach);
    total += found.bytes.length;
    if (total > CHAT_ATTACHMENT_POLICY.maxBytesTotal) {
      throw new Error(`attachments are at most ${CHAT_ATTACHMENT_POLICY.maxBytesTotal} bytes together`);
    }
    const name = typeof file.name === 'string' && file.name.trim() ? file.name.trim() : found.name;
    out.push(attachmentFromBytes(name, found.bytes));
  }
  return out;
}
