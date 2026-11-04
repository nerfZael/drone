import React from 'react';
import { create } from 'zustand';
import type { CanvasTopic } from '@drone/hub-model';
import { requestJson } from '../http';
import { subscribeDesktopEvents } from '../app/desktop-events';
import { loadCanvasTopics } from '../canvas/canvas-topics-store';

/** The Hub's Topics API (apps/drone/src/hub/topics/topic-routes.ts), as the user. */

export type TopicAccessLevel = 'read' | 'write';
export type Permissions = { read: boolean; write: boolean; execute: boolean };
export type TopicSettings = { enabled: boolean; ownedAccess: TopicAccessLevel; linkedAccess: TopicAccessLevel };
export type ChannelSubscription = 'none' | 'mentions' | 'all';

export type TopicMemberView = {
  chatId: string;
  droneId: string;
  droneName: string;
  chatName: string;
  missing: boolean;
  owned: boolean;
  addedBy: string | null;
  home: boolean;
  channels: Record<string, ChannelSubscription>;
  workspaces: Record<string, { access: Permissions | null; topicLevel: TopicAccessLevel | null; otherSource: boolean }>;
};

export type TopicChannelView = { id: string; name: string; default: boolean; memberCount: number };
export type TopicWorkspaceView = { id: string; name: string; root: string; missing: boolean; owned: boolean; default: boolean; browseId: string };

export type TopicDetail = {
  topic: CanvasTopic;
  full: boolean;
  members: TopicMemberView[];
  channels: TopicChannelView[];
  workspaces: TopicWorkspaceView[];
};

const post = <T>(url: string, body: unknown = {}) =>
  requestJson<T>(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** Topic changes show on the canvas and in every Topics view at once. */
async function afterChange<T>(run: Promise<T>): Promise<T> {
  const result = await run;
  void loadCanvasTopics();
  announceTopicChanged();
  return result;
}

const enc = encodeURIComponent;

export const topicsApi = {
  detail: (topicId: string) => requestJson<{ detail: TopicDetail }>(`/api/topics/${enc(topicId)}`).then((result) => result.detail),
  create: (input: { name: string; chatIds?: string[]; fromChannelId?: string; repoPath?: string; full?: boolean }) =>
    afterChange(post<{ topic: CanvasTopic }>('/api/topics', input).then((result) => result.topic)),
  setUp: (topicId: string) => afterChange(post<{ topic: CanvasTopic }>(`/api/topics/${enc(topicId)}/setup`)),
  addMembers: (topicId: string, chatIds: string[], owned: boolean) =>
    afterChange(post(`/api/topics/${enc(topicId)}/members`, { chatIds, owned })),
  removeMember: (topicId: string, chatId: string) =>
    afterChange(requestJson(`/api/topics/${enc(topicId)}/members/${enc(chatId)}`, { method: 'DELETE' })),
  createChannel: (topicId: string, name: string, chatIds: string[] = []) =>
    afterChange(post<{ channel: { id: string; name: string } }>(`/api/topics/${enc(topicId)}/channels`, { name, chatIds }).then((result) => result.channel)),
  createWorkspace: (topicId: string, name: string) =>
    afterChange(post(`/api/topics/${enc(topicId)}/workspaces`, { name })),
  linkWorkspace: (topicId: string, workspaceId: string) =>
    afterChange(post(`/api/topics/${enc(topicId)}/linked-workspaces`, { workspaceId })),
  unlinkWorkspace: (topicId: string, workspaceId: string) =>
    afterChange(requestJson(`/api/topics/${enc(topicId)}/linked-workspaces/${enc(workspaceId)}`, { method: 'DELETE' })),
  setAccess: (topicId: string, chatId: string, workspaceId: string, level: TopicAccessLevel | null) =>
    afterChange(post(`/api/topics/${enc(topicId)}/access`, { chatId, workspaceId, level })),
  setHome: (chatId: string, topicId: string | null) => afterChange(post('/api/topics/home', { chatId, topicId })),
  move: (kind: 'chats' | 'channels' | 'workspaces', id: string, topicId: string) =>
    afterChange(post('/api/topics/move', { kind, id, topicId })),
  setStatusDocument: (topicId: string, link: string) =>
    afterChange(post(`/api/topics/${enc(topicId)}/status-document`, { link })),
  settings: () => requestJson<{ settings?: Partial<TopicSettings> }>('/api/topics/settings').then((result) => parseTopicSettings(result?.settings)),
  updateSettings: (patch: Partial<TopicSettings>) =>
    post<{ settings?: Partial<TopicSettings> }>('/api/topics/settings', patch).then((result) => {
      const settings = parseTopicSettings(result?.settings);
      useTopicSettingsStore.setState({ settings, loaded: true });
      return settings;
    }),
};

// ------------------------------------------------------------------------------------------------ change signal

/** Bumped whenever this window changes a Topic or the Hub says Topics changed: open Topic views read again. */
export const useTopicRevision = create<{ revision: number }>()(() => ({ revision: 0 }));

export function announceTopicChanged(): void {
  useTopicRevision.setState((state) => ({ revision: state.revision + 1 }));
}

// ------------------------------------------------------------------------------------------------ settings

export const DEFAULT_TOPIC_SETTINGS: TopicSettings = { enabled: false, ownedAccess: 'write', linkedAccess: 'read' };

/** Settings as the Hub sent them, with the defaults for anything missing (an older Hub sends none). */
export function parseTopicSettings(value: unknown): TopicSettings {
  const raw = value && typeof value === 'object' ? (value as Partial<TopicSettings>) : {};
  const level = (field: unknown, fallback: TopicAccessLevel): TopicAccessLevel => (field === 'read' || field === 'write' ? field : fallback);
  return {
    enabled: raw.enabled === true,
    ownedAccess: level(raw.ownedAccess, DEFAULT_TOPIC_SETTINGS.ownedAccess),
    linkedAccess: level(raw.linkedAccess, DEFAULT_TOPIC_SETTINGS.linkedAccess),
  };
}

export const useTopicSettingsStore = create<{ settings: TopicSettings; loaded: boolean }>()(() => ({
  settings: DEFAULT_TOPIC_SETTINGS,
  loaded: false,
}));

let settingsListeners = 0;
let unsubscribeSettings: (() => void) | null = null;

async function loadTopicSettings(): Promise<void> {
  try {
    useTopicSettingsStore.setState({ settings: await topicsApi.settings(), loaded: true });
  } catch {
    // A Hub without Topics: they stay off.
    useTopicSettingsStore.setState({ loaded: true });
  }
}

/** Reads the Topic settings and keeps them, and every open Topic view, current while anything shows them. */
export function subscribeTopicSettings(): () => void {
  settingsListeners += 1;
  if (settingsListeners === 1) {
    void loadTopicSettings();
    unsubscribeSettings = subscribeDesktopEvents({
      handlers: {
        canvas_topics_changed: () => {
          void loadTopicSettings();
          announceTopicChanged();
        },
        channels_changed: () => announceTopicChanged(),
      },
      onConnectedChange: (connected) => {
        if (connected) void loadTopicSettings();
      },
    });
  }
  return () => {
    settingsListeners -= 1;
    if (settingsListeners > 0) return;
    unsubscribeSettings?.();
    unsubscribeSettings = null;
  };
}

export function useTopicsEnabled(): boolean {
  React.useEffect(() => subscribeTopicSettings(), []);
  return useTopicSettingsStore((state) => state.settings.enabled);
}

