import type { HubRouter } from '../hub-router';
import { canvasTopics } from '../canvas-topics';
import type { ChannelService } from '../channels/channel-service';
import type { ChannelChatLocation } from '../channels/channel-model';
import type { AgentChatWorkspaces } from '../assistant/chat-agent-workspaces';
import { userWorkspaces, userWorkspaceTargetId } from '../user-workspaces';
import { TopicGrants } from './topic-grants';
import { droneRootPath } from '../../host/paths';
import { isFullTopic } from '@drone/hub-model';
import { archiveTopic } from './topic-archive';
import { hubChangeEvents } from '../hub-change-events';
import { chatRelated, readCreationLinks, readWorkspaceUsers, thingRelated } from './topic-related';
import {
  TopicService,
  workspaceIdOfTarget,
  type TopicChatPort,
  type TopicAccessPort,
  type TopicChannelPort,
  type TopicWorkspacePort,
} from './topic-service';
import { TopicViews, type TopicChangeRequestRecord, type TopicMemberBranch } from './topic-views';
import { registerTopicRoutes } from './topic-routes';
import { setTopicChatCreatedHook, setTopicChatStartedHook, setTopicDeleteHook, setTopicsEnabledForAgents } from './topic-hooks';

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
      if (chatIds.length) await channels.addMembers(USER, channelId, chatIds.map((chatId) => ({ chatId })), { topicRules: false });
    },
    removeMember: (channelId, chatId) => channels.removeMember(USER, channelId, { chatId }, { topicRules: false }),
    memberIds: (channelId) => channels.listMembers(USER, channelId).map((member) => member.chatId),
    members: (channelId) => channels.listMembers(USER, channelId).map((member) => ({ chatId: member.chatId, subscription: member.subscription })),
    setSubscription: async (channelId, chatId, mode) => {
      await channels.updateMember(USER, channelId, chatId, { subscription: mode });
    },
    postAsChat: async (chat, channelId, text) => {
      await channels.postMessage({ kind: 'chat', chatId: chat.chatId, droneId: chat.droneId, chatName: chat.chatName }, channelId, { text });
    },
    delete: (channelId) => channels.deleteChannel(USER, channelId),
  };
}

/** Every message of a channel, oldest first. */
function allMessages(channels: ChannelService, channelId: string): unknown[] {
  const out: unknown[] = [];
  let afterSeq = 0;
  for (;;) {
    const page = channels.readMessages(USER, channelId, { afterSeq, limit: 200 });
    out.push(...page.messages);
    if (!page.hasMore || page.messages.length === 0) return out;
    afterSeq = page.messages[page.messages.length - 1]!.seq;
  }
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
  trash: async (workspaceId) => {
    await userWorkspaces().trash(workspaceId, droneRootPath('trash', 'topic-workspaces'));
  },
  restore: (workspaceId) => userWorkspaces().restore(workspaceId),
  purge: async (workspaceId) => (await userWorkspaces().purge(workspaceId)).trashedPath,
};

/** A chat's saved Workspaces selection as stored in its chat entry: read without building its catalog. */
type StoredAccessReader = (chat: { droneId: string; chatName: string }) => unknown;

export function accessPort(
  workspaces: Pick<AgentChatWorkspaces, 'reconcileAccess' | 'accessById'> & Partial<Pick<AgentChatWorkspaces, 'grantsFor'>>,
  readStoredAccess?: StoredAccessReader,
): TopicAccessPort {
  return {
    reconcile: async (chat, workspaceId, decide) => {
      await workspaces.reconcileAccess({ droneId: chat.droneId, chatName: chat.chatName }, userWorkspaceTargetId(workspaceId), decide, { kind: 'hub', reason: 'a Topic it is in' });
    },
    accessByWorkspace: async (chat) => {
      // The saved selection is what the chat has: reading it builds no catalog and makes no home or first selection.
      const byTarget = readStoredAccess
        ? storedAccessById(readStoredAccess({ droneId: chat.droneId, chatName: chat.chatName }))
        : await workspaces.accessById({ droneId: chat.droneId, chatName: chat.chatName });
      const out = new Map<string, { read: boolean; write: boolean; execute: boolean }>();
      for (const [targetId, permissions] of byTarget) {
        const id = workspaceIdOfTarget(targetId);
        if (id) out.set(id, permissions);
      }
      return out;
    },
    grantedByWorkspace: async (chat) => {
      const out = new Map<string, string>();
      if (!workspaces.grantsFor) return out;
      const grants = await workspaces.grantsFor({ droneId: chat.droneId, chatName: chat.chatName }).catch(() => ({}));
      for (const [targetId, grant] of Object.entries(grants)) {
        const id = workspaceIdOfTarget(targetId);
        if (!id) continue;
        out.set(id, grant.by.kind === 'chat' ? `given by ${grant.by.label}` : grant.by.kind === 'user' ? 'given by you' : `given for ${grant.by.reason}`);
      }
      return out;
    },
  };
}

function storedAccessById(value: unknown): Map<string, { read: boolean; write: boolean; execute: boolean }> {
  const out = new Map<string, { read: boolean; write: boolean; execute: boolean }>();
  const targets = (value as { targets?: unknown } | null | undefined)?.targets;
  if (!Array.isArray(targets)) return out;
  for (const target of targets) {
    if (!target || typeof target.id !== 'string') continue;
    out.set(target.id, { read: target.read !== false, write: target.write === true, execute: target.execute === true });
  }
  return out;
}

/** Topics on this Hub: the service, its rules in the channel service, and its API. */
export function setUpTopics(input: {
  router: HubRouter;
  channels: ChannelService | null;
  workspaces: Pick<AgentChatWorkspaces, 'reconcileAccess' | 'accessById'> & Partial<Pick<AgentChatWorkspaces, 'grantsFor'>>;
  resolveChats: (chatIds: string[]) => Map<string, ChannelChatLocation>;
  changeRequests?: () => TopicChangeRequestRecord[];
  chats?: TopicChatPort;
  memberBranches?: (chatIds: string[]) => Promise<TopicMemberBranch[]>;
  /** A chat's id by its drone and name, or null while it has none. */
  chatIdOf?: (droneId: string, chatName: string) => string | null;
  /** A chat's saved Workspaces selection, straight from its chat entry. */
  readStoredAccess?: StoredAccessReader;
  log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
}): TopicService {
  const channels = input.channels ? channelPort(input.channels) : null;
  const access = accessPort(input.workspaces, input.readStoredAccess);
  const service = new TopicService({
    topics: canvasTopics(),
    grants: new TopicGrants(),
    channels: () => channels,
    workspaces: workspacePort,
    access,
    resolveChats: input.resolveChats,
    chats: input.chats,
    chatIdOf: input.chatIdOf,
    archive: async ({ topic, record, channelIds, workspaceFolders }) => {
      const channelService = input.channels;
      await archiveTopic({
        topic,
        record,
        channels: channelService
          ? channelIds.filter((id) => channelService.channelName(id) !== null).map((id) => ({
            id,
            name: channelService.channelName(id) ?? id,
            messages: allMessages(channelService, id),
          }))
          : [],
        workspaceFolders,
      });
    },
    log: input.log,
  });
  input.channels?.setTopicHooks({
    beforeMembersAdded: (channelId, chatIds, actor) => service.beforeChannelMembersAdded(channelId, chatIds, actor),
    leaveBlocker: (channelId, chatId) => service.channelLeaveBlocker(channelId, chatId),
    deleteBlocker: (channelId) => service.channelDeleteBlocker(channelId),
    channelDeleted: (channelId) => service.channelDeleted(channelId),
  });
  setTopicChatCreatedHook((created) => service.chatCreated(created));
  // Agents hear about Topics only while they are on; agents connecting after a change see it.
  void service.readSettings().then((settings) => setTopicsEnabledForAgents(settings.enabled)).catch(() => undefined);
  service.onSettingsChange((settings) => setTopicsEnabledForAgents(settings.enabled));
  // Container chats started from a Topic join it once their drone has made them.
  let pendingChats = true;
  hubChangeEvents.onChatWrite(({ droneId, chatName }) => {
    if (!pendingChats || !input.chatIdOf) return;
    void service.hasPendingChats()
      .then(async (any) => {
        pendingChats = any;
        if (any) await service.chatWritten(droneId, chatName, input.chatIdOf!(droneId, chatName));
      })
      .catch(() => undefined);
  });
  service.onPendingChat(() => {
    pendingChats = true;
  });
  setTopicDeleteHook(async (topicId) => {
    const topic = (await service.state()).topics.find((item) => item.id === topicId);
    if (!topic || !isFullTopic(topic) || topic.trashedAt) return false;
    await service.trashTopic(topicId);
    return true;
  });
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
    relatedTo: (kind, id) => thingRelated({
      kind,
      id,
      service,
      channels,
      resolveChats: input.resolveChats,
      changeRequests: input.changeRequests,
      topicChangeRequests: (topicId) => views.changeRequests(topicId),
      workspaceUsers: readWorkspaceUsers,
    }),
    related: (chatId) => chatRelated({
      chatId,
      service,
      channels,
      channelsForChat: input.channels
        ? (id) => input.channels!.channelsForChat(id)
          .filter((entry: any) => entry.kind !== 'direct')
          .map((entry: any) => ({ id: String(entry.id), name: String(entry.name), subscription: String(entry.subscription ?? '') }))
        : undefined,
      workspaces: workspacePort,
      access,
      resolveChats: input.resolveChats,
      changeRequests: input.changeRequests,
      memberBranches: input.memberBranches,
      creationLinks: readCreationLinks,
    }),
  });
  return service;
}
