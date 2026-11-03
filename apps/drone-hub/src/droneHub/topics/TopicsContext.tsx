import React from 'react';
import type { DroneSummary } from '../types';
import type { ChatAgentConfig } from '../../domain';
import type { UiMenuSelectEntry } from '../../ui/components/MenuSelect';

/**
 * What Topic views need from the app around them: the drones, and the app's own ways to open a chat and to start one.
 * Provided once at the app's root (DroneHubApp.tsx).
 */
export type TopicsContextValue = {
  drones: DroneSummary[];
  droneById: Record<string, DroneSummary>;
  /** Opens a chat as the sidebar does; the Topic page closes. */
  openChat: (droneId: string, chatName: string) => void;
  /** Opens a drone at a chat with its canvas showing the Topic's board. */
  openCanvas: (droneId: string, chatName: string, topicId: string) => void;
  /** Chats answering now, by chat node id (createCanvasChatNodeId). */
  busyChatNodeIds: ReadonlySet<string>;
  /** Chats with an answer not seen yet, by chat node id. */
  unreadByChatNodeId: Readonly<Record<string, boolean>>;
  /** The chat open in the main area, if any. */
  selectedChat?: { droneId: string; chatName: string } | null;
  /** The agents a new chat can use, as the composers' agent menus list them. */
  agentEntries: UiMenuSelectEntry[];
  resolveAgentKey: (key: string) => ChatAgentConfig;
  /** The agent and model new chats start with (the app's spawn choice). */
  spawnAgentKey: string;
  spawnModel: string;
};

const EMPTY: TopicsContextValue = {
  drones: [],
  droneById: {},
  openChat: () => {},
  openCanvas: () => {},
  busyChatNodeIds: new Set(),
  unreadByChatNodeId: {},
  agentEntries: [],
  resolveAgentKey: () => ({ kind: 'builtin', id: 'cursor' }) as ChatAgentConfig,
  spawnAgentKey: 'builtin:cursor',
  spawnModel: '',
};

export const TopicsContext = React.createContext<TopicsContextValue>(EMPTY);

export function useTopicsContext(): TopicsContextValue {
  return React.useContext(TopicsContext);
}

/** A chat's current name and drone, by its stable id. */
export function findChatById(drones: readonly DroneSummary[], chatId: string): { drone: DroneSummary; chatName: string } | null {
  for (const drone of drones) {
    for (const [chatName, id] of Object.entries(drone.chatIds ?? {})) if (id === chatId) return { drone, chatName };
  }
  return null;
}
