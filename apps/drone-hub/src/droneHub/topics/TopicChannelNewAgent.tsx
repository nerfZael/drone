import React from 'react';
import { useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicSettingsStore } from './topics-api';
import { startAgentInTopic } from './TopicNewAgent';

/** In a Topic channel's header: a new agent that belongs to the Topic and joins this channel. Nothing elsewhere. */
export function TopicChannelNewAgent({ channelId, channelName, compact = false }: { channelId: string; channelName: string; compact?: boolean }) {
  const enabled = useTopicSettingsStore((state) => state.settings.enabled);
  const topicId = useCanvasTopicsStore((state) => state.owners.channels[channelId]);
  const topic = useCanvasTopicsStore((state) => (topicId ? state.topics.find((item) => item.id === topicId) ?? null : null));
  if (!enabled || !topic || topic.trashedAt) return null;
  return (
    <button
      type="button"
      onClick={() => startAgentInTopic({ topic, channelId, channelName })}
      className={`inline-flex h-7 shrink-0 items-center justify-center rounded-[var(--radius-medium)] text-12 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)] ${compact ? 'w-7' : 'px-2'}`}
      title={`A new agent in ${topic.name}, in #${channelName}`}
      aria-label="New agent"
    >
      {compact ? (
        <svg viewBox="0 0 12 12" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
          <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      ) : 'New agent'}
    </button>
  );
}
