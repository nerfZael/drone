/**
 * Where issue and change request comments and descriptions record the workspace files they link (set by the Hub at
 * start, so those modules need no link store of their own). Recording never fails the message it is about.
 */
type Recorder = (source: string, messageId: string, authorChatId: string | null, text: string) => Promise<{ notes: string[] }>;

let recorder: Recorder | null = null;

export function setMessageLinkRecorder(next: Recorder | null): void {
  recorder = next;
}

/** Answers what the author should know about its links (ones it could not read); nothing when links are not kept. */
export async function recordMessageLinks(source: string, messageId: string, authorChatId: string | null, text: string): Promise<string[]> {
  if (!recorder) return [];
  try {
    return (await recorder(source, messageId, authorChatId, text)).notes;
  } catch {
    return [];
  }
}

type Forgetter = (source: string) => Promise<void>;
let forgetter: Forgetter | null = null;

export function setMessageLinkForgetter(next: Forgetter | null): void {
  forgetter = next;
}

/** A source is gone (a deleted issue): its messages' links and copies go with it. */
export async function forgetMessageLinks(source: string): Promise<void> {
  await forgetter?.(source).catch(() => undefined);
}
