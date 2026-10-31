/** A visible native (blip) message, as `readNativeHistoryChanges` returns it. */
export type NativeArchiveMessage = { id: string; role: string; timestamp: string; text: string };

/**
 * Native chats keep their history as messages, not turns. The archive stores every chat as turns, so each user message
 * starts a turn and the replies (or errors) after it become its output.
 */
export function nativeMessagesToTurns(messages: readonly NativeArchiveMessage[]): any[] {
  const turns: any[] = [];
  let current: any = null;
  for (const message of messages) {
    const text = String(message.text ?? '');
    if (message.role === 'user' || !current) {
      current = { id: String(message.id), at: message.timestamp, prompt: message.role === 'user' ? text : '', output: '' };
      turns.push(current);
      if (message.role === 'user') continue;
    }
    if (message.role === 'error') {
      current.error = current.error ? `${current.error}\n\n${text}` : text;
      current.ok = false;
    } else {
      current.output = current.output ? `${current.output}\n\n${text}` : text;
      if (current.ok === undefined) current.ok = true;
    }
    current.completedAt = message.timestamp;
  }
  return turns;
}

/** The searchable text of a turn: what was asked and what came back, never tool traces. */
export function archivedTurnText(turn: any): string {
  return ['prompt', 'output', 'error']
    .map((key) => (typeof turn?.[key] === 'string' ? turn[key] : ''))
    .filter((text) => text.trim())
    .join('\n\n');
}

export function archivedTurnTime(turn: any): string | null {
  for (const key of ['completedAt', 'at', 'promptAt']) {
    if (typeof turn?.[key] === 'string' && turn[key].trim()) return turn[key];
  }
  return null;
}
