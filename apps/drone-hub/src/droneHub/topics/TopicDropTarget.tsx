import React from 'react';
import { useDndMonitor, useDroppable } from '@dnd-kit/core';
import type { CanvasTopic } from '@drone/hub-model';
import { parseDroneHubDragData, useDroneHubActiveDrag } from '../app/drone-hub-dnd';
import { canvasItemsFromDrop, hasCanvasItemDragData } from '../canvas/canvas-drop-payloads';
import { changeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { topicItemsFromDrag } from '../canvas/topic-board';
import type { CanvasTopicItem } from '@drone/hub-model';
import { announceTopicChanged } from './topics-api';
import { useTopicsContext } from './TopicsContext';
import { topicDropId } from './topic-drop';

/**
 * A Topic row in the sidebar takes what is dropped on it, as the canvas does: chats, drones and sidebar folders
 * dragged in the sidebar, and files, workspaces and worktrees dragged from the explorers. Chats join as linked members.
 */
export function TopicDropTarget({ topic, children, onError }: { topic: CanvasTopic; children: React.ReactNode; onError: (message: string) => void }) {
  const { droneById } = useTopicsContext();
  const dropId = topicDropId(topic.id);
  const { setNodeRef, isOver } = useDroppable({ id: dropId, data: { type: 'topic', topicId: topic.id } });
  const activeDrag = useDroneHubActiveDrag();
  const [nativeOver, setNativeOver] = React.useState(false);
  const add = React.useCallback(async (items: CanvasTopicItem[]) => {
    if (items.length === 0) return;
    const ok = await changeCanvasTopics([{ type: 'add-items', container: { topicId: topic.id }, items }]);
    if (!ok) onError(useCanvasTopicsStore.getState().error ?? `“${topic.name}” could not take them.`);
    announceTopicChanged();
  }, [onError, topic.id, topic.name]);
  useDndMonitor({
    onDragEnd: (event) => {
      if (event.over?.id !== dropId) return;
      void add(topicItemsFromDrag(parseDroneHubDragData(event.active.data.current), false, droneById, () => false));
    },
  });
  const acceptsSidebarDrag = Boolean(activeDrag && activeDrag.type !== 'sidebar-group');
  const over = (isOver && acceptsSidebarDrag) || nativeOver;
  return (
    <div
      ref={setNodeRef}
      className={`rounded-[var(--sidebar-row-radius)] ${over ? 'bg-[var(--accent-subtle)] outline outline-1 outline-[var(--accent-border)]' : ''}`}
      onDragOver={(event) => {
        if (!hasCanvasItemDragData([...event.dataTransfer.types])) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        if (!nativeOver) setNativeOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setNativeOver(false);
      }}
      onDrop={(event) => {
        setNativeOver(false);
        const items = canvasItemsFromDrop(event.dataTransfer);
        if (items.length === 0) return;
        event.preventDefault();
        void add(items);
      }}
    >
      {children}
    </div>
  );
}
