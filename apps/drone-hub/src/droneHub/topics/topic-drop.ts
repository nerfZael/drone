/** The drop ids of Topics in the sidebar: the sidebar tree leaves drops on them to the Topic. */
export const TOPIC_DROP_PREFIX = 'topic-drop:';

export function topicDropId(topicId: string): string {
  return `${TOPIC_DROP_PREFIX}${topicId}`;
}

export function isTopicDropTarget(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(TOPIC_DROP_PREFIX);
}
