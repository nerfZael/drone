import type { AgentChatWorkspaces } from '../assistant/chat-agent-workspaces';
import { changeRequestHomeTargetId, type ChangeRequestHomes } from './change-request-homes';

/**
 * A change request's own chat writes in the request's home: given when the request is made, or for an older open
 * request the first time the Hub hears of it. It keeps it after the request lands. Other chats read the home through
 * read_change_request_home_file; the user reads and writes it in the explorer.
 */
export function createChangeRequestHomeAccess(deps: {
  homes: ChangeRequestHomes;
  workspaces: Pick<AgentChatWorkspaces, 'reconcileAccess'>;
  log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
}) {
  const granted = new Set<string>();
  return async (request: {
    number: number;
    status: string;
    chatId?: string | null;
    droneId?: string | null;
    chatName?: string | null;
  }): Promise<void> => {
    if (request.status !== 'open' || !request.chatId || !request.droneId || !request.chatName) return;
    const key = `${request.number}:${request.chatId}`;
    if (granted.has(key)) return;
    granted.add(key);
    try {
      await deps.homes.ensure(request.number);
      await deps.workspaces.reconcileAccess(
        { droneId: request.droneId, chatName: request.chatName },
        changeRequestHomeTargetId(request.number),
        (current) => (current?.read && current.write ? current : { read: true, write: true, execute: current?.execute ?? false }),
      );
    } catch (error) {
      deps.log?.('warn', 'a change request home could not be granted to its chat', {
        requestNumber: request.number,
        chatId: request.chatId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
