/** Asks the app to show a chat, as the sidebar would; for places that hold a chat's identity but not the navigation. */
export const OPEN_DRONE_CHAT_EVENT = 'drone-hub:open-drone-chat';

export type OpenDroneChatRequest = {
  droneId: string;
  chatName: string;
  /**
   * Keep the current drone's workspace: a chat of another drone opens in a floating window over it
   * instead of switching drones. For links inside a pane, such as Change requests, that should stay put.
   */
  keepWorkspace?: boolean;
};

export function requestOpenDroneChat(droneId: string, chatName: string, options: { keepWorkspace?: boolean } = {}): void {
  window.dispatchEvent(
    new CustomEvent<OpenDroneChatRequest>(OPEN_DRONE_CHAT_EVENT, {
      detail: { droneId, chatName, ...(options.keepWorkspace ? { keepWorkspace: true } : {}) },
    }),
  );
}
