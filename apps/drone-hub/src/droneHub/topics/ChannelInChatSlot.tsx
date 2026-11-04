import React from 'react';
import { ChannelSlotPane } from '../channels/ChannelsDock';
import { useChannelList } from '../channels/channels-api';
import { closeChannelSlot, type ChannelSlot } from './topic-context-store';
import { useTopicsContext } from './TopicsContext';

/** A Topic's channel shown where the drone's chat shows (see useChannelInSlot). */
export function ChannelInChatSlot({ slot }: { slot: ChannelSlot }) {
  const { droneById, openChat } = useTopicsContext();
  return <ChannelSlotPane channelId={slot.channelId} droneById={droneById} onOpenChat={openChat} onClose={closeChannelSlot} />;
}

/** The chat pane's tab title while a channel shows there: "#name". */
export function useChannelSlotTitle(slot: ChannelSlot | null): string | null {
  const list = useChannelList();
  if (!slot) return null;
  const channel = (list.data ?? []).find((item) => item.id === slot.channelId);
  return channel ? `#${channel.name}` : 'Channel';
}
