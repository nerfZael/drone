import { agentOpenTarget, showInMainPane, useAgentOpenStore, type AgentOpenTarget } from './topic-context-store';

export type AgentRef = { droneId: string; chatName: string; chatId: string };

/**
 * Opens an agent where chats open: its chat, or your direct messages with it in the chat's place. With no `target`,
 * the agent's remembered choice (or the default) decides.
 */
export function openAgent(openChat: (droneId: string, chatName: string) => void, agent: AgentRef, target: AgentOpenTarget = agentOpenTarget(agent.chatId)): void {
  // Opening the chat ends any view shown in its place; messages then go over it.
  openChat(agent.droneId, agent.chatName);
  if (target === 'messages') showInMainPane({ kind: 'messages', ...agent });
}

/** Switches an agent between its chat and your messages, and remembers the choice for its next click. */
export function switchAgentView(openChat: (droneId: string, chatName: string) => void, agent: AgentRef, target: AgentOpenTarget): void {
  useAgentOpenStore.getState().remember(agent.chatId, target);
  openAgent(openChat, agent, target);
}
