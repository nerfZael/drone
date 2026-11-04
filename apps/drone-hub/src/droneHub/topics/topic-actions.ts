import { isFullTopic, ownedBy, type CanvasTopic } from '@drone/hub-model';
import { create } from 'zustand';
import type { AppConfirmationOptions } from '../../ui/AppConfirmDialog';
import { deleteTopic as deleteCanvasTopic, renameTopic as renameCanvasTopic } from '../canvas/topic-items';
import { loadCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { requestJson } from '../http';
import { closeTopicPage, useTopicPageStore } from './topic-page-store';
import { announceTopicChanged } from './topics-api';

export function renameTopic(topicId: string, name: string): void {
  renameCanvasTopic(topicId, name);
  announceTopicChanged();
}

/** The full Topic waiting for the delete dialog's answer. */
export const useTopicDeleteStore = create<{ topic: CanvasTopic | null; close: () => void }>()((set) => ({
  topic: null,
  close: () => set({ topic: null }),
}));

const post = (url: string, body: unknown = {}) =>
  requestJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function afterTrashChange(): Promise<void> {
  await loadCanvasTopics();
  announceTopicChanged();
}

/**
 * Deletes a Topic. A full Topic goes to trash, after the delete dialog (which can keep its chats); a plain one is
 * deleted after a confirmation, as canvas topics always were.
 */
export async function deleteTopic(topic: CanvasTopic, confirm: (options: AppConfirmationOptions) => Promise<boolean>): Promise<void> {
  if (isFullTopic(topic)) {
    useTopicDeleteStore.setState({ topic });
    return;
  }
  const ok = await confirm({
    title: `Delete the topic “${topic.name}”?`,
    message: 'Its chats, drones and files stay; only the topic and its board go.',
    confirmLabel: 'Delete topic',
    destructive: true,
  });
  if (!ok) return;
  if (useTopicPageStore.getState().topicId === topic.id) closeTopicPage();
  deleteCanvasTopic(topic.id);
  announceTopicChanged();
}

export async function trashTopic(topicId: string, keepChats: boolean): Promise<void> {
  if (useTopicPageStore.getState().topicId === topicId) closeTopicPage();
  await post(`/api/topics/${encodeURIComponent(topicId)}/trash`, { keepChats });
  await afterTrashChange();
}

export async function restoreTopic(topicId: string): Promise<void> {
  await post(`/api/topics/${encodeURIComponent(topicId)}/restore`);
  await afterTrashChange();
}

export async function deleteTopicForever(topicId: string): Promise<void> {
  await post(`/api/topics/${encodeURIComponent(topicId)}/delete-forever`);
  await afterTrashChange();
}

/** The chats a Topic owns, by id: what goes to trash with it. */
export function ownedChatIds(topicId: string): string[] {
  return ownedBy(useCanvasTopicsStore.getState().owners, 'chats', topicId);
}
