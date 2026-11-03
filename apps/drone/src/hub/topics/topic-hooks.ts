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

/**
 * Whether agents are told about Topics (MCP instructions, list_my_topics and get_topic): only while Topics are on
 * in Settings. Kept in step with the setting by topic-setup.ts; off before that and in the standalone MCP server.
 */
export let topicsEnabledForAgents = false;

export function setTopicsEnabledForAgents(enabled: boolean): void {
  topicsEnabledForAgents = enabled;
}
