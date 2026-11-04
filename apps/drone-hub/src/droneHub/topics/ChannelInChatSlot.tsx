import React from 'react';
import { ChannelSlotPane } from '../channels/ChannelsDock';
import { closeChannelSlot, type ChannelSlot } from './topic-context-store';
import { useTopicsContext } from './TopicsContext';

/** A Topic's channel shown where the drone's chat shows (see useChannelInSlot). */
export function ChannelInChatSlot({ slot }: { slot: ChannelSlot }) {
  const { droneById, openChat } = useTopicsContext();
  return <ChannelSlotPane channelId={slot.channelId} droneById={droneById} onOpenChat={openChat} onClose={closeChannelSlot} />;
}
