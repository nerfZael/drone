/**
 * Where code outside Topics tells the Topic service something happened, without depending on it: set when the Hub
 * sets Topics up (topic-setup.ts), null before that and in tests.
 */
export let topicChatCreatedHook: ((input: { fromChatId: string; chatId: string; via: 'created' | 'cloned' }) => Promise<unknown>) | null = null;

export function setTopicChatCreatedHook(hook: typeof topicChatCreatedHook): void {
  topicChatCreatedHook = hook;
}

/** A chat started from a Topic (its page, or the sidebar): it belongs to that Topic. */
export let topicChatStartedHook: ((input: { topicId: string; chatId: string }) => Promise<unknown>) | null = null;

export function setTopicChatStartedHook(hook: typeof topicChatStartedHook): void {
  topicChatStartedHook = hook;
}

/** A client deleting a full Topic (the canvas switcher) sends it to trash instead; answers whether it did. */
export let topicDeleteHook: ((topicId: string) => Promise<boolean>) | null = null;

export function setTopicDeleteHook(hook: typeof topicDeleteHook): void {
  topicDeleteHook = hook;
}
