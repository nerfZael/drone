/** Asks the app to show a chat, as the sidebar would; for places that hold a chat's identity but not the navigation. */
export const OPEN_DRONE_CHAT_EVENT = 'drone-hub:open-drone-chat';

export type OpenDroneChatRequest = { droneId: string; chatName: string };

export function requestOpenDroneChat(droneId: string, chatName: string): void {
  window.dispatchEvent(new CustomEvent<OpenDroneChatRequest>(OPEN_DRONE_CHAT_EVENT, { detail: { droneId, chatName } }));
}
