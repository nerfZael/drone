import React from 'react';
import { topicMemberChatIds, type CanvasTopic } from '@drone/hub-model';
import { UiButton } from '../../ui';
import { findChatById, useTopicsContext } from './TopicsContext';

/**
 * The Topic's canvas board: the same board the canvas's topic switcher shows. The canvas lives in a drone's workspace,
 * so it opens there, at one of the Topic's chats.
 */
export function TopicCanvasTab({ topic }: { topic: CanvasTopic }) {
  const { drones, droneById, openCanvas } = useTopicsContext();
  const member = topicMemberChatIds(topic).map((chatId) => findChatById(drones, chatId)).find(Boolean) ?? null;
  const viaItem = topic.items.find((item) => (item.kind === 'drone' || item.kind === 'chat') && droneById[item.droneId]);
  const target = member
    ? { droneId: member.drone.id, chatName: member.chatName }
    : viaItem && 'droneId' in viaItem
      ? { droneId: viaItem.droneId, chatName: viaItem.kind === 'chat' ? viaItem.chatName : (droneById[viaItem.droneId]?.chats?.[0] ?? 'default') }
      : topic.chatDroneId && droneById[topic.chatDroneId]
        ? { droneId: topic.chatDroneId, chatName: droneById[topic.chatDroneId]?.chats?.[0] ?? 'default' }
        : null;
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <p className="text-13 text-[var(--muted)]">
          The board shows this topic’s chats, drones, files, worktrees and change requests, laid out as you arrange them. It is the topic the canvas switcher calls “{topic.name}”.
        </p>
        <UiButton
          variant="primary"
          disabled={!target}
          onClick={() => target && openCanvas(target.droneId, target.chatName, topic.id)}
          title={target ? undefined : 'Add a chat or drone to the topic first: the canvas opens in a drone’s workspace.'}
        >
          Open the board
        </UiButton>
      </div>
    </div>
  );
}
