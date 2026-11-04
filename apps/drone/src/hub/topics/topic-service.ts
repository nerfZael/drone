import crypto from 'node:crypto';
import {
  canvasTopicItemKey,
  cleanCanvasTopicName,
  homeTopicId,
  isFullTopic,
  ownedBy,
  topicMemberChatIds,
  type CanvasTopic,
  type CanvasTopicItem,
  type CanvasTopicsChange,
  type CanvasTopicsState,
  type TopicOwnedKind,
} from '@drone/hub-model';
import type { CanvasTopics, CanvasTopicsActor } from '../canvas-topics';
import { getHubSettingsRepository } from '../../host/hub-settings-repository';
import { hubChangeEvents } from '../hub-change-events';
import {
  grantKey,
  reconcileEntry,
  type Permissions,
  type TopicAccessLevel,
  type TopicGrantEntry,
  type TopicGrants,
} from './topic-grants';

export type TopicSettings = {
  /** The Topics section, Topic page and the rest of the Topics UI are shown. */
  enabled: boolean;
  /** What a chat the Topic owns gets on the Topic's workspaces when it joins. */
  ownedAccess: TopicAccessLevel;
  /** What a linked chat gets on the Topic's workspaces when it joins. */
  linkedAccess: TopicAccessLevel;
};

export const DEFAULT_TOPIC_SETTINGS: TopicSettings = { enabled: false, ownedAccess: 'write', linkedAccess: 'read' };

const SETTINGS_KEY = 'topics.settings';

export type TopicSettingsStore = {
  read(): Promise<TopicSettings>;
  write(value: TopicSettings): Promise<void>;
};

export const topicSettingsStore: TopicSettingsStore = {
  async read() {
    return parseTopicSettings((await getHubSettingsRepository()).get<unknown>(SETTINGS_KEY)?.value);
  },
  async write(value) {
    await (await getHubSettingsRepository()).put(SETTINGS_KEY, value);
  },
};

export function parseTopicSettings(value: unknown): TopicSettings {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const level = (field: unknown, fallback: TopicAccessLevel): TopicAccessLevel =>
    field === 'read' || field === 'write' ? field : fallback;
  return {
    enabled: raw.enabled === true,
    ownedAccess: level(raw.ownedAccess, DEFAULT_TOPIC_SETTINGS.ownedAccess),
    linkedAccess: level(raw.linkedAccess, DEFAULT_TOPIC_SETTINGS.linkedAccess),
  };
}

/** Where a chat is: its drone and current name, by its stable id. */
export type TopicChatLocation = { chatId: string; droneId: string; chatName: string; droneName?: string };

/** The channel operations a Topic uses, all as the user. */
export type TopicChannelPort = {
  create(name: string): Promise<{ id: string; name: string }>;
  exists(channelId: string): boolean;
  name(channelId: string): string | null;
  rename(channelId: string, name: string): Promise<void>;
  /**
   * Adds chats that are not members yet, subscribed to mentions. Like removeMember, it does not go through the Topic
   * rules for channels: the Topic service calls it to apply what those rules decided.
   */
  addMembers(channelId: string, chatIds: string[]): Promise<void>;
  removeMember(channelId: string, chatId: string): Promise<void>;
  memberIds(channelId: string): string[];
  members(channelId: string): Array<{ chatId: string; subscription: 'none' | 'mentions' | 'all' }>;
  setSubscription(channelId: string, chatId: string, mode: 'none' | 'mentions' | 'all'): Promise<void>;
  /** Posts a line as an agent chat that is a member of the channel. */
  postAsChat(chat: TopicChatLocation, channelId: string, text: string): Promise<void>;
  /** Deletes a channel and its messages for good. */
  delete(channelId: string): Promise<void>;
};

/** Chat trash, as deleting a chat in the sidebar uses it. */
export type TopicChatPort = {
  trash(chat: TopicChatLocation): Promise<void>;
  restore(chat: { droneId: string; chatName: string }): Promise<void>;
};

export type TopicWorkspaceInfo = { id: string; name: string; root: string; missing: boolean };

export type TopicWorkspacePort = {
  createIn(name: string, parents: string[]): Promise<TopicWorkspaceInfo>;
  list(): Promise<TopicWorkspaceInfo[]>;
  /** Moves the folder into the Hub's trash; the workspace is offered nowhere until restored. */
  trash?(workspaceId: string): Promise<void>;
  restore?(workspaceId: string): Promise<void>;
  /** Forgets a trashed workspace; answers where its folder is. */
  purge?(workspaceId: string): Promise<string | null>;
};

/** What a Topic going to trash had, so restoring puts it back as it was. */
export type TopicTrashRecord = {
  topicId: string;
  at: string;
  /** Each owned channel's members and their subscriptions. */
  channels: Record<string, Array<{ chatId: string; subscription: 'none' | 'mentions' | 'all' }>>;
  /** What the Topic granted, per member and workspace. */
  grants: Array<{ chatId: string; workspaceId: string; level: TopicAccessLevel }>;
  /** Owned chats sent to chat trash with the Topic. */
  trashedChats: Array<{ chatId: string; droneId: string; chatName: string }>;
  /** Owned workspaces whose folders went to the Hub's trash. */
  trashedWorkspaces: string[];
};

/** A chat a container drone will make once it starts, to join a Topic then (New agent in a container). */
export type TopicPendingChat = { topicId: string; droneId: string; chatName: string; channelId?: string; at: string };

export type TopicPendingStore = {
  read(): Promise<TopicPendingChat[]>;
  write(value: TopicPendingChat[]): Promise<void>;
};

const PENDING_KEY = 'topics.pending-chats';
/** A drone that never makes its chat within a day is not waited for any more. */
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export const topicPendingStore: TopicPendingStore = {
  async read() {
    const value = (await getHubSettingsRepository()).get<unknown>(PENDING_KEY)?.value;
    return Array.isArray(value) ? (value as TopicPendingChat[]).filter((entry) => entry && typeof entry.droneId === 'string') : [];
  },
  async write(value) {
    await (await getHubSettingsRepository()).put(PENDING_KEY, value);
  },
};

export type TopicTrashStore = {
  read(): Promise<Record<string, TopicTrashRecord>>;
  write(value: Record<string, TopicTrashRecord>): Promise<void>;
};

const TRASH_KEY = 'topics.trash';

export const topicTrashStore: TopicTrashStore = {
  async read() {
    const value = (await getHubSettingsRepository()).get<unknown>(TRASH_KEY)?.value;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, TopicTrashRecord>) : {};
  },
  async write(value) {
    await (await getHubSettingsRepository()).put(TRASH_KEY, value);
  },
};

/** A chat's access to user workspaces, through its Workspaces selection. */
export type TopicAccessPort = {
  reconcile(
    chat: TopicChatLocation,
    workspaceId: string,
    decide: (current: Permissions | null) => Permissions | null,
  ): Promise<void>;
  accessByWorkspace(chat: TopicChatLocation): Promise<Map<string, Permissions>>;
};

export type TopicServiceDependencies = {
  topics: CanvasTopics;
  grants: TopicGrants;
  channels: () => TopicChannelPort | null;
  workspaces: TopicWorkspacePort;
  access: TopicAccessPort;
  resolveChats: (chatIds: string[]) => Map<string, TopicChatLocation>;
  settings?: TopicSettingsStore;
  chats?: TopicChatPort;
  trash?: TopicTrashStore;
  pending?: TopicPendingStore;
  /** A chat's id by its drone and name, or null while it has none. */
  chatIdOf?: (droneId: string, chatName: string) => string | null;
  /** Keeps a Topic deleted from trash in the archive: its record, channel messages and workspace files. */
  archive?: (input: { topic: CanvasTopic; record: TopicTrashRecord | null; channelIds: string[]; workspaceFolders: Array<{ id: string; name: string; path: string }> }) => Promise<void>;
  log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
};

export class TopicError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

/** The id pickers and grants use for a user workspace, and the browse id its explorer root and canvas card use. */
export function workspaceTargetId(workspaceId: string): string {
  return `host:workspace-${workspaceId}`;
}

export function workspaceIdOfTarget(targetId: string): string | null {
  return targetId.startsWith('host:workspace-') ? targetId.slice('host:workspace-'.length) || null : null;
}

/** A channel name for a Topic: lower case, words joined by dashes. */
export function topicChannelName(name: string): string {
  return name.normalize('NFKC').toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'topic';
}

const memberSet = (topic: CanvasTopic | undefined, active: boolean) =>
  new Set(topic && active ? topicMemberChatIds(topic) : []);

function activeFull(topic: CanvasTopic | undefined): topic is CanvasTopic {
  return Boolean(topic && isFullTopic(topic) && !topic.trashedAt);
}

/**
 * Topics: pieces of work grouping agent chats with channels and workspaces. A Topic is a canvas topic (one Hub record),
 * so every change, from any app, the canvas, or an agent, goes through the canvas topics store; this service checks
 * each one and then makes what follows from it happen: chats that joined a full Topic get its default channel and its
 * workspaces, chats that left lose them, and workspaces the Topic gains or loses are granted or taken back.
 */
export class TopicService {
  private effects: Promise<unknown> = Promise.resolve();
  private readonly settingsStore: TopicSettingsStore;
  private readonly trashStore: TopicTrashStore;
  private readonly pendingStore: TopicPendingStore;

  constructor(private readonly deps: TopicServiceDependencies) {
    this.settingsStore = deps.settings ?? topicSettingsStore;
    this.trashStore = deps.trash ?? topicTrashStore;
    this.pendingStore = deps.pending ?? topicPendingStore;
    deps.topics.setHooks({
      validate: (input) => this.validate(input),
      afterCommit: (input) => {
        this.queue('topic change', () => this.applyEffects(input.before, input.after, input.actor));
      },
    });
  }

  // ---------------------------------------------------------------------------------------------------- settings

  readSettings(): Promise<TopicSettings> {
    return this.settingsStore.read();
  }

  private settingsListener: ((settings: TopicSettings) => void) | null = null;

  onSettingsChange(listener: (settings: TopicSettings) => void): void {
    this.settingsListener = listener;
  }

  async updateSettings(input: Partial<Record<keyof TopicSettings, unknown>>): Promise<TopicSettings> {
    const current = await this.settingsStore.read();
    const next = parseTopicSettings({ ...current, ...input });
    await this.settingsStore.write(next);
    this.settingsListener?.(next);
    hubChangeEvents.emitCanvasTopicsChange();
    return next;
  }

  // ---------------------------------------------------------------------------------------------------- reading

  state(): Promise<CanvasTopicsState> {
    return this.deps.topics.state();
  }

  async requireTopic(topicId: string): Promise<{ state: CanvasTopicsState; topic: CanvasTopic }> {
    const state = await this.deps.topics.state();
    const topic = state.topics.find((item) => item.id === topicId);
    if (!topic) throw new TopicError(404, 'That Topic no longer exists.');
    return { state, topic };
  }

  /** Waits for the effects of changes made so far (channel membership, access): for tests and callers that read them. */
  settled(): Promise<void> {
    return this.effects.then(() => undefined, () => undefined);
  }

  // ---------------------------------------------------------------------------------------------------- creating

  /**
   * Makes a Topic. A full one gets a default channel (or `fromChannelId`, whose members join) and a default workspace;
   * `chatIds` join as linked members.
   */
  async createTopic(input: { name: unknown; full: boolean; chatIds?: string[]; fromChannelId?: string; repoPath?: string }): Promise<CanvasTopic> {
    const name = cleanCanvasTopicName(input.name);
    if (!name) throw new TopicError(400, 'Give the Topic a name.');
    const id = crypto.randomUUID();
    const channelIds = input.fromChannelId ? [input.fromChannelId] : [];
    const state = await this.deps.topics.state();
    if (input.fromChannelId) {
      const channels = this.requireChannels();
      if (!channels.exists(input.fromChannelId)) throw new TopicError(404, 'That channel no longer exists.');
      const owner = state.owners.channels[input.fromChannelId];
      if (owner) throw new TopicError(409, `That channel is already in the Topic “${state.topics.find((topic) => topic.id === owner)?.name ?? owner}”.`);
    }
    const memberIds = new Set(input.chatIds ?? []);
    if (input.fromChannelId) for (const chatId of this.liveChats(this.requireChannels().memberIds(input.fromChannelId))) memberIds.add(chatId);
    const items = this.chatItems([...memberIds], 'user');
    const changes: CanvasTopicsChange[] = [
      { type: 'create', id, name, repoPath: input.repoPath ?? '', items, createdAt: new Date().toISOString() },
    ];
    if (input.full) changes.push(...(await this.fullTopicChanges(id, name, channelIds[0] ?? null)));
    const next = await this.deps.topics.applyInternal(changes);
    return next.topics.find((topic) => topic.id === id)!;
  }

  /** Gives a plain Topic (a canvas topic from before) its default channel and workspace; its chats become members. */
  async setUp(topicId: string): Promise<CanvasTopic> {
    const { topic } = await this.requireTopic(topicId);
    if (isFullTopic(topic)) return topic;
    const next = await this.deps.topics.applyInternal(await this.fullTopicChanges(topic.id, topic.name, null));
    return next.topics.find((item) => item.id === topicId)!;
  }

  private async fullTopicChanges(topicId: string, name: string, channelId: string | null): Promise<CanvasTopicsChange[]> {
    const channels = this.requireChannels();
    const channel = channelId ? { id: channelId } : await channels.create(topicChannelName(name));
    const workspace = await this.deps.workspaces.createIn(name, ['topics', name]).catch(async (error: any) => {
      // A folder of that name already: take the next free one.
      if (error?.status !== 409) throw error;
      return await this.deps.workspaces.createIn(`${name} ${new Date().toISOString().slice(0, 10)}`, ['topics', name]);
    });
    return [
      { type: 'set-owner', kind: 'channels', id: channel.id, topicId },
      { type: 'set-owner', kind: 'workspaces', id: workspace.id, topicId },
      { type: 'add-items', container: { topicId }, items: [{ kind: 'workspace', browseId: workspaceTargetId(workspace.id), name: workspace.name, addedBy: 'user' }] },
      { type: 'set-defaults', topicId, defaultChannelId: channel.id, defaultWorkspaceId: workspace.id },
    ];
  }

  // ---------------------------------------------------------------------------------------------------- members

  /** Chats join: as owned members (the user only) or linked ones. */
  async addMembers(topicId: string, chatIds: string[], options: { owned?: boolean }, actor: CanvasTopicsActor = { kind: 'user' }): Promise<CanvasTopic> {
    const { state, topic } = await this.requireTopic(topicId);
    if (actor.kind === 'chat' && options.owned) throw new TopicError(403, 'Only the user can make a chat belong to a Topic.');
    const ids = [...new Set(chatIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
    if (ids.length === 0) throw new TopicError(400, 'Choose at least one chat.');
    const by = actor.kind === 'chat' ? actor.chatId : 'user';
    const changes: CanvasTopicsChange[] = [{ type: 'add-items', container: { topicId: topic.id }, items: this.chatItems(ids, by) }];
    if (options.owned) {
      for (const chatId of ids) {
        if (state.owners.chats[chatId] !== topic.id) changes.push({ type: 'set-owner', kind: 'chats', id: chatId, topicId: topic.id });
      }
    }
    const next = await this.deps.topics.applyInternal(changes, actor);
    return next.topics.find((item) => item.id === topicId)!;
  }

  /** A linked member leaves. An owned member can only be moved to another Topic or deleted. */
  async removeMember(topicId: string, chatId: string, actor: CanvasTopicsActor = { kind: 'user' }): Promise<void> {
    const { state, topic } = await this.requireTopic(topicId);
    const item = topic.items.find((entry) => entry.kind === 'chat' && entry.chatId === chatId);
    if (!item) throw new TopicError(404, 'That chat is not in this Topic.');
    if (state.owners.chats[chatId] === topic.id) {
      throw new TopicError(409, 'That chat belongs to this Topic: move it to another Topic, or delete the chat.');
    }
    await this.deps.topics.applyInternal(
      [{ type: 'remove-items', container: { topicId: topic.id }, keys: [canvasTopicItemKey(item)] }],
      actor,
    );
  }

  /** Makes a chat, channel or workspace belong to a Topic; the Topic owning it before keeps a chat or workspace as linked. */
  async moveToTopic(kind: TopicOwnedKind, id: string, topicId: string): Promise<void> {
    const { state, topic } = await this.requireTopic(topicId);
    const previous = state.owners[kind][id] ?? null;
    if (previous === topic.id) return;
    const previousTopic = previous ? state.topics.find((item) => item.id === previous) : undefined;
    if (previousTopic && (previousTopic.defaultChannelId === id || previousTopic.defaultWorkspaceId === id)) {
      throw new TopicError(409, `That is the default ${kind === 'channels' ? 'channel' : 'workspace'} of “${previousTopic.name}”; it stays there.`);
    }
    const changes: CanvasTopicsChange[] = [{ type: 'set-owner', kind, id, topicId: topic.id }];
    if (kind === 'chats') {
      changes.unshift({ type: 'add-items', container: { topicId: topic.id }, items: this.chatItems([id], 'user') });
    } else if (kind === 'workspaces') {
      const workspace = (await this.deps.workspaces.list()).find((item) => item.id === id);
      if (!workspace) throw new TopicError(404, 'That workspace no longer exists.');
      changes.unshift({ type: 'add-items', container: { topicId: topic.id }, items: [{ kind: 'workspace', browseId: workspaceTargetId(id), name: workspace.name, addedBy: 'user' }] });
    } else {
      const channels = this.requireChannels();
      if (!channels.exists(id)) throw new TopicError(404, 'That channel no longer exists.');
      // A channel moving in brings its members.
      const memberIds = this.liveChats(channels.memberIds(id));
      if (memberIds.length) changes.unshift({ type: 'add-items', container: { topicId: topic.id }, items: this.chatItems(memberIds, 'user') });
    }
    await this.deps.topics.applyInternal(changes);
  }

  /** A linked chat's home Topic (an owned chat's home is its owner). */
  async setHome(chatId: string, topicId: string | null): Promise<void> {
    const state = await this.deps.topics.state();
    if (state.owners.chats[chatId] && state.owners.chats[chatId] !== topicId) {
      throw new TopicError(409, 'That chat belongs to a Topic, which is its home.');
    }
    if (topicId) {
      const topic = state.topics.find((item) => item.id === topicId);
      if (!topic) throw new TopicError(404, 'That Topic no longer exists.');
      if (!topicMemberChatIds(topic).includes(chatId)) throw new TopicError(400, 'That chat is not in this Topic.');
    }
    await this.deps.topics.applyInternal([{ type: 'set-home', chatId, topicId: state.owners.chats[chatId] ? null : topicId }]);
  }

  /**
   * A chat was made by another (`via: 'created'`, by the creator) or cloned from one (`via: 'cloned'`, from the source):
   * it joins that chat's home Topic, as a chat the Topic owns.
   */
  async chatCreated(input: { fromChatId: string; chatId: string; via: 'created' | 'cloned' }): Promise<string | null> {
    const state = await this.deps.topics.state();
    const topicId = homeTopicId(state, input.fromChatId);
    const topic = topicId ? state.topics.find((item) => item.id === topicId) : undefined;
    if (!activeFull(topic)) return null;
    if (state.owners.chats[input.chatId]) return null;
    const by = input.via === 'created' ? input.fromChatId : 'user';
    await this.deps.topics.applyInternal([
      { type: 'add-items', container: { topicId: topic.id }, items: this.chatItems([input.chatId], by) },
      { type: 'set-owner', kind: 'chats', id: input.chatId, topicId: topic.id },
    ]);
    return topic.id;
  }

  /** A container drone will make this chat once it starts: it joins the Topic, owned, when it does. */
  async addPendingChat(topicId: string, input: { droneId: string; chatName: string; channelId?: string }): Promise<void> {
    await this.requireTopic(topicId);
    await this.changePending((pending) => {
      const now = Date.now();
      const kept = pending.filter((entry) => now - Date.parse(entry.at) < PENDING_TTL_MS);
      kept.push({ topicId, droneId: input.droneId, chatName: input.chatName, ...(input.channelId ? { channelId: input.channelId } : {}), at: new Date(now).toISOString() });
      return { next: kept, result: undefined };
    });
    this.pendingListener?.();
    // The drone may have made it already.
    await this.chatWritten(input.droneId, input.chatName, this.deps.chatIdOf?.(input.droneId, input.chatName) ?? null);
  }

  private pendingListener: (() => void) | null = null;
  private pendingWrites: Promise<unknown> = Promise.resolve();

  /** Reads and writes the waiting list one change at a time, so a new entry and a join never overwrite each other. */
  private changePending<T>(change: (pending: TopicPendingChat[]) => { next: TopicPendingChat[] | null; result: T }): Promise<T> {
    const run = this.pendingWrites.catch(() => {}).then(async () => {
      const { next, result } = change(await this.pendingStore.read());
      if (next) await this.pendingStore.write(next);
      return result;
    });
    this.pendingWrites = run;
    return run;
  }

  /** Told when a chat starts being waited for. */
  onPendingChat(listener: () => void): void {
    this.pendingListener = listener;
  }

  /** A chat was written: if a Topic waits for it, it joins now. `chatId` is its id, or null while it has none. */
  async chatWritten(droneId: string, chatName: string, chatId: string | null): Promise<void> {
    if (!chatId) return;
    // Taken off the list before joining, so a second write of the same chat finds nothing to do.
    const matching = await this.changePending((pending) => {
      const found = pending.filter((entry) => entry.droneId === droneId && entry.chatName === chatName);
      return { next: found.length ? pending.filter((entry) => !found.includes(entry)) : null, result: found };
    });
    if (matching.length === 0) return;
    for (const entry of matching) {
      try {
        await this.addMembers(entry.topicId, [chatId], { owned: true });
        if (entry.channelId) {
          await this.settled();
          await this.deps.channels()?.addMembers(entry.channelId, [chatId]);
        }
      } catch (error: any) {
        this.deps.log?.('warn', 'a new container chat could not join its Topic', { topicId: entry.topicId, droneId, error: String(error?.message ?? error) });
      }
    }
  }

  /** Whether any chat is waited for, so chat writes are cheap to ignore. */
  async hasPendingChats(): Promise<boolean> {
    return (await this.pendingStore.read()).length > 0;
  }

  // ---------------------------------------------------------------------------------------------------- channels

  /** A channel of the Topic's, with members picked from it (others join the Topic as linked members). */
  async createChannel(topicId: string, nameRaw: unknown, chatIds: string[] = []): Promise<{ id: string; name: string }> {
    const { topic } = await this.requireTopic(topicId);
    if (!isFullTopic(topic)) throw new TopicError(409, 'Set up the Topic’s channel and workspace first.');
    const name = String(nameRaw ?? '').trim();
    if (!name) throw new TopicError(400, 'Give the channel a name.');
    const channels = this.requireChannels();
    const channel = await channels.create(name);
    const outside = chatIds.filter((chatId) => !topicMemberChatIds(topic).includes(chatId));
    const changes: CanvasTopicsChange[] = [{ type: 'set-owner', kind: 'channels', id: channel.id, topicId: topic.id }];
    if (outside.length) changes.push({ type: 'add-items', container: { topicId: topic.id }, items: this.chatItems(outside, 'user') });
    await this.deps.topics.applyInternal(changes);
    if (chatIds.length) {
      await this.settled();
      await channels.addMembers(channel.id, chatIds);
    }
    return channel;
  }

  // ---------------------------------------------------------------------------------------------------- workspaces

  /** A workspace of the Topic's: every member gets it. */
  async createWorkspace(topicId: string, nameRaw: unknown): Promise<TopicWorkspaceInfo> {
    const { topic } = await this.requireTopic(topicId);
    if (!isFullTopic(topic)) throw new TopicError(409, 'Set up the Topic’s channel and workspace first.');
    const name = String(nameRaw ?? '').trim();
    if (!name) throw new TopicError(400, 'Give the workspace a name.');
    const workspace = await this.deps.workspaces.createIn(name, ['topics', topic.name]);
    await this.deps.topics.applyInternal([
      { type: 'add-items', container: { topicId: topic.id }, items: [{ kind: 'workspace', browseId: workspaceTargetId(workspace.id), name: workspace.name, addedBy: 'user' }] },
      { type: 'set-owner', kind: 'workspaces', id: workspace.id, topicId: topic.id },
    ]);
    return workspace;
  }

  /** Links an existing workspace: shown on the Topic page; nobody is given access. */
  async linkWorkspace(topicId: string, workspaceId: string, actor: CanvasTopicsActor = { kind: 'user' }): Promise<void> {
    const { topic } = await this.requireTopic(topicId);
    const workspace = (await this.deps.workspaces.list()).find((item) => item.id === workspaceId);
    if (!workspace) throw new TopicError(404, 'That workspace no longer exists.');
    await this.deps.topics.applyInternal(
      [{ type: 'add-items', container: { topicId: topic.id }, items: [{ kind: 'workspace', browseId: workspaceTargetId(workspace.id), name: workspace.name, addedBy: actor.kind === 'chat' ? actor.chatId : 'user' }] }],
      actor,
    );
  }

  async unlinkWorkspace(topicId: string, workspaceId: string): Promise<void> {
    const { state, topic } = await this.requireTopic(topicId);
    if (state.owners.workspaces[workspaceId] === topic.id) {
      throw new TopicError(409, 'That workspace belongs to this Topic; it goes to trash with it.');
    }
    await this.deps.topics.applyInternal([
      { type: 'remove-items', container: { topicId: topic.id }, keys: [`workspace\u0000${workspaceTargetId(workspaceId)}`] },
    ]);
  }

  /**
   * What the Topic grants one member on one of its workspaces (null: nothing). The member's own access there, from
   * its Workspaces picker, stays as it is.
   */
  async setMemberAccess(topicId: string, chatId: string, workspaceId: string, level: TopicAccessLevel | null): Promise<void> {
    const { state, topic } = await this.requireTopic(topicId);
    if (!activeFull(topic)) throw new TopicError(409, 'This Topic gives no access.');
    if (!topicMemberChatIds(topic).includes(chatId)) throw new TopicError(404, 'That chat is not in this Topic.');
    if (state.owners.workspaces[workspaceId] !== topic.id) throw new TopicError(400, 'Topics give access to their own workspaces only.');
    await this.run('member access', async () => {
      await this.changeGrants([{ chatId, workspaceId, topicId: topic.id, level }]);
    });
  }

  async setStatusDocument(topicId: string, link: string): Promise<void> {
    await this.requireTopic(topicId);
    await this.deps.topics.applyInternal([{ type: 'set-status-doc', topicId, link }]);
  }

  // ---------------------------------------------------------------------------------------------------- trash

  /**
   * Sends a full Topic to trash: its owned channels lose their members (kept for restoring), its owned workspaces'
   * folders move to the Hub's trash, and its owned chats go to chat trash, unless `keepChats`, which leaves them as
   * chats in no Topic. Linked members just leave. A plain Topic is deleted, as canvas topics always were.
   */
  async trashTopic(topicId: string, options: { keepChats?: boolean } = {}): Promise<{ trashed: boolean }> {
    const { state, topic } = await this.requireTopic(topicId);
    if (topic.trashedAt) return { trashed: true };
    if (!isFullTopic(topic)) {
      await this.deps.topics.applyInternal([{ type: 'delete', topicId }]);
      return { trashed: false };
    }
    await this.settled();
    const channels = this.deps.channels();
    const ownedChannels = ownedBy(state.owners, 'channels', topicId).filter((id) => channels?.exists(id));
    const ownedWorkspaces = ownedBy(state.owners, 'workspaces', topicId);
    const ownedChats = ownedBy(state.owners, 'chats', topicId);
    const grants = [];
    for (const entry of await this.deps.grants.read()) {
      const level = entry.byTopic[topicId];
      if (level) grants.push({ chatId: entry.chatId, workspaceId: entry.workspaceId, level });
    }
    const locations = this.deps.resolveChats(ownedChats);
    const record: TopicTrashRecord = {
      topicId,
      at: new Date().toISOString(),
      channels: Object.fromEntries(ownedChannels.map((id) => [id, channels!.members(id)])),
      grants,
      trashedChats: options.keepChats
        ? []
        : ownedChats.flatMap((chatId) => {
          const location = locations.get(chatId);
          return location ? [{ chatId, droneId: location.droneId, chatName: location.chatName }] : [];
        }),
      trashedWorkspaces: [],
    };
    const changes: CanvasTopicsChange[] = [];
    if (options.keepChats && ownedChats.length) {
      // Kept chats leave: they are in no Topic now, unless linked to others.
      for (const chatId of ownedChats) changes.push({ type: 'set-owner', kind: 'chats', id: chatId, topicId: null });
      const keys = topic.items.flatMap((item) => (item.kind === 'chat' && item.chatId && ownedChats.includes(item.chatId) ? [canvasTopicItemKey(item)] : []));
      changes.push({ type: 'remove-items', container: { topicId }, keys });
    }
    changes.push({ type: 'trash', topicId, at: record.at });
    const records = await this.trashStore.read();
    await this.trashStore.write({ ...records, [topicId]: record });
    await this.deps.topics.applyInternal(changes);
    await this.settled();
    for (const workspaceId of ownedWorkspaces) {
      try {
        await this.deps.workspaces.trash?.(workspaceId);
        record.trashedWorkspaces.push(workspaceId);
      } catch (error: any) {
        this.deps.log?.('warn', 'a Topic workspace could not go to trash', { topicId, workspaceId, error: String(error?.message ?? error) });
      }
    }
    for (const chat of record.trashedChats) {
      await this.deps.chats?.trash(chat).catch((error: any) =>
        this.deps.log?.('warn', 'a Topic chat could not go to trash', { topicId, chatId: chat.chatId, error: String(error?.message ?? error) }));
    }
    await this.trashStore.write({ ...(await this.trashStore.read()), [topicId]: record });
    return { trashed: true };
  }

  /** Brings a Topic back from trash with its chats, workspaces, channel members and access as they were. */
  async restoreTopic(topicId: string): Promise<void> {
    const { topic } = await this.requireTopic(topicId);
    if (!topic.trashedAt) return;
    const record = (await this.trashStore.read())[topicId] ?? null;
    for (const workspaceId of record?.trashedWorkspaces ?? []) {
      await this.deps.workspaces.restore?.(workspaceId).catch((error: any) =>
        this.deps.log?.('warn', 'a Topic workspace could not come back from trash', { topicId, workspaceId, error: String(error?.message ?? error) }));
    }
    for (const chat of record?.trashedChats ?? []) {
      await this.deps.chats?.restore(chat).catch((error: any) =>
        this.deps.log?.('warn', 'a Topic chat could not come back from trash', { topicId, chatId: chat.chatId, error: String(error?.message ?? error) }));
    }
    // Members join again with the defaults; then their channels, subscriptions and access are put back as they were.
    await this.deps.topics.applyInternal([{ type: 'restore', topicId }]);
    await this.settled();
    if (record) {
      const channels = this.deps.channels();
      const { state } = await this.requireTopic(topicId);
      const members = new Set(topicMemberChatIds(state.topics.find((item) => item.id === topicId)!));
      for (const [channelId, saved] of Object.entries(record.channels)) {
        if (!channels?.exists(channelId)) continue;
        const present = new Set(channels.memberIds(channelId));
        const missing = saved.filter((member) => members.has(member.chatId) && !present.has(member.chatId)).map((member) => member.chatId);
        if (missing.length) await channels.addMembers(channelId, missing).catch(() => undefined);
        for (const member of saved) {
          if (!members.has(member.chatId) || member.subscription === 'mentions') continue;
          await channels.setSubscription(channelId, member.chatId, member.subscription).catch(() => undefined);
        }
      }
      const grants = record.grants.filter((grant) => members.has(grant.chatId));
      if (grants.length) await this.run('restore access', () => this.changeGrants(grants.map((grant) => ({ ...grant, topicId }))));
      const records = await this.trashStore.read();
      delete records[topicId];
      await this.trashStore.write(records);
    }
  }

  /** Deletes a trashed Topic for good: into the archive, with its channels and workspaces. */
  async deleteForever(topicId: string): Promise<void> {
    const { state, topic } = await this.requireTopic(topicId);
    if (!topic.trashedAt) throw new TopicError(409, 'Send the topic to trash first.');
    const record = (await this.trashStore.read())[topicId] ?? null;
    const channelIds = ownedBy(state.owners, 'channels', topicId);
    const workspaceIds = ownedBy(state.owners, 'workspaces', topicId);
    const all = await this.deps.workspaces.list().catch(() => []);
    const workspaceFolders: Array<{ id: string; name: string; path: string }> = [];
    for (const workspaceId of workspaceIds) {
      const trashedPath = await this.deps.workspaces.purge?.(workspaceId).catch(() => null);
      const item = topic.items.find((entry) => entry.kind === 'workspace' && entry.browseId === workspaceTargetId(workspaceId));
      const name = (item?.kind === 'workspace' ? item.name : undefined)
        ?? all.find((item) => item.id === workspaceId)?.name
        ?? workspaceId;
      if (trashedPath) workspaceFolders.push({ id: workspaceId, name: String(name), path: trashedPath });
    }
    await this.deps.archive?.({ topic, record, channelIds, workspaceFolders }).catch((error: any) =>
      this.deps.log?.('warn', 'a deleted Topic could not be archived', { topicId, error: String(error?.message ?? error) }));
    await this.deps.topics.applyInternal([{ type: 'delete', topicId }]);
    const channels = this.deps.channels();
    for (const channelId of channelIds) {
      if (channels?.exists(channelId)) await channels.delete(channelId).catch(() => undefined);
    }
    const records = await this.trashStore.read();
    delete records[topicId];
    await this.trashStore.write(records);
  }

  // ---------------------------------------------------------------------------------------------------- checks

  private validate(input: { before: CanvasTopicsState; after: CanvasTopicsState; changes: readonly CanvasTopicsChange[]; actor: CanvasTopicsActor }) {
    const { before, after, actor } = input;
    // A chat a Topic owns stays one of its members until it is deleted or moved: a change may not take it off.
    for (const [chatId, topicId] of Object.entries(after.owners.chats)) {
      const was = before.topics.find((item) => item.id === topicId);
      const now = after.topics.find((item) => item.id === topicId);
      if (was && now && topicMemberChatIds(was).includes(chatId) && !topicMemberChatIds(now).includes(chatId)) {
        throw new TopicError(409, `That chat belongs to “${now.name}”: move it to another Topic, or delete the chat.`);
      }
    }
    if (actor.kind !== 'chat') return;
    for (const change of input.changes) {
      const topicId = change.type === 'add-items' || change.type === 'remove-items'
        ? ('topicId' in change.container ? change.container.topicId : null)
        : 'topicId' in change ? (change.topicId as string | null) : null;
      if (change.type === 'create') continue;
      if (change.type !== 'add-items' && change.type !== 'remove-items') {
        if (change.type === 'set-owner' || change.type === 'set-home') throw new TopicError(403, 'Only the user can change what a Topic owns.');
        throw new TopicError(403, 'Agents can add to Topics, and remove what they added, but not change them otherwise.');
      }
      if (!topicId) continue;
      const topic = before.topics.find((item) => item.id === topicId);
      if (!topic || !isFullTopic(topic)) continue;
      // Full Topics: members only, and only what they added themselves comes off.
      if (!topicMemberChatIds(topic).includes(actor.chatId)) {
        throw new TopicError(403, `Only members of “${topic.name}” can add to it.`);
      }
      if (change.type === 'remove-items') {
        for (const key of change.keys) {
          const item = topic.items.find((entry) => canvasTopicItemKey(entry) === key);
          if (item && item.addedBy !== actor.chatId) throw new TopicError(403, 'A chat can only take off what it added itself.');
        }
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------- effects

  private queue(label: string, work: () => Promise<void>): void {
    this.effects = this.effects.catch(() => {}).then(work).catch((error) => {
      this.deps.log?.('warn', `Topic ${label} did not finish`, { error: error instanceof Error ? error.message : String(error) });
    });
  }

  /** Runs after the queued effects, so its reads see them; its own errors reach the caller. */
  private run<T>(label: string, work: () => Promise<T>): Promise<T> {
    const result = this.effects.catch(() => {}).then(work);
    this.effects = result.catch((error) => {
      this.deps.log?.('warn', `Topic ${label} did not finish`, { error: error instanceof Error ? error.message : String(error) });
    });
    return result;
  }

  private async applyEffects(before: CanvasTopicsState, after: CanvasTopicsState, actor: CanvasTopicsActor): Promise<void> {
    const settings = await this.settingsStore.read();
    const channels = this.deps.channels();
    const grantChanges: Array<{ chatId: string; workspaceId: string; topicId: string; level: TopicAccessLevel | null }> = [];
    const released: string[] = [];
    const announcements: Array<{ topic: CanvasTopic; chatIds: string[] }> = [];
    let touchedAny = false;
    const ids = new Set([...before.topics, ...after.topics].map((topic) => topic.id));
    for (const topicId of ids) {
      const was = before.topics.find((topic) => topic.id === topicId);
      const now = after.topics.find((topic) => topic.id === topicId);
      const wasActive = activeFull(was);
      const nowActive = activeFull(now);
      if (!wasActive && !nowActive) continue;
      // Deleted outright: what it owned stays as plain channels and workspaces, and its members keep their access.
      if (!now) {
        released.push(topicId);
        continue;
      }
      const beforeMembers = memberSet(was, wasActive);
      const afterMembers = memberSet(now, nowActive);
      const beforeWorkspaces = new Set(wasActive ? ownedBy(before.owners, 'workspaces', topicId) : []);
      const afterWorkspaces = new Set(nowActive ? ownedBy(after.owners, 'workspaces', topicId) : []);
      const beforeChannels = wasActive ? ownedBy(before.owners, 'channels', topicId) : [];
      const levelFor = (chatId: string): TopicAccessLevel =>
        after.owners.chats[chatId] === topicId ? settings.ownedAccess : settings.linkedAccess;

      const joined = [...afterMembers].filter((chatId) => !beforeMembers.has(chatId));
      const left = [...beforeMembers].filter((chatId) => !afterMembers.has(chatId));
      const stayed = [...afterMembers].filter((chatId) => beforeMembers.has(chatId));
      if (joined.length || left.length || wasActive !== nowActive) touchedAny = true;

      if (joined.length && now.defaultChannelId && channels?.exists(now.defaultChannelId)) {
        await channels.addMembers(now.defaultChannelId, joined).catch((error) =>
          this.deps.log?.('warn', 'Topic members could not join its channel', { topicId, error: String(error?.message ?? error) }));
      }
      for (const chatId of joined) {
        for (const workspaceId of afterWorkspaces) grantChanges.push({ chatId, workspaceId, topicId, level: levelFor(chatId) });
      }
      for (const chatId of stayed) {
        // A member that now belongs to the Topic (or no longer does) gets that kind's access on all its workspaces.
        const ownershipChanged = (before.owners.chats[chatId] === topicId) !== (after.owners.chats[chatId] === topicId);
        for (const workspaceId of afterWorkspaces) {
          if (!beforeWorkspaces.has(workspaceId) || ownershipChanged) grantChanges.push({ chatId, workspaceId, topicId, level: levelFor(chatId) });
        }
        for (const workspaceId of beforeWorkspaces) {
          if (!afterWorkspaces.has(workspaceId)) grantChanges.push({ chatId, workspaceId, topicId, level: null });
        }
      }
      for (const chatId of left) {
        for (const channelId of beforeChannels) {
          if (!channels?.exists(channelId)) continue;
          if (!channels.memberIds(channelId).includes(chatId)) continue;
          await channels.removeMember(channelId, chatId).catch((error) =>
            this.deps.log?.('warn', 'A chat leaving a Topic could not leave its channel', { topicId, channelId, error: String(error?.message ?? error) }));
        }
        for (const workspaceId of beforeWorkspaces) grantChanges.push({ chatId, workspaceId, topicId, level: null });
      }
      if (actor.kind === 'chat' && joined.length && nowActive) {
        const added = joined.filter((chatId) => now.items.some((item) => item.kind === 'chat' && item.chatId === chatId && item.addedBy === actor.chatId));
        if (added.length) announcements.push({ topic: now, chatIds: added });
      }
    }
    if (grantChanges.length) await this.changeGrants(grantChanges);
    for (const topicId of released) await this.releaseGrants(topicId);
    for (const { topic, chatIds } of announcements) await this.announceAdded(topic, chatIds, actor);
    // Open Topic pages read members' channels and access again, now that they are applied.
    if (touchedAny || grantChanges.length || released.length) hubChangeEvents.emitCanvasTopicsChange();
  }

  /** "Timeline Agent added Researcher": a line in the default channel, so the user sees what an agent did. */
  private async announceAdded(topic: CanvasTopic, chatIds: string[], actor: CanvasTopicsActor): Promise<void> {
    const channels = this.deps.channels();
    if (actor.kind !== 'chat' || !channels || !topic.defaultChannelId || !channels.exists(topic.defaultChannelId)) return;
    if (!channels.memberIds(topic.defaultChannelId).includes(actor.chatId)) return;
    const locations = this.deps.resolveChats(chatIds);
    const names = chatIds.map((chatId) => locations.get(chatId)?.chatName ?? chatId).join(', ');
    const author = this.deps.resolveChats([actor.chatId]).get(actor.chatId) ?? actor;
    await channels.postAsChat(author, topic.defaultChannelId, `I added ${names} to the Topic ${topic.name}.`).catch((error) =>
      this.deps.log?.('warn', 'The Topic could not say who was added', { topicId: topic.id, error: String(error?.message ?? error) }));
  }

  /** Records what Topics grant and brings each chat's access in line with it. */
  private async changeGrants(changes: Array<{ chatId: string; workspaceId: string; topicId: string; level: TopicAccessLevel | null }>): Promise<void> {
    const entries = await this.deps.grants.read();
    const byKey = new Map(entries.map((entry) => [grantKey(entry.chatId, entry.workspaceId), entry]));
    const touched = new Set<string>();
    for (const change of changes) {
      const key = grantKey(change.chatId, change.workspaceId);
      let entry = byKey.get(key);
      if (!entry) {
        if (change.level === null) continue;
        entry = { chatId: change.chatId, workspaceId: change.workspaceId, base: null, applied: null, byTopic: {} };
        // The first grant: whatever the chat has there now is its own.
        byKey.set(key, entry);
        touched.add(key);
        (entry as TopicGrantEntry & { fresh?: true }).fresh = true;
      }
      if (change.level === null) delete entry.byTopic[change.topicId];
      else entry.byTopic[change.topicId] = change.level;
      touched.add(key);
    }
    await this.reconcile(byKey, touched);
  }

  /** A deleted Topic's grants stay as the chats' own access. */
  private async releaseGrants(topicId: string): Promise<void> {
    const entries = await this.deps.grants.read();
    const byKey = new Map(entries.map((entry) => [grantKey(entry.chatId, entry.workspaceId), entry]));
    let changed = false;
    for (const entry of byKey.values()) {
      if (!(topicId in entry.byTopic)) continue;
      delete entry.byTopic[topicId];
      // Kept as it is: what the Topic gave is now the chat's own.
      entry.base = entry.applied;
      changed = true;
    }
    if (!changed) return;
    await this.deps.grants.write([...byKey.values()].filter((entry) => Object.keys(entry.byTopic).length > 0));
  }

  private async reconcile(byKey: Map<string, TopicGrantEntry>, touched: Set<string>): Promise<void> {
    const chatIds = [...new Set([...touched].map((key) => byKey.get(key)!.chatId))];
    const locations = this.deps.resolveChats(chatIds);
    for (const key of touched) {
      const entry = byKey.get(key)! as TopicGrantEntry & { fresh?: true };
      const location = locations.get(entry.chatId);
      if (!location) {
        // A chat that is gone: nothing to grant, nothing to keep.
        byKey.delete(key);
        continue;
      }
      try {
        await this.deps.access.reconcile(location, entry.workspaceId, (current) => {
          if (entry.fresh) {
            entry.base = current;
            entry.applied = current;
          }
          return reconcileEntry(entry, current);
        });
      } catch (error: any) {
        this.deps.log?.('warn', 'Topic workspace access could not be changed', {
          chatId: entry.chatId,
          workspaceId: entry.workspaceId,
          error: String(error?.message ?? error),
        });
      }
      delete entry.fresh;
      if (Object.keys(entry.byTopic).length === 0) byKey.delete(key);
    }
    await this.deps.grants.write([...byKey.values()]);
  }

  /** What Topics grant each chat, by chat id then workspace id. */
  async grantsByChat(): Promise<Map<string, Map<string, TopicGrantEntry>>> {
    const out = new Map<string, Map<string, TopicGrantEntry>>();
    for (const entry of await this.deps.grants.read()) {
      let byWorkspace = out.get(entry.chatId);
      if (!byWorkspace) out.set(entry.chatId, (byWorkspace = new Map()));
      byWorkspace.set(entry.workspaceId, entry);
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------- channel rule

  /**
   * The channel service asks before chats are added to a channel: a Topic channel's members are always Topic members,
   * so chats from outside join the Topic as linked members, with the same checks as adding them to it directly.
   */
  async beforeChannelMembersAdded(channelId: string, chatIds: string[], actor: CanvasTopicsActor): Promise<void> {
    const state = await this.deps.topics.state();
    const topicId = state.owners.channels[channelId];
    const topic = topicId ? state.topics.find((item) => item.id === topicId) : undefined;
    if (!activeFull(topic)) return;
    const members = new Set(topicMemberChatIds(topic));
    const outside = chatIds.filter((chatId) => !members.has(chatId));
    if (outside.length === 0) return;
    await this.addMembers(topic.id, outside, { owned: false }, actor);
    await this.settled();
  }

  /** Why a chat cannot leave a channel now, or null: the default channel stays while it is a member. */
  async channelLeaveBlocker(channelId: string, chatId: string): Promise<string | null> {
    const state = await this.deps.topics.state();
    const topicId = state.owners.channels[channelId];
    const topic = topicId ? state.topics.find((item) => item.id === topicId) : undefined;
    if (!activeFull(topic) || topic.defaultChannelId !== channelId) return null;
    if (!topicMemberChatIds(topic).includes(chatId)) return null;
    return `This is the default channel of the Topic “${topic.name}”; its members stay in it. Remove the chat from the Topic instead.`;
  }

  /** Why a channel cannot be deleted now, or null. */
  async channelDeleteBlocker(channelId: string): Promise<string | null> {
    const state = await this.deps.topics.state();
    const topicId = state.owners.channels[channelId];
    const topic = topicId ? state.topics.find((item) => item.id === topicId) : undefined;
    if (!topic || topic.defaultChannelId !== channelId) return null;
    return `This is the default channel of the Topic “${topic.name}”; it goes with the Topic.`;
  }

  /** A channel was deleted: no Topic owns it any more. */
  async channelDeleted(channelId: string): Promise<void> {
    const state = await this.deps.topics.state();
    if (!state.owners.channels[channelId]) return;
    await this.deps.topics.applyInternal([{ type: 'set-owner', kind: 'channels', id: channelId, topicId: null }]);
  }

  // ---------------------------------------------------------------------------------------------------- helpers

  private chatItems(chatIds: string[], addedBy: string): CanvasTopicItem[] {
    const locations = this.deps.resolveChats(chatIds);
    const missing = chatIds.filter((chatId) => !locations.has(chatId));
    if (missing.length) throw new TopicError(404, `Chat not found: ${missing.join(', ')}`);
    return chatIds.map((chatId) => {
      const location = locations.get(chatId)!;
      return { kind: 'chat', droneId: location.droneId, chatName: location.chatName, chatId, addedBy };
    });
  }

  /** The chats that still exist: channels keep deleted chats as members, by name. */
  private liveChats(chatIds: string[]): string[] {
    const locations = this.deps.resolveChats(chatIds);
    return chatIds.filter((chatId) => locations.has(chatId));
  }

  private requireChannels(): TopicChannelPort {
    const channels = this.deps.channels();
    if (!channels) throw new TopicError(503, 'Channels are not available on this Hub.');
    return channels;
  }
}
