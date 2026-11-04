import type { AgentChatWorkspaces } from '../assistant/chat-agent-workspaces';
import { changeRequestHomeTargetId, type ChangeRequestHomes } from './change-request-homes';

/** How long a landed or closed request's home stays in place before it goes to the archive. */
export const CHANGE_REQUEST_HOME_KEEP_MS = 30 * 24 * 60 * 60_000;

type HomeRequest = {
  number: number;
  status: string;
  chatId?: string | null;
  droneId?: string | null;
  chatName?: string | null;
  mergedAt?: string | null;
  closedAt?: string | null;
};

/**
 * A change request's home over its life. While the request is open, its own chat reads and writes there (given when
 * the request is made, or for an older open request the first time the Hub hears of it). When it lands or closes, the
 * chat keeps reading but no longer writes. 30 days after that the home goes to the archive (beside archived chat
 * homes): it leaves the workspace lists, and images in the request's description and comments still load from it.
 * Other chats read a home through read_change_request_home_file; the user reads and writes it in the explorer.
 */
export function createChangeRequestHomeKeeper(deps: {
  homes: ChangeRequestHomes;
  workspaces: Pick<AgentChatWorkspaces, 'reconcileAccess'>;
  log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
  now?: () => number;
}) {
  const now = deps.now ?? (() => Date.now());
  // What the request's chat was last given, so each change is made once per Hub run.
  const given = new Map<string, 'write' | 'read'>();
  const warn = (message: string, request: HomeRequest, error: unknown) =>
    deps.log?.('warn', message, {
      requestNumber: request.number,
      chatId: request.chatId,
      error: error instanceof Error ? error.message : String(error),
    });

  /** Grants follow the request: write while open, read once it lands or closes. */
  const follow = async (request: HomeRequest): Promise<void> => {
    if (!request.chatId || !request.droneId || !request.chatName) return;
    const key = `${request.number}:${request.chatId}`;
    const want = request.status === 'open' ? 'write' : 'read';
    if (given.get(key) === want) return;
    given.set(key, want);
    const chat = { droneId: request.droneId, chatName: request.chatName };
    const target = changeRequestHomeTargetId(request.number);
    try {
      if (want === 'write') {
        await deps.homes.ensure(request.number);
        await deps.workspaces.reconcileAccess(chat, target, (current) =>
          current?.read && current.write ? current : { read: true, write: true, execute: current?.execute ?? false }, { kind: 'hub', reason: `its change request #${request.number}` });
      } else {
        // Only a grant this gave is narrowed; a chat that never had one gets none.
        await deps.workspaces.reconcileAccess(chat, target, (current) => (current ? { ...current, write: false, execute: false } : null));
      }
    } catch (error) {
      warn('a change request home grant could not follow its request', request, error);
    }
  };

  /** Homes of requests that landed or closed more than 30 days ago go to the archive. Answers the numbers archived. */
  const sweep = async (recordOf: (number: number) => HomeRequest | null): Promise<number[]> => {
    const archived: number[] = [];
    for (const home of await deps.homes.list()) {
      const request = recordOf(home.number);
      if (!request || request.status === 'open') continue;
      // Requests that ended before this Hub run heard of them stop being written to as well.
      await follow(request);
      const ended = Date.parse(String(request.mergedAt ?? request.closedAt ?? ''));
      if (!Number.isFinite(ended) || now() - ended < CHANGE_REQUEST_HOME_KEEP_MS) continue;
      try {
        // Its chat's grant goes with it: a workspace that is no longer there.
        if (request.chatId && request.droneId && request.chatName) {
          await deps.workspaces
            .reconcileAccess({ droneId: request.droneId, chatName: request.chatName }, changeRequestHomeTargetId(home.number), () => null)
            .catch((error) => warn('a change request home grant could not be removed', request, error));
        }
        if (await deps.homes.archive(home.number)) archived.push(home.number);
      } catch (error) {
        warn('a change request home could not be archived', request, error);
      }
    }
    return archived;
  };

  return { follow, sweep };
}
