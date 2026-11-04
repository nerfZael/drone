import { topicMemberChatIds, type CanvasTopic } from '@drone/hub-model';
import { findChatById, useTopicsContext } from './TopicsContext';

/**
 * Opens the Topic's canvas board (the board the canvas topic switcher shows under its name). The canvas lives in a
 * drone's workspace, so it opens there, at one of the Topic's chats. Null when the Topic has no chat or drone yet.
 */
export function useTopicBoardOpener(topic: CanvasTopic): (() => void) | null {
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
  return target ? () => openCanvas(target.droneId, target.chatName, topic.id) : null;
}
