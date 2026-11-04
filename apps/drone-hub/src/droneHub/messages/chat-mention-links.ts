import { chatLocationForId } from '../app/chat-identity';
import { requestOpenDroneChat } from '../app/open-drone-chat-request';

/**
 * A mention of a chat, the same everywhere it is written (comments, descriptions): `[@Planner](chat://<chat id>)`. The
 * Hub turns `@drone/chat` into this when a comment is saved, so a mention keeps pointing at its chat through renames.
 */
export function chatMentionLink(name: string, chatId: string): string {
  return `[@${name.replace(/[[\]]/g, '')}](chat://${chatId})`;
}

/** `chat://<id>` → the id; anything else → null. */
export function chatIdFromLink(href: string): string | null {
  const match = /^chat:\/\/([A-Za-z0-9_-]{1,128})$/.exec(String(href ?? '').trim());
  return match ? match[1]! : null;
}

/** Opens a mentioned chat; false for any other link. */
export function openChatMentionLink(href: string): boolean {
  const chatId = chatIdFromLink(href);
  if (!chatId) return false;
  const location = chatLocationForId(chatId);
  if (location) requestOpenDroneChat(location.droneId, location.chatName, { keepWorkspace: true });
  return true;
}
