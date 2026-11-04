import React from 'react';
import { IconTopic } from './TopicChip';
import { useCurrentTopic } from './topic-context-store';
import { openTopicPage } from './topic-page-store';

/** The drone header's first step when the workspace is in a Topic: the Topic (opens its page), then a separator. */
export function TopicHeaderCrumb() {
  const topic = useCurrentTopic();
  if (!topic) return null;
  return (
    <span className="flex min-w-0 shrink items-center gap-1.5" data-topic-crumb={topic.id}>
      <button
        type="button"
        onClick={() => openTopicPage(topic.id)}
        className="flex min-w-0 items-center gap-1.5 rounded-[var(--radius-medium)] px-1 py-0.5 text-[.8125rem] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
        title={`In the topic ${topic.name}: open its page`}
      >
        <IconTopic className="h-3.5 w-3.5 shrink-0" />
        <span className="max-w-[min(20vw,220px)] truncate">{topic.name}</span>
      </button>
      <span className="shrink-0 text-[var(--muted-dim)]" aria-hidden="true">›</span>
    </span>
  );
}
