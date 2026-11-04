import { homeTopicId, isFullTopic, topicMemberChatIds, type CanvasTopic } from '@drone/hub-model';
import { useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicSettingsStore } from './topics-api';

/**
 * The Topic a new agent started from this chat goes to: its home Topic, or the one Topic it is in. Null when Topics
 * are off, or the chat is in no active full Topic. Read when a menu opens, without subscribing.
 */
export function topicForNewAgentFrom(chatId: string | null | undefined): CanvasTopic | null {
  if (!chatId || !useTopicSettingsStore.getState().settings.enabled) return null;
  const state = useCanvasTopicsStore.getState();
  const active = state.topics.filter((topic) => !topic.trashedAt && isFullTopic(topic) && topicMemberChatIds(topic).includes(chatId));
  const home = homeTopicId(state, chatId);
  return active.find((topic) => topic.id === home) ?? (active.length === 1 ? active[0]! : null);
}
