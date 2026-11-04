import React from 'react';
import { bringMainWindowForward } from './main-window';
import { homeTopicId, topicMemberChatIds } from '@drone/hub-model';
import { UiActionMenu } from '../../ui';
import { subscribeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicsEnabled } from './topics-api';
import { openTopicPage } from './topic-page-store';

export function IconTopic({ className = 'h-3.5 w-3.5 shrink-0' }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2" />
      <path d="M5 6h6M5 8.5h6M5 11h3.5" strokeLinecap="round" />
    </svg>
  );
}

/** Marks a linked chat, workspace or Topic: in a Topic without belonging to it. */
export function IconLinked({ className = 'h-3 w-3 shrink-0 text-[var(--muted-dim)]', title = 'Linked: in this topic, belongs elsewhere' }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" className={className} role="img" aria-label="Linked">
      <title>{title}</title>
      <path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2.1-2.1a2.75 2.75 0 0 0-3.9-3.9l-.95.95" />
      <path d="M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2.1 2.1a2.75 2.75 0 0 0 3.9 3.9l.95-.95" />
    </svg>
  );
}

/**
 * The Topics a chat is in, by its metadata line: its home Topic by name (opens the Topic page), and how many more,
 * listed on click. Nothing for a chat in no Topic, or with Topics off.
 */
export function TopicChip({ chatId }: { chatId: string | null | undefined }) {
  const enabled = useTopicsEnabled();
  React.useEffect(() => (enabled ? subscribeCanvasTopics() : undefined), [enabled]);
  const topics = useCanvasTopicsStore((state) => state.topics);
  const owners = useCanvasTopicsStore((state) => state.owners);
  const homes = useCanvasTopicsStore((state) => state.homes);
  const id = String(chatId ?? '').trim();
  if (!enabled || !id) return null;
  const mine = topics.filter((topic) => !topic.trashedAt && topicMemberChatIds(topic).includes(id));
  if (mine.length === 0) return null;
  const homeId = homeTopicId({ owners, homes }, id);
  const home = mine.find((topic) => topic.id === homeId) ?? mine[0]!;
  const others = mine.filter((topic) => topic.id !== home.id);
  return (
    <span className="inline-flex min-w-0 items-center gap-0.5">
      <button
        type="button"
        onClick={(event) => {
          openTopicPage(home.id);
          bringMainWindowForward(event.currentTarget);
        }}
        className="inline-flex min-h-7 min-w-0 max-w-[14rem] items-center gap-1.5 rounded-[var(--radius-medium)] px-1 text-[.6875rem] font-medium text-[var(--chat-composer-model-fg)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
        title={homeId === home.id ? `Home topic: ${home.name}` : `Topic: ${home.name}`}
        aria-label={`Open topic ${home.name}`}
      >
        <IconTopic />
        <span className="truncate">{home.name}</span>
      </button>
      {others.length ? (
        <UiActionMenu
          label={`${others.length} more topic${others.length === 1 ? '' : 's'}`}
          triggerContent={<span className="px-0.5 text-[.6875rem] text-[var(--muted)]">+{others.length}</span>}
          size="xsmall"
          entries={others.map((topic) => ({ id: topic.id, label: topic.name }))}
          onSelect={(topicId) => {
            openTopicPage(topicId);
            window.focus();
          }}
          className="[&_button]:!border-transparent [&_button]:!bg-transparent"
        />
      ) : null}
    </span>
  );
}
