import React from 'react';

/**
 * Which chats of change request agent drones are working, from the drone summaries the app
 * already polls: a request's agents read as reviewing while their chats are busy.
 */
let busyChatKeys = new Set<string>();
const listeners = new Set<() => void>();

const chatKey = (droneId: string, chatName: string) => `${droneId}\u0000${chatName}`;

export function publishChangeRequestAgentActivity(
  drones: ReadonlyArray<{ id: string; changeRequestAgents?: unknown; busyChats?: string[] }>,
): void {
  const next = new Set<string>();
  for (const drone of drones) {
    if (!drone.changeRequestAgents) continue;
    for (const chatName of drone.busyChats ?? []) next.add(chatKey(drone.id, chatName));
  }
  if (next.size === busyChatKeys.size && [...next].every((key) => busyChatKeys.has(key))) return;
  busyChatKeys = next;
  for (const listener of listeners) listener();
}

export function isChangeRequestAgentChatBusy(droneId: string, chatName: string): boolean {
  return busyChatKeys.has(chatKey(droneId, chatName));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Re-renders when any agent chat starts or stops working. */
export function useChangeRequestAgentActivity(): ReadonlySet<string> {
  return React.useSyncExternalStore(subscribe, () => busyChatKeys);
}
