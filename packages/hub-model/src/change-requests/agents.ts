/** CLI agents a change request agent can run as: the ones the Drone Hub MCP preset serves, so they can comment. */
export const CHANGE_REQUEST_AGENT_KINDS = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'cursor', label: 'Cursor' },
] as const;

export type ChangeRequestAgentKind = (typeof CHANGE_REQUEST_AGENT_KINDS)[number]['id'];

/** An agent defined in Settings → Change requests, started on a change request with one click. */
export type ChangeRequestAgentDefinition = {
  id: string;
  name: string;
  /** The first message the agent's chat gets; the Hub adds the request's context after it. */
  initialMessage: string;
  agentId: string;
  /** Null uses the agent's default model. */
  model: string | null;
  /** Reasoning level, as the chat composer sets it; null uses the model's default. */
  reasoning: string | null;
  /**
   * After its first comment, the agent's chat is subscribed to replies and edits by the request's
   * author chat or a person, in threads it wrote in, so it can follow up. Other agents never wake it.
   */
  wakeOnReplies: boolean;
  createdAt: string;
  updatedAt: string;
};

/** starting: container, branches or chat are being prepared. ended: the request completed and its container was deleted. */
export type ChangeRequestAgentRunStatus = 'starting' | 'running' | 'failed' | 'ended';

/** One start of an agent on a change request: one chat in the request's agent container. */
export type ChangeRequestAgentRun = {
  id: string;
  requestNumber: number;
  definitionId: string | null;
  agentName: string;
  /** The revision its worktree holds. */
  revision: number | null;
  status: ChangeRequestAgentRunStatus;
  /** What a starting run is doing, for the UI. */
  phase: string | null;
  droneId: string | null;
  chatId: string | null;
  chatName: string | null;
  worktreePath: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};
