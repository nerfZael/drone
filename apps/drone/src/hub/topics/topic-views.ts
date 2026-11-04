import {
  homeTopicId,
  isFullTopic,
  ownedBy,
  topicMemberChatIds,
  type CanvasTopic,
  type CanvasTopicsState,
} from '@drone/hub-model';
import type { Permissions, TopicAccessLevel } from './topic-grants';
import {
  TopicError,
  workspaceIdOfTarget,
  type TopicAccessPort,
  type TopicChannelPort,
  type TopicChatLocation,
  type TopicService,
  type TopicWorkspaceInfo,
  type TopicWorkspacePort,
} from './topic-service';

export type TopicMemberAccessView = {
  /** What the chat can do there now, from any source. */
  access: Permissions | null;
  /** What this Topic grants, if anything. */
  topicLevel: TopicAccessLevel | null;
  /** The chat has access there apart from this Topic: its own, or from another Topic. */
  otherSource: boolean;
  /** Who last gave it that workspace, when the Hub recorded it ("given by alpha"). */
  grantedBy?: string;
};

export type TopicMemberView = {
  chatId: string;
  droneId: string;
  droneName: string;
  chatName: string;
  /** The chat is gone (deleted, or its drone is). */
  missing: boolean;
  owned: boolean;
  addedBy: string | null;
  /** This Topic is the chat's home Topic. */
  home: boolean;
  /** Its subscription in each of the Topic's channels it is in, by channel id. */
  channels: Record<string, 'none' | 'mentions' | 'all'>;
  /** Its access to each of the Topic's own workspaces, by workspace id. */
  workspaces: Record<string, TopicMemberAccessView>;
};

export type TopicChannelView = { id: string; name: string; default: boolean; memberCount: number };

export type TopicWorkspaceView = TopicWorkspaceInfo & { owned: boolean; default: boolean; browseId: string };

export type TopicDetailView = {
  topic: CanvasTopic;
  full: boolean;
  members: TopicMemberView[];
  channels: TopicChannelView[];
  workspaces: TopicWorkspaceView[];
};

/** A change request as a Topic lists it, and why it is the Topic's. */
export type TopicChangeRequestView = {
  id: string;
  number: number;
  title: string;
  status: string;
  droneId: string | null;
  droneName: string;
  chatId: string | null;
  chatName: string;
  repoRoot: string;
  sourceBranch: string | null;
  destinationBranch: string;
  createdAt: string;
  updatedAt: string;
  via: 'author' | 'branch' | 'added';
};

/** The fields of a stored change request a Topic reads. */
export type TopicChangeRequestRecord = {
  id: string;
  number: number;
  title: string;
  status: string;
  droneId: string | null;
  droneName: string;
  chatId: string | null;
  chatName: string;
  repoRoot: string;
  source: { branch: string } | null;
  destinationBranch: string;
  createdAt: string;
  updatedAt: string;
};

/** A branch a member chat worked in, as the Hub reads it from the chat. */
export type TopicMemberBranch = { repoRoot: string; branch: string; path?: string; chatId?: string; droneId?: string; current?: boolean };

/** A branch as the Topic's Branches tab shows it: repository and name, who worked in it, and its change request. */
export type TopicBranchView = {
  repoRoot: string;
  branch: string;
  /** A worktree of it, to show its changes; the newest a member reported. */
  path: string | null;
  droneId: string | null;
  chats: Array<{ chatId: string; chatName: string; current: boolean }>;
  /** Added to the Topic as a worktree item, not (only) through a member. */
  added: boolean;
  request: { number: number; title: string; status: string; droneId: string | null } | null;
};

export type TopicViewDependencies = {
  /** Every change request as stored, without assessing them; empty where change requests are off. */
  changeRequests?: () => TopicChangeRequestRecord[];
  /** Branches the Topic's member chats have worked in, each with its repository's main checkout. */
  memberBranches?: (chatIds: string[]) => Promise<TopicMemberBranch[]>;
  service: TopicService;
  channels: () => TopicChannelPort | null;
  workspaces: TopicWorkspacePort;
  access: TopicAccessPort;
  resolveChats: (chatIds: string[]) => Map<string, TopicChatLocation>;
};

/** What the Topic page and the agents' tools read about Topics. */
export class TopicViews {
  constructor(private readonly deps: TopicViewDependencies) {}

  async detail(topicId: string): Promise<TopicDetailView> {
    const state = await this.deps.service.state();
    const topic = state.topics.find((item) => item.id === topicId);
    if (!topic) throw new TopicError(404, 'That Topic no longer exists.');
    const channels = this.channelViews(state, topic);
    const workspaces = await this.workspaceViews(state, topic);
    const members = await this.memberViews(state, topic, channels, workspaces);
    return { topic, full: isFullTopic(topic), members, channels, workspaces };
  }

  /**
   * The Topic's change requests: opened by a member chat, from a branch a member worked in (same repository), or
   * added by hand. Newest first.
   */
  async changeRequests(topicId: string): Promise<TopicChangeRequestView[]> {
    const state = await this.deps.service.state();
    const topic = state.topics.find((item) => item.id === topicId);
    if (!topic) throw new TopicError(404, 'That Topic no longer exists.');
    const records = this.deps.changeRequests?.() ?? [];
    const members = new Set(topicMemberChatIds(topic));
    // Added by id, or (from the apps, which know change requests by number) by number.
    const added = new Set(topic.items.flatMap((item) => (item.kind === 'change-request'
      ? [item.requestId, ...(item.number ? [`number:${item.number}`] : [])]
      : [])));
    const branches = new Set((await this.deps.memberBranches?.([...members]) ?? []).map((branch) => `${branch.repoRoot}\u0000${branch.branch}`));
    const out: TopicChangeRequestView[] = [];
    for (const record of records) {
      const via = record.chatId && members.has(record.chatId)
        ? 'author'
        : record.source && branches.has(`${record.repoRoot}\u0000${record.source.branch}`)
          ? 'branch'
          : added.has(record.id) || added.has(`number:${record.number}`)
            ? 'added'
            : null;
      if (!via) continue;
      out.push({
        id: record.id,
        number: record.number,
        title: record.title,
        status: record.status,
        droneId: record.droneId,
        droneName: record.droneName,
        chatId: record.chatId,
        chatName: record.chatName,
        repoRoot: record.repoRoot,
        sourceBranch: record.source?.branch ?? null,
        destinationBranch: record.destinationBranch,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        via,
      });
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** The Topic's branches: those its members worked in, and worktrees added to it. Repository plus name is a branch. */
  async branches(topicId: string): Promise<TopicBranchView[]> {
    const state = await this.deps.service.state();
    const topic = state.topics.find((item) => item.id === topicId);
    if (!topic) throw new TopicError(404, 'That Topic no longer exists.');
    const members = topicMemberChatIds(topic);
    const locations = this.deps.resolveChats(members);
    const byKey = new Map<string, TopicBranchView>();
    const key = (repoRoot: string, branch: string) => `${repoRoot}\u0000${branch}`;
    for (const entry of await this.deps.memberBranches?.(members) ?? []) {
      let view = byKey.get(key(entry.repoRoot, entry.branch));
      if (!view) {
        view = { repoRoot: entry.repoRoot, branch: entry.branch, path: null, droneId: null, chats: [], added: false, request: null };
        byKey.set(key(entry.repoRoot, entry.branch), view);
      }
      if (entry.path && (!view.path || entry.current)) {
        view.path = entry.path;
        view.droneId = entry.droneId ?? null;
      }
      if (entry.chatId && !view.chats.some((chat) => chat.chatId === entry.chatId)) {
        view.chats.push({ chatId: entry.chatId, chatName: locations.get(entry.chatId)?.chatName ?? entry.chatId, current: Boolean(entry.current) });
      }
    }
    // Worktrees added by hand: by their drone's repository when a member drone has it, else by path.
    for (const item of topic.items) {
      if (item.kind !== 'worktree' || !item.branch) continue;
      const known = [...byKey.values()].find((view) => view.branch === item.branch && view.path === item.path);
      if (known) {
        known.added = true;
        continue;
      }
      byKey.set(`worktree\u0000${item.path}`, { repoRoot: '', branch: item.branch, path: item.path, droneId: item.droneId, chats: [], added: true, request: null });
    }
    const requests = this.deps.changeRequests?.() ?? [];
    for (const view of byKey.values()) {
      const matching = requests
        .filter((record) => record.source?.branch === view.branch && (!view.repoRoot || record.repoRoot === view.repoRoot))
        .sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open') || b.createdAt.localeCompare(a.createdAt));
      const request = matching[0];
      if (request) view.request = { number: request.number, title: request.title, status: request.status, droneId: request.droneId };
    }
    return [...byKey.values()].sort((a, b) =>
      Number(b.chats.some((chat) => chat.current)) - Number(a.chats.some((chat) => chat.current)) || a.branch.localeCompare(b.branch));
  }

  /** The Topics a chat is in, as list_my_topics shows them. */
  async mine(chatId: string) {
    const state = await this.deps.service.state();
    const home = homeTopicId(state, chatId);
    return state.topics
      .filter((topic) => !topic.trashedAt && topicMemberChatIds(topic).includes(chatId))
      .map((topic) => ({
        id: topic.id,
        name: topic.name,
        home: topic.id === home,
        owned: state.owners.chats[chatId] === topic.id,
        memberCount: topicMemberChatIds(topic).length,
      }))
      .sort((a, b) => Number(b.home) - Number(a.home) || a.name.localeCompare(b.name));
  }

  /** One Topic as an agent sees it: get_topic. Members only, for full Topics. */
  async forAgent(topicRef: string, chatId: string) {
    const state = await this.deps.service.state();
    const wanted = topicRef.trim().toLowerCase();
    const topic = state.topics.find((item) => item.id === topicRef.trim())
      ?? state.topics.find((item) => item.name.toLowerCase() === wanted && topicMemberChatIds(item).includes(chatId));
    if (!topic || topic.trashedAt) throw new TopicError(404, `No Topic “${topicRef}” among this chat's Topics. See list_my_topics.`);
    if (isFullTopic(topic) && !topicMemberChatIds(topic).includes(chatId)) {
      throw new TopicError(403, `This chat is not a member of “${topic.name}”.`);
    }
    const detail = await this.detail(topic.id);
    const self = detail.members.find((member) => member.chatId === chatId);
    return {
      id: topic.id,
      name: topic.name,
      home: homeTopicId(state, chatId) === topic.id,
      members: detail.members.map((member) => ({
        chatId: member.chatId,
        chat: member.chatName,
        drone: member.droneName,
        owned: member.owned,
        ...(member.chatId === chatId ? { you: true } : {}),
      })),
      channels: detail.channels.map((channel) => ({
        id: channel.id,
        name: channel.name,
        default: channel.default,
        member: Boolean(self && channel.id in self.channels),
      })),
      workspaces: detail.workspaces.map((workspace) => ({
        id: workspace.browseId,
        name: workspace.name,
        owned: workspace.owned,
        default: workspace.default,
        access: self?.workspaces[workspace.id]?.access ?? null,
      })),
      changeRequests: (await this.changeRequests(topic.id)).map((request) => ({
        number: request.number,
        title: request.title,
        status: request.status,
        author: request.chatName,
        branch: request.sourceBranch,
      })),
      // The Topic's page (index.html) and status (status.md) live at this workspace's root.
      pageWorkspaceId: (detail.workspaces.find((workspace) => workspace.default && !workspace.missing)
        ?? detail.workspaces.find((workspace) => workspace.owned && !workspace.missing))?.browseId ?? null,
    };
  }

  private channelViews(state: CanvasTopicsState, topic: CanvasTopic): TopicChannelView[] {
    const channels = this.deps.channels();
    if (!channels) return [];
    return ownedBy(state.owners, 'channels', topic.id)
      .filter((id) => channels.exists(id))
      .map((id) => ({ id, name: channels.name(id) ?? id, default: id === topic.defaultChannelId, memberCount: channels.memberIds(id).length }))
      .sort((a, b) => Number(b.default) - Number(a.default) || a.name.localeCompare(b.name));
  }

  private async workspaceViews(state: CanvasTopicsState, topic: CanvasTopic): Promise<TopicWorkspaceView[]> {
    const all = await this.deps.workspaces.list();
    const owned = new Set(ownedBy(state.owners, 'workspaces', topic.id));
    const linked = topic.items.flatMap((item) => {
      if (item.kind !== 'workspace') return [];
      const id = workspaceIdOfTarget(item.browseId);
      return id && !owned.has(id) ? [id] : [];
    });
    const views: TopicWorkspaceView[] = [];
    for (const id of [...owned, ...linked]) {
      const info = all.find((item) => item.id === id);
      if (!info) continue;
      views.push({ ...info, owned: owned.has(id), default: id === topic.defaultWorkspaceId, browseId: `host:workspace-${id}` });
    }
    // Workspace items that are not user workspaces (a drone's container): shown, never granted.
    return views.sort((a, b) => Number(b.default) - Number(a.default) || Number(b.owned) - Number(a.owned) || a.name.localeCompare(b.name));
  }

  private async memberViews(
    state: CanvasTopicsState,
    topic: CanvasTopic,
    channelViews: TopicChannelView[],
    workspaceViews: TopicWorkspaceView[],
  ): Promise<TopicMemberView[]> {
    const ids = topicMemberChatIds(topic);
    const locations = this.deps.resolveChats(ids);
    const channels = this.deps.channels();
    const memberships = new Map(channelViews.map((channel) => [
      channel.id,
      new Map((channels?.members(channel.id) ?? []).map((member) => [member.chatId, member.subscription])),
    ]));
    const grants = await this.deps.service.grantsByChat();
    const ownedWorkspaces = workspaceViews.filter((workspace) => workspace.owned);
    const home = (chatId: string) => homeTopicId(state, chatId) === topic.id;
    return Promise.all(ids.map(async (chatId) => {
      const item = topic.items.find((entry) => entry.kind === 'chat' && entry.chatId === chatId);
      const location = locations.get(chatId);
      const chatChannels: Record<string, 'none' | 'mentions' | 'all'> = {};
      for (const [channelId, members] of memberships) {
        const subscription = members.get(chatId);
        if (subscription) chatChannels[channelId] = subscription;
      }
      const access = location ? await this.deps.access.accessByWorkspace(location).catch(() => new Map<string, Permissions>()) : new Map<string, Permissions>();
      const grantedBy = location && this.deps.access.grantedByWorkspace
        ? await this.deps.access.grantedByWorkspace(location).catch(() => new Map<string, string>())
        : new Map<string, string>();
      const workspaces: Record<string, TopicMemberAccessView> = {};
      for (const workspace of ownedWorkspaces) {
        const entry = grants.get(chatId)?.get(workspace.id);
        const topicLevel = entry?.byTopic[topic.id] ?? null;
        const others = entry ? Object.keys(entry.byTopic).filter((id) => id !== topic.id).length > 0 : false;
        const current = access.get(workspace.id) ?? null;
        workspaces[workspace.id] = {
          access: current,
          topicLevel,
          otherSource: others || Boolean(entry ? entry.base : current && !topicLevel),
          ...(grantedBy.get(workspace.id) ? { grantedBy: grantedBy.get(workspace.id) } : {}),
        };
      }
      return {
        chatId,
        droneId: location?.droneId ?? (item?.kind === 'chat' ? item.droneId : ''),
        droneName: location?.droneName ?? '',
        chatName: location?.chatName ?? (item?.kind === 'chat' ? item.chatName : chatId),
        missing: !location,
        owned: state.owners.chats[chatId] === topic.id,
        addedBy: item?.addedBy ?? null,
        home: home(chatId),
        channels: chatChannels,
        workspaces,
      };
    }));
  }
}
