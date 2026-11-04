import { chatMentionIds, normalizeChatMentions } from './chat-mentions';

/** What mentions in an issue's or change request's comments reach. */
export type MentionTarget = { kind: 'issue' | 'change-request'; number: number };

type Deps = {
  /** A chat by drone (name or id) and chat name: its id and name. */
  resolve: (drone: string, chat: string) => Promise<{ chatId: string; chatName: string } | null>;
  /** Subscribes a mentioned chat to the thing's mentions, unless it already hears about it. */
  subscribeMentioned: (target: MentionTarget, chatId: string) => Promise<void>;
  /**
   * Whether a chat's mentions may reach other chats. Change request agents only read and comment: they message no one,
   * so their mentions stay links.
   */
  mayNotify?: (authorChatId: string) => Promise<boolean>;
};

let deps: Deps | null = null;

/** Set by the Hub at start. */
export function setChatMentionHooks(next: Deps | null): void {
  deps = next;
}

/**
 * Before a comment or description is saved: `@drone/chat` becomes a mention link. For a comment (`target` given),
 * each chat it mentions (not its author) also hears about mentions there; a description's mentions are links only,
 * since only comments are announced. Answers the text to save. A failure to subscribe never stops the comment.
 */
export async function prepareChatMentions(text: string, target: MentionTarget | null, authorChatId: string | null): Promise<string> {
  if (!deps || !text) return text;
  // Each `@drone/chat` looked up once, then the text rewritten with what was found.
  const found = new Map<string, { chatId: string; chatName: string } | null>();
  for (const match of text.matchAll(/@([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/g)) {
    const key = `${match[1]}/${match[2]}`;
    if (!found.has(key)) found.set(key, await deps.resolve(match[1]!, match[2]!).catch(() => null));
  }
  const normalized = found.size ? normalizeChatMentions(text, (drone, chat) => found.get(`${drone}/${chat}`) ?? null) : text;
  if (!target) return normalized;
  if (authorChatId && deps.mayNotify && !(await deps.mayNotify(authorChatId).catch(() => false))) return normalized;
  for (const chatId of chatMentionIds(normalized)) {
    if (chatId === authorChatId) continue;
    await deps.subscribeMentioned(target, chatId).catch(() => undefined);
  }
  return normalized;
}
