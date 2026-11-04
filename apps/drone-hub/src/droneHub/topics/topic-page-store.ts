import type React from 'react';
import { create } from 'zustand';

export type TopicPageTab = 'overview' | 'members' | 'channels';

const isTab = (tab: unknown): tab is TopicPageTab => tab === 'overview' || tab === 'members' || tab === 'channels';

/**
 * Which Topic page the main area shows, if any. It opens where a drone's workspace opens; opening a chat, a drone, or
 * Settings closes it.
 */
export const useTopicPageStore = create<{
  topicId: string | null;
  tab: TopicPageTab;
  open: (topicId: string, tab?: TopicPageTab) => void;
  setTab: (tab: TopicPageTab) => void;
  close: () => void;
  /** Bumped to ask the open page to start renaming its Topic (F2). */
  renameRequest: number;
  requestRename: () => void;
}>()((set) => ({
  renameRequest: 0,
  requestRename: () => set((state) => ({ renameRequest: state.renameRequest + 1 })),
  topicId: null,
  tab: 'overview',
  open: (topicId, tab) => set((state) => ({ topicId, tab: tab ?? (state.topicId === topicId && isTab(state.tab) ? state.tab : 'overview') })),
  setTab: (tab) => set({ tab }),
  close: () => set({ topicId: null }),
}));

export function openTopicPage(topicId: string, tab?: TopicPageTab): void {
  useTopicPageStore.getState().open(topicId, tab);
}

/** F2 with nothing held and not typing: the key that renames chats, drones and Topics. */
export function isPlainF2(event: KeyboardEvent | React.KeyboardEvent): boolean {
  return event.key === 'F2' && !event.repeat && !('isComposing' in event && event.isComposing) && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

export function closeTopicPage(): void {
  if (useTopicPageStore.getState().topicId) useTopicPageStore.getState().close();
}
