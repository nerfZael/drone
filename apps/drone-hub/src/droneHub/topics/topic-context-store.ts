import React from 'react';
import { create } from 'zustand';
import { ownedBy, topicMemberChatIds, type CanvasTopic, type CanvasTopicsState } from '@drone/hub-model';
import { profileStorageKey } from '../../profile-storage';
import { useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicsEnabled } from './topics-api';

const CURRENT_TOPIC_KEY = profileStorageKey('droneHub.topics.current');
const CHANNEL_SLOT_KEY = profileStorageKey('droneHub.topics.channelSlot');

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

export type ChannelSlot = { channelId: string; topicId: string | null; chatKey: string };

const readSlot = (): ChannelSlot | null => {
  try {
    const raw = JSON.parse(read(CHANNEL_SLOT_KEY) ?? 'null');
    return raw && typeof raw.channelId === 'string' && typeof raw.chatKey === 'string'
      ? { channelId: raw.channelId, topicId: typeof raw.topicId === 'string' ? raw.topicId : null, chatKey: raw.chatKey }
      : null;
  } catch {
    return null;
  }
};

/**
 * A channel shown where the chat shows, over the chat that was open (`chatKey`). Opening any chat takes it away; so
 * does the workspace moving to another chat, since the key then no longer matches.
 */
export const useChannelSlotStore = create<{ slot: ChannelSlot | null; set: (slot: ChannelSlot | null) => void }>()((set) => ({
  slot: readSlot(),
  set: (slot) => {
    write(CHANNEL_SLOT_KEY, slot ? JSON.stringify(slot) : null);
    set({ slot });
  },
}));

export const chatSlotKey = (droneId: string, chatName: string | null | undefined) => `${droneId}\u0000${String(chatName ?? '').trim() || 'default'}`;

export function closeChannelSlot(): void {
  if (useChannelSlotStore.getState().slot) useChannelSlotStore.getState().set(null);
}

export function showChannelInSlot(slot: ChannelSlot): void {
  useChannelSlotStore.getState().set(slot);
}

/** The channel to show in place of the chat `droneId`/`chatName`, if one is open over it. */
export function useChannelInSlot(droneId: string, chatName: string | null | undefined): ChannelSlot | null {
  const enabled = useTopicsEnabled();
  const slot = useChannelSlotStore((state) => state.slot);
  return enabled && slot && slot.chatKey === chatSlotKey(droneId, chatName) ? slot : null;
}
