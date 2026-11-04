import type { ChannelSummary } from '../channels/channels-api';

const isAgentConversation = (channel: ChannelSummary) => channel.kind === 'direct' && !channel.directWithUser && (channel.directMembers?.length ?? 0) >= 2;
const newestFirst = (a: ChannelSummary, b: ChannelSummary) => (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt);

/** Conversations between two agents that are both in `chatIds` (a Topic's members), newest first. */
export function agentConversationsAmong(channels: readonly ChannelSummary[] | undefined, chatIds: ReadonlySet<string>): ChannelSummary[] {
  return (channels ?? [])
    .filter((channel) => isAgentConversation(channel) && channel.directMembers!.every((member) => chatIds.has(member.chatId)))
    .sort(newestFirst);
}

/** One agent's conversations with other agents, newest first. */
export function agentConversationsOf(channels: readonly ChannelSummary[] | undefined, chatId: string): ChannelSummary[] {
  return (channels ?? [])
    .filter((channel) => isAgentConversation(channel) && channel.directMembers!.some((member) => member.chatId === chatId))
    .sort(newestFirst);
}

/** The other agent in a conversation, from one agent's side. */
export function otherAgent(channel: ChannelSummary, chatId: string) {
  return channel.directMembers?.find((member) => member.chatId !== chatId) ?? null;
}
