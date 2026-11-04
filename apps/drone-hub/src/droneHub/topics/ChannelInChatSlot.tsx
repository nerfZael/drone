import React from 'react';
import { ChannelSlotPane } from '../channels/ChannelsDock';
import { refetchChannelLists, startUserDirectMessage, useChannelList, type ChannelSummary } from '../channels/channels-api';
import { UiPaneState } from '../../ui';
import { closeMainPaneView, type MainPaneView } from './topic-context-store';
import { useTopicsContext } from './TopicsContext';
import { openAgent } from './agent-open';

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
  return (
    <ChannelSlotPane
      channelId={direct.id}
      droneById={droneById}
      onOpenChat={openChat}
      onMessageChat={messageChat}
      onClose={closeMainPaneView}
      closeLabel={`Show ${view.chatName}'s chat`}
    />
  );
}

/** The chat pane's tab title while a view shows there: "#name" for a channel, the agent's name for messages. */
export function useMainPaneViewTitle(view: MainPaneView | null): string | null {
  const list = useChannelList();
  if (!view) return null;
  if (view.kind === 'messages') return view.chatName;
  const channel = (list.data ?? []).find((item) => item.id === view.channelId);
  return channel ? `#${channel.name}` : 'Channel';
}
