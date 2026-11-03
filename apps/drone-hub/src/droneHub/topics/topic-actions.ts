import { isFullTopic, type CanvasTopic } from '@drone/hub-model';
import type { AppConfirmationOptions } from '../../ui/AppConfirmDialog';
import { deleteTopic as deleteCanvasTopic, renameTopic as renameCanvasTopic } from '../canvas/topic-items';
import { closeTopicPage, useTopicPageStore } from './topic-page-store';
import { announceTopicChanged } from './topics-api';

export function renameTopic(topicId: string, name: string): void {
  renameCanvasTopic(topicId, name);
  announceTopicChanged();
}

/**
 * Deletes a Topic after asking. Its chats, channels and workspaces stay: channels and workspaces it owned become plain
 * ones, and its members keep the access they had.
 */
export async function deleteTopic(topic: CanvasTopic, confirm: (options: AppConfirmationOptions) => Promise<boolean>): Promise<void> {
  const ok = await confirm({
    title: `Delete the topic “${topic.name}”?`,
    message: isFullTopic(topic)
      ? 'Its chats, channels and workspaces stay. Its channels and workspaces become ordinary ones, and its members keep their access.'
      : 'Its chats, drones and files stay; only the topic and its board go.',
    confirmLabel: 'Delete topic',
    destructive: true,
  });
  if (!ok) return;
  if (useTopicPageStore.getState().topicId === topic.id) closeTopicPage();
  deleteCanvasTopic(topic.id);
  announceTopicChanged();
}
