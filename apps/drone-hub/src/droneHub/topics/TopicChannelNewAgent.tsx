import React from 'react';
import { useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicSettingsStore } from './topics-api';
import { startAgentInTopic } from './TopicNewAgent';

/** In a Topic channel's header: a new agent that belongs to the Topic and joins this channel. Nothing elsewhere. */
export function TopicChannelNewAgent({ channelId, channelName }: { channelId: string; channelName: string }) {
  const enabled = useTopicSettingsStore((state) => state.settings.enabled);
  const topicId = useCanvasTopicsStore((state) => state.owners.channels[channelId]);
  const topic = useCanvasTopicsStore((state) => (topicId ? state.topics.find((item) => item.id === topicId) ?? null : null));
  if (!enabled || !topic || topic.trashedAt) return null;
  return (
    <button
      type="button"
      onClick={() => startAgentInTopic({ topic, channelId, channelName })}
      className="inline-flex h-7 shrink-0 items-center rounded-[var(--radius-medium)] px-2 text-12 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
      title={`A new agent in ${topic.name}, in #${channelName}`}
    >
      New agent
    </button>
  );
}
