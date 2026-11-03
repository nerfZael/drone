import { create } from 'zustand';

export type TopicPageTab = 'overview' | 'members' | 'channels' | 'files' | 'branches' | 'change-requests' | 'issues' | 'canvas';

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
}>()((set) => ({
  topicId: null,
  tab: 'overview',
  open: (topicId, tab) => set((state) => ({ topicId, tab: tab ?? (state.topicId === topicId ? state.tab : 'overview') })),
  setTab: (tab) => set({ tab }),
  close: () => set({ topicId: null }),
}));

export function openTopicPage(topicId: string, tab?: TopicPageTab): void {
  useTopicPageStore.getState().open(topicId, tab);
}

export function closeTopicPage(): void {
  if (useTopicPageStore.getState().topicId) useTopicPageStore.getState().close();
}
