import React from 'react';
import { useChannelList } from '../channels/channels-api';
import { findUserDirectChannel } from './ChannelInChatSlot';
import { switchAgentView } from './agent-open';
import type { MainPaneView } from './topic-context-store';
import { useTopicsContext } from './TopicsContext';

/**
 * Chat | Messages, in the chat pane's tab: the agent's own chat, or your direct messages with it, in the same pane.
 * The choice is remembered for that agent's next click. Nothing while a channel shows there.
 */
export function ChatViewSwitch({ droneId, chatName, view }: { droneId: string; chatName: string; view: MainPaneView | null }) {
  const { droneById, openChat } = useTopicsContext();
  const list = useChannelList();
  if (view?.kind === 'channel') return null;
  const agent = view?.kind === 'messages'
    ? { droneId: view.droneId, chatName: view.chatName, chatId: view.chatId }
    : { droneId, chatName, chatId: droneById[droneId]?.chatIds?.[chatName] ?? '' };
  if (!agent.chatId) return null;
  const mode = view?.kind === 'messages' ? 'messages' : 'chat';
  const direct = findUserDirectChannel(list.data, agent.chatId);
  const unread = mode === 'chat' && Boolean(direct && !direct.userMuted && (direct.unreadCount > 0 || direct.mentionCount > 0));
  const option = (target: 'chat' | 'messages', label: string, title: string) => (
    <button
      type="button"
      aria-pressed={mode === target}
      title={title}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (mode !== target) switchAgentView(openChat, agent, target);
      }}
      className={`relative inline-flex h-5 items-center rounded-[calc(var(--radius-medium)-2px)] px-1.5 text-11 normal-case tracking-normal ${
        mode === target ? 'bg-[var(--selected)] text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
      }`}
    >
      {label}
      {target === 'messages' && unread ? (
        <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-label="Unread messages" role="img" />
      ) : null}
    </button>
  );
  return (
    <span className="ml-2 inline-flex shrink-0 items-center gap-0.5 rounded-[var(--radius-medium)] bg-[var(--surface-softest)] p-0.5" role="group" aria-label="Chat or messages" data-chat-view-switch="">
      {option('chat', 'Chat', `${agent.chatName}'s chat: prompt the agent`)}
      {option('messages', 'Messages', `Your direct messages with ${agent.chatName}: it reads them between turns and replies there`)}
    </span>
  );
}
