import type { HubRouter } from '../hub-router';
import { canvasTopics } from '../canvas-topics';
import type { ChannelService } from '../channels/channel-service';
import type { ChannelChatLocation } from '../channels/channel-model';
import type { AgentChatWorkspaces } from '../assistant/chat-agent-workspaces';
import { userWorkspaces, userWorkspaceTargetId } from '../user-workspaces';
import { TopicGrants } from './topic-grants';
import {
  TopicService,
  workspaceIdOfTarget,
  type TopicAccessPort,
  type TopicChannelPort,
  type TopicWorkspacePort,
} from './topic-service';
import { TopicViews, type TopicChangeRequestRecord } from './topic-views';
import { registerTopicRoutes } from './topic-routes';
import { setTopicChatCreatedHook, setTopicChatStartedHook } from './topic-hooks';

const USER = { kind: 'user' } as const;

export function channelPort(channels: ChannelService): TopicChannelPort {
  return {
    create: async (name) => {
      const channel = await channels.createChannel(USER, name);
      return { id: channel.id, name: channel.name };
    },
    exists: (channelId) => channels.channelName(channelId) !== null,
    name: (channelId) => channels.channelName(channelId),
    rename: async (channelId, name) => {
      await channels.renameChannel(USER, channelId, name);
    },
    addMembers: async (channelId, chatIds) => {
      if (chatIds.length) await channels.addMembers(USER, channelId, chatIds.map((chatId) => ({ chatId })));
    },
    removeMember: (channelId, chatId) => channels.removeMember(USER, channelId, { chatId }),
    memberIds: (channelId) => channels.listMembers(USER, channelId).map((member) => member.chatId),
    members: (channelId) => channels.listMembers(USER, channelId).map((member) => ({ chatId: member.chatId, subscription: member.subscription })),
    setSubscription: async (channelId, chatId, mode) => {
      await channels.updateMember(USER, channelId, chatId, { subscription: mode });
    },
    postAsChat: async (chat, channelId, text) => {
      await channels.postMessage({ kind: 'chat', chatId: chat.chatId, droneId: chat.droneId, chatName: chat.chatName }, channelId, { text });
    },
  };
}

export const workspacePort: TopicWorkspacePort = {
  createIn: async (name, parents) => {
    const workspace = await userWorkspaces().createIn(name, parents);
    return { id: workspace.id, name: workspace.name, root: workspace.root, missing: workspace.missing };
  },
  list: async () => (await userWorkspaces().state()).workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    root: workspace.root,
    missing: workspace.missing,
  })),
};

export function accessPort(workspaces: Pick<AgentChatWorkspaces, 'reconcileAccess' | 'accessById'>): TopicAccessPort {
  return {
    reconcile: async (chat, workspaceId, decide) => {
      await workspaces.reconcileAccess({ droneId: chat.droneId, chatName: chat.chatName }, userWorkspaceTargetId(workspaceId), decide);
    },
    accessByWorkspace: async (chat) => {
      const byTarget = await workspaces.accessById({ droneId: chat.droneId, chatName: chat.chatName });
      const out = new Map<string, { read: boolean; write: boolean; execute: boolean }>();
      for (const [targetId, permissions] of byTarget) {
        const id = workspaceIdOfTarget(targetId);
        if (id) out.set(id, permissions);
      }
      return out;
    },
  };
}

/** Topics on this Hub: the service, its rules in the channel service, and its API. */
export function setUpTopics(input: {
  router: HubRouter;
  channels: ChannelService | null;
  workspaces: Pick<AgentChatWorkspaces, 'reconcileAccess' | 'accessById'>;
  resolveChats: (chatIds: string[]) => Map<string, ChannelChatLocation>;
  changeRequests?: () => TopicChangeRequestRecord[];
  memberBranches?: (chatIds: string[]) => Promise<Array<{ repoRoot: string; branch: string }>>;
  log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
}): TopicService {
  const channels = input.channels ? channelPort(input.channels) : null;
  const access = accessPort(input.workspaces);
  const service = new TopicService({
    topics: canvasTopics(),
    grants: new TopicGrants(),
    channels: () => channels,
    workspaces: workspacePort,
    access,
    resolveChats: input.resolveChats,
    log: input.log,
  });
  input.channels?.setTopicHooks({
    beforeMembersAdded: (channelId, chatIds, actor) => service.beforeChannelMembersAdded(channelId, chatIds, actor),
    leaveBlocker: (channelId, chatId) => service.channelLeaveBlocker(channelId, chatId),
    deleteBlocker: (channelId) => service.channelDeleteBlocker(channelId),
    channelDeleted: (channelId) => service.channelDeleted(channelId),
  });
  setTopicChatCreatedHook((created) => service.chatCreated(created));
  setTopicChatStartedHook(({ topicId, chatId }) => service.addMembers(topicId, [chatId], { owned: true }));
  const views = new TopicViews({
    service,
    channels: () => channels,
    workspaces: workspacePort,
    access,
    resolveChats: input.resolveChats,
    changeRequests: input.changeRequests,
    memberBranches: input.memberBranches,
  });
  registerTopicRoutes(input.router, {
    service,
    views,
    resolveChat: (chatId) => input.resolveChats([chatId]).get(chatId) ?? null,
  });
  return service;
}
