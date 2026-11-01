import { create } from 'zustand';

/**
 * A chat of another drone shown in place of the current drone's main chat, such as a change request
 * agent's: the workspace and its tool panes stay on the current drone. It belongs to the drone and
 * chat it was opened over, and goes when either changes.
 */
export type VisitedChat = {
  hostDroneId: string;
  /** Null until the workspace notes which of its chats was main when the visit opened. */
  hostChatName: string | null;
  droneId: string;
  chatName: string;
};

export const useVisitedChatStore = create<{
  visit: VisitedChat | null;
  open: (visit: VisitedChat) => void;
  setHostChat: (chatName: string) => void;
  close: () => void;
}>()((set) => ({
  visit: null,
  open: (visit) => set({ visit }),
  setHostChat: (hostChatName) => set((state) => (state.visit ? { visit: { ...state.visit, hostChatName } } : state)),
  close: () => set({ visit: null }),
}));
