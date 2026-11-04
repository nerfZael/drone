import React from 'react';
import { subscribeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicsEnabled } from './topics-api';
import { useTopicPageStore } from './topic-page-store';
import { setCurrentTopic, topicForChat, useCurrentTopicStore } from './topic-context-store';
import { useTopicsContext } from './TopicsContext';

/**
 * Keeps the current Topic in step with what is open: an opened Topic page is the current Topic; an opened chat keeps
 * the current Topic while it is a member, else moves to the chat's home Topic (or none).
 */
export function TopicContextSync() {
  const enabled = useTopicsEnabled();
  React.useEffect(() => (enabled ? subscribeCanvasTopics() : undefined), [enabled]);
  const { selectedChat, droneById } = useTopicsContext();
  const loaded = useCanvasTopicsStore((state) => state.loaded);
  const pageTopicId = useTopicPageStore((state) => state.topicId);
  const droneId = selectedChat?.droneId ?? '';
  const chatName = selectedChat?.chatName ?? '';
  const chatId = droneById[droneId]?.chatIds?.[chatName] ?? '';

  React.useEffect(() => {
    if (enabled && pageTopicId) setCurrentTopic(pageTopicId);
  }, [enabled, pageTopicId]);

  React.useEffect(() => {
    if (!enabled || !loaded || !chatId || useTopicPageStore.getState().topicId) return;
    const state = useCanvasTopicsStore.getState();
    setCurrentTopic(topicForChat(state, useCurrentTopicStore.getState().topicId, chatId));
  }, [chatId, enabled, loaded]);

  return null;
}
