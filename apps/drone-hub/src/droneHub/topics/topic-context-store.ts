import React from 'react';
import { create } from 'zustand';
import { ownedBy, topicMemberChatIds, type CanvasTopic, type CanvasTopicsState } from '@drone/hub-model';
import { profileStorageKey } from '../../profile-storage';
import { useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicsEnabled } from './topics-api';

const CURRENT_TOPIC_KEY = profileStorageKey('droneHub.topics.current');
const MAIN_PANE_VIEW_KEY = profileStorageKey('droneHub.topics.mainPaneView');

function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    // Kept for this session only.
  }
}

/**
 * The Topic the workspace is in: the one a chat or channel was opened from, or the open chat's home Topic. It shapes
 * the File Explorer's roots, the Changes explorer's worktrees, the Channels and Change requests windows, and the
 * drone header's breadcrumb. It stays while you move between the Topic's chats and channels, across drones.
 */
export const useCurrentTopicStore = create<{ topicId: string | null; set: (topicId: string | null) => void }>()((set) => ({
  topicId: read(CURRENT_TOPIC_KEY),
  set: (topicId) => {
    write(CURRENT_TOPIC_KEY, topicId);
    set({ topicId });
  },
}));

export function setCurrentTopic(topicId: string | null): void {
  if (useCurrentTopicStore.getState().topicId !== topicId) useCurrentTopicStore.getState().set(topicId);
}

/** The current Topic, when Topics are on and it still exists (not in trash). */
export function useCurrentTopic(): CanvasTopic | null {
  const enabled = useTopicsEnabled();
  const topicId = useCurrentTopicStore((state) => state.topicId);
  const topic = useCanvasTopicsStore((state) => (topicId ? state.topics.find((item) => item.id === topicId) ?? null : null));
  return enabled && topic && !topic.trashedAt ? topic : null;
}

/**
 * Which Topic the open chat puts the workspace in: the current one while the chat is its member, else the chat's home
 * Topic, else none.
 */
export function topicForChat(state: Pick<CanvasTopicsState, 'topics' | 'owners' | 'homes'>, currentTopicId: string | null, chatId: string): string | null {
  const live = (topicId: string | null | undefined) => {
    const topic = topicId ? state.topics.find((item) => item.id === topicId) : null;
    return topic && !topic.trashedAt ? topic : null;
  };
  const current = live(currentTopicId);
  if (current && topicMemberChatIds(current).includes(chatId)) return current.id;
  const home = live(state.owners.chats[chatId] ?? state.homes[chatId]);
  if (home) return home.id;
  // A linked member of exactly one Topic is in that one.
  const containing = state.topics.filter((topic) => !topic.trashedAt && topicMemberChatIds(topic).includes(chatId));
  return containing.length === 1 ? containing[0].id : null;
}

/** The browse ids of a Topic's workspaces: its own, then linked ones. */
export function topicWorkspaceBrowseIds(state: Pick<CanvasTopicsState, 'owners'>, topic: CanvasTopic): string[] {
  const own = ownedBy(state.owners, 'workspaces', topic.id).map((id) => `host:workspace-${id}`);
  const linked = topic.items.flatMap((item) => (item.kind === 'workspace' ? [item.browseId] : []));
  return [...new Set([...own, ...linked])];
}

/** The current Topic's workspaces (browse ids), for the File Explorer's roots. */
export function useCurrentTopicWorkspaceIds(): string[] {
  const topic = useCurrentTopic();
  const owners = useCanvasTopicsStore((state) => state.owners);
  return React.useMemo(() => (topic ? topicWorkspaceBrowseIds({ owners }, topic) : []), [owners, topic]);
}

/**
 * What shows in the main chat pane instead of the selected chat: a Topic's channel, or your direct messages with an
 * agent. It is its own view, not tied to whichever chat is selected underneath, so the Hub settling the selection
 * (a drone opening at its last chat) cannot hide it. Opening a chat or a drone ends it.
 */
export type MainPaneView =
  | { kind: 'channel'; channelId: string; topicId: string | null }
  | { kind: 'messages'; chatId: string; droneId: string; chatName: string };

const readView = (): MainPaneView | null => {
  try {
    const raw = JSON.parse(read(MAIN_PANE_VIEW_KEY) ?? 'null');
    if (raw?.kind === 'channel' && typeof raw.channelId === 'string') {
      return { kind: 'channel', channelId: raw.channelId, topicId: typeof raw.topicId === 'string' ? raw.topicId : null };
    }
    if (raw?.kind === 'messages' && typeof raw.chatId === 'string' && typeof raw.droneId === 'string' && typeof raw.chatName === 'string') {
      return { kind: 'messages', chatId: raw.chatId, droneId: raw.droneId, chatName: raw.chatName };
    }
    return null;
  } catch {
    return null;
  }
};

export const useMainPaneViewStore = create<{ view: MainPaneView | null; set: (view: MainPaneView | null) => void }>()((set) => ({
  view: readView(),
  set: (view) => {
    write(MAIN_PANE_VIEW_KEY, view ? JSON.stringify(view) : null);
    set({ view });
  },
}));

export function closeMainPaneView(): void {
  if (useMainPaneViewStore.getState().view) useMainPaneViewStore.getState().set(null);
}

export function showInMainPane(view: MainPaneView): void {
  useMainPaneViewStore.getState().set(view);
}

/** The view in the chat pane's place, if any. A channel shows only while Topics are on; messages always. */
export function useMainPaneView(): MainPaneView | null {
  const enabled = useTopicsEnabled();
  const view = useMainPaneViewStore((state) => state.view);
  if (!view) return null;
  return view.kind === 'channel' && !enabled ? null : view;
}

export type AgentOpenTarget = 'chat' | 'messages';
const AGENT_OPEN_DEFAULT_KEY = profileStorageKey('droneHub.agents.openDefault');
const AGENT_OPEN_BY_CHAT_KEY = profileStorageKey('droneHub.agents.openByChat');

const readByChat = (): Record<string, AgentOpenTarget> => {
  try {
    const raw = JSON.parse(read(AGENT_OPEN_BY_CHAT_KEY) ?? '{}');
    return Object.fromEntries(Object.entries(raw ?? {}).filter(([, value]) => value === 'chat' || value === 'messages')) as Record<string, AgentOpenTarget>;
  } catch {
    return {};
  }
};

/**
 * What a click on an agent opens: its chat or your messages with it. Each agent remembers the one you last switched
 * it to (Chat | Messages in the pane's tab); agents never switched follow the default (Settings → Topics).
 */
export const useAgentOpenStore = create<{
  defaultTarget: AgentOpenTarget;
  byChat: Record<string, AgentOpenTarget>;
  setDefault: (target: AgentOpenTarget) => void;
  remember: (chatId: string, target: AgentOpenTarget) => void;
}>()((set) => ({
  defaultTarget: read(AGENT_OPEN_DEFAULT_KEY) === 'messages' ? 'messages' : 'chat',
  byChat: readByChat(),
  setDefault: (target) => {
    write(AGENT_OPEN_DEFAULT_KEY, target);
    set({ defaultTarget: target });
  },
  remember: (chatId, target) => set((state) => {
    if (!chatId || state.byChat[chatId] === target) return state;
    const byChat = { ...state.byChat, [chatId]: target };
    write(AGENT_OPEN_BY_CHAT_KEY, JSON.stringify(byChat));
    return { byChat };
  }),
}));

export function agentOpenTarget(chatId: string | null | undefined): AgentOpenTarget {
  const state = useAgentOpenStore.getState();
  return (chatId && state.byChat[chatId]) || state.defaultTarget;
}
