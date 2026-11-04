import React from 'react';
import { refetchChannelLists, startUserDirectMessage, useChannelList, type ChannelSummary } from '../channels/channels-api';
import { UiPaneState } from '../../ui';
import { closeMainPaneView, showInMainPane, type MainPaneView } from './topic-context-store';
import { useTopicsContext } from './TopicsContext';
import { openAgent } from './agent-open';
import { agentConversationsOf, otherAgent } from './agent-conversations';
import { chatDisplayName } from '../channels/channel-presentation';
import { ChannelSlotPane, directTitle } from '../channels/ChannelsDock';

/** The direct conversation between you and one agent chat, if there is one. */
export function findUserDirectChannel(channels: readonly ChannelSummary[] | undefined, chatId: string): ChannelSummary | null {
  return (channels ?? []).find((channel) => channel.kind === 'direct' && channel.directWithUser && channel.directMembers?.[0]?.chatId === chatId) ?? null;
}

function useMessageChat() {
  const { openChat } = useTopicsContext();
  return React.useCallback(
    (droneId: string, chatName: string, chatId: string) => openAgent(openChat, { droneId, chatName, chatId }, 'messages'),
    [openChat],
  );
}

/** A Topic's channel, or your messages with an agent, shown where the drone's chat shows. */
export function MainPaneViewContent({ view }: { view: MainPaneView }) {
  const { droneById, openChat } = useTopicsContext();
  const messageChat = useMessageChat();
  const list = useChannelList();
  const [error, setError] = React.useState<string | null>(null);
  const starting = React.useRef<string | null>(null);
  const direct = view.kind === 'messages' ? findUserDirectChannel(list.data, view.chatId) : null;

  // Your first message to an agent needs its conversation; it is made when you open it.
  React.useEffect(() => {
    if (view.kind !== 'messages' || direct || !list.data || starting.current === view.chatId) return;
    starting.current = view.chatId;
    setError(null);
    void startUserDirectMessage({ chatId: view.chatId })
      .then(() => refetchChannelLists())
      .catch((cause) => setError(String((cause as Error)?.message ?? cause)));
  }, [direct, list.data, view]);

  if (view.kind === 'channel') {
    return (
      <ChannelSlotPane
        channelId={view.channelId}
        droneById={droneById}
        onOpenChat={openChat}
        onMessageChat={messageChat}
        onClose={closeMainPaneView}
        closeLabel="Close the channel and show the chat"
      />
    );
  }
  if (error) return <UiPaneState kind="error" title="Your messages with this agent did not open" description={error} />;
  if (!direct) return <UiPaneState kind="loading" title="Opening your messages…" />;
  const conversations = agentConversationsOf(list.data, view.chatId);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {conversations.length ? (
        // What the agent is saying to other agents, one click from your own conversation with it.
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] px-3 py-1.5 text-12 text-[var(--muted)]" data-agent-conversations="">
          <span className="mr-0.5">Also talking with</span>
          {conversations.map((channel) => {
            const other = otherAgent(channel, view.chatId);
            const name = other ? chatDisplayName(other).name : channel.name;
            return (
              <button
                key={channel.id}
                type="button"
                onClick={() => showInMainPane({ kind: 'channel', channelId: channel.id, topicId: null })}
                className={`inline-flex h-6 items-center gap-1 rounded-[var(--radius-medium)] px-1.5 hover:bg-[var(--hover)] hover:text-[var(--fg)] ${
                  channel.unreadCount > 0 && !channel.userMuted ? 'text-[var(--fg)]' : 'text-[var(--fg-secondary)]'
                }`}
                title={`${view.chatName} ↔ ${name}: their direct messages`}
              >
                {name}
                {channel.mentionCount > 0 ? <span className="text-11 text-[var(--accent)]">@{channel.mentionCount}</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      <ChannelSlotPane
        channelId={direct.id}
        droneById={droneById}
        onOpenChat={openChat}
        onMessageChat={messageChat}
        onClose={closeMainPaneView}
        closeLabel={`Show ${view.chatName}'s chat`}
      />
    </div>
  );
}

/** The chat pane's tab title while a view shows there: "#name" for a channel, the agent's name for messages. */
export function useMainPaneViewTitle(view: MainPaneView | null): string | null {
  const list = useChannelList();
  if (!view) return null;
  if (view.kind === 'messages') return view.chatName;
  const channel = (list.data ?? []).find((item) => item.id === view.channelId);
  if (!channel) return 'Channel';
  return channel.kind === 'direct' ? directTitle(channel) : `#${channel.name}`;
}
