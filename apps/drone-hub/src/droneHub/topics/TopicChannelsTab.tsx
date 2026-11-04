import React from 'react';
import type { CanvasTopic } from '@drone/hub-model';
import { ChannelsDock } from '../channels/ChannelsDock';
import { topicsApi, type TopicDetail } from './topics-api';
import { useTopicsContext } from './TopicsContext';

/** The Channels window, showing this Topic's channels only; New channel makes one of the Topic's. */
export function TopicChannelsTab({ topic, detail }: { topic: CanvasTopic; detail: TopicDetail; onError: (message: string) => void }) {
  const { droneById, openChat } = useTopicsContext();
  const channelIds = React.useMemo(() => new Set(detail.channels.map((channel) => channel.id)), [detail.channels]);
  const filter = React.useMemo(
    () => ({
      topicId: topic.id,
      channelIds,
      memberChatIds: new Set(detail.members.map((member) => member.chatId)),
      createChannel: (name: string) => topicsApi.createChannel(topic.id, name),
    }),
    [topic.id, channelIds, detail.members],
  );
  if (!detail.full) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-13 text-[var(--muted)]">
        This topic has no channel yet. Set up its channel and workspace from the top of the page.
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1">
      <ChannelsDock droneById={droneById} onOpenChat={openChat} topicFilter={filter} />
    </div>
  );
}
