import { create } from 'zustand';
import { profileStorageKey } from '../../profile-storage';
import { useDesktopToolWindows } from '../app/desktop-tool-windows';
import { refetchChannelLists, startUserDirectMessage } from './channels-api';

const SELECTED_CHANNEL_KEY = profileStorageKey('droneHub.channels.selected');
const MEMBERS_OPEN_KEY = profileStorageKey('droneHub.channels.membersOpen');
const DIRECT_OPEN_KEY = profileStorageKey('droneHub.channels.directOpen');
const TOPIC_ONLY_KEY = profileStorageKey('droneHub.channels.topicOnly');

/** Asks the selected drone's workspace to show the Channels window. */
export const OPEN_CHANNELS_PANE_EVENT = 'droneHub:channels:open';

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
    // Storage can be unavailable; the choice then lasts for this session.
  }
}

/** Which channel the Channels windows show; shared, so a docked and a desktop window agree. */
export const useChannelsUiStore = create<{
  selectedChannelId: string | null;
  membersOpen: boolean;
  /** The Between agents section of the channel list (agents' own direct messages) is expanded. */
  directOpen: boolean;
  /** In a Topic, the Channels windows show its channels only (not every channel). */
  topicOnly: boolean;
  setTopicOnly(topicOnly: boolean): void;
  select(channelId: string | null): void;
  setMembersOpen(open: boolean): void;
  setDirectOpen(open: boolean): void;
}>((set) => ({
  selectedChannelId: read(SELECTED_CHANNEL_KEY),
  membersOpen: read(MEMBERS_OPEN_KEY) !== 'false',
  directOpen: read(DIRECT_OPEN_KEY) === 'true',
  topicOnly: read(TOPIC_ONLY_KEY) !== 'false',
  setTopicOnly(topicOnly) {
    write(TOPIC_ONLY_KEY, topicOnly ? 'true' : 'false');
    set({ topicOnly });
  },
  setDirectOpen(open) {
    write(DIRECT_OPEN_KEY, open ? 'true' : 'false');
    set({ directOpen: open });
  },
  select(channelId) {
    write(SELECTED_CHANNEL_KEY, channelId);
    set({ selectedChannelId: channelId });
  },
  setMembersOpen(open) {
    write(MEMBERS_OPEN_KEY, open ? 'true' : 'false');
    set({ membersOpen: open });
  },
}));

/**
 * Shows a channel: selects it and brings up a Channels window. A Channels desktop window
 * that is already open comes to the front; otherwise the selected drone's workspace opens
 * the pane, or, with no drone open, a desktop window does.
 */
export function openChannel(channelId: string): void {
  useChannelsUiStore.getState().select(channelId);
  if (typeof window === 'undefined') return;
  const desktopWindows = useDesktopToolWindows.getState();
  if (Object.values(desktopWindows.windows).some((item) => item.tab === 'channels')) {
    desktopWindows.open('channels');
    return;
  }
  const event = new Event(OPEN_CHANNELS_PANE_EVENT, { cancelable: true });
  if (window.dispatchEvent(event)) desktopWindows.open('channels');
}

/** Opens your direct conversation with an agent chat in a Channels window, creating it the first time. */
export async function messageChatInChannels(droneId: string, chatName: string): Promise<void> {
  const channel = await startUserDirectMessage({ droneId, chatName });
  // Open windows learn of a new conversation before they are told to show it.
  await refetchChannelLists();
  openChannel(channel.id);
}

/** For menus with no place to show an error: a conversation that could not open is logged. */
export function warnDirectMessageFailed(error: unknown): void {
  console.warn('Could not open direct messages', error);
}

/** Channels on screen in a focused window right now, from any Channels window (docked or desktop). */
const channelsBeingRead = new Map<string, number>();

export function markChannelBeingRead(channelId: string): () => void {
  channelsBeingRead.set(channelId, (channelsBeingRead.get(channelId) ?? 0) + 1);
  return () => {
    const count = (channelsBeingRead.get(channelId) ?? 1) - 1;
    if (count > 0) channelsBeingRead.set(channelId, count);
    else channelsBeingRead.delete(channelId);
  };
}

export function isChannelBeingRead(channelId: unknown): boolean {
  return typeof channelId === 'string' && channelsBeingRead.has(channelId);
}
