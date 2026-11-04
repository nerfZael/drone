/**
 * Mentions of chats in comments and descriptions, the same on every surface: a link `[@Planner](chat://<chat id>)`.
 * The UI inserts it; `@drone/chat` written by hand (or by an agent) becomes it when the text is saved, so stored text
 * always names chats by id and a mention survives renames.
 */

const MENTION_LINK = /\]\(chat:\/\/([A-Za-z0-9_-]{1,128})\)/g;

/** The chats a text mentions, once each, in order. */
export function chatMentionIds(text: string): string[] {
  const out: string[] = [];
  for (const match of String(text ?? '').matchAll(MENTION_LINK)) {
    if (!out.includes(match[1]!)) out.push(match[1]!);
  }
  return out;
}

/** `@drone/chat` in prose: a drone (name or id) and a chat name without spaces. */
const BARE = /(^|[\s(])@([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/g;

/**
 * Turns `@drone/chat` into mention links where it names a chat (`resolve` answers its id and its name), leaving code,
 * existing links and anything that names no chat as it is.
 */
export function normalizeChatMentions(
  text: string,
  resolve: (drone: string, chat: string) => { chatId: string; chatName: string } | null,
): string {
  if (!text || !text.includes('@')) return text;
  const out: string[] = [];
  const fences = text.split(/(^```[\s\S]*?^```[^\n]*$)/m);
  for (const [index, part] of fences.entries()) {
    if (index % 2 === 1) {
      out.push(part);
      continue;
    }
    const pieces = part.split(/(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\))/);
    out.push(
      pieces
        .map((piece, pieceIndex) =>
          pieceIndex % 2 === 1
            ? piece
            : piece.replace(BARE, (match, lead: string, drone: string, chat: string) => {
                const found = resolve(drone, chat);
                return found ? `${lead}[@${found.chatName.replace(/[[\]]/g, '')}](chat://${found.chatId})` : match;
              }),
        )
        .join(''),
    );
  }
  return out.join('');
}
