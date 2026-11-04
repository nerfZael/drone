/**
 * Where code outside Issues reports text being saved that may mention issues (`I-12`), without depending on them: set
 * when the Hub sets Issues up (issue-setup.ts), null before that and in tests. Never fails the caller.
 */
export type IssueMentionSource = {
  sourceKind: 'channel' | 'change-request' | 'chat';
  sourceId: string;
  sourceLabel: string;
  source: Record<string, unknown>;
};

let hook: ((text: string, source: IssueMentionSource) => Promise<unknown>) | null = null;

export function setIssueMentionHook(next: typeof hook): void {
  hook = next;
}

let forgetHook: ((sourceKind: IssueMentionSource['sourceKind'], sourceId: string) => Promise<unknown>) | null = null;

export function setIssueMentionForgetHook(next: typeof forgetHook): void {
  forgetHook = next;
}

/** Text that mentioned issues is gone (a deleted channel message): its mentions leave the issues' backlinks. */
export function forgetIssueMentions(sourceKind: IssueMentionSource['sourceKind'], sourceId: string): void {
  if (!forgetHook || !sourceId) return;
  void forgetHook(sourceKind, sourceId).catch(() => undefined);
}

export function reportIssueMentions(text: string, source: IssueMentionSource): void {
  if (!hook || !text || !/(?:I-|issue:\/\/)\d/.test(text)) return;
  void hook(text, source).catch(() => undefined);
}
