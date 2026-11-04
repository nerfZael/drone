import { hubChangeEvents } from '../hub-change-events';
import { reportIssueMentions } from '../issues/issue-hooks';
import type { HubDatabaseConnection } from '../../host/hub-database';
import type { ResourceEvent, ResourceSubscription } from '../subscriptions/resource-subscription-types';
import type { ResourceSubscriptionService } from '../subscriptions/resource-subscription-service';
import {
  CHANNEL_CHAT_MESSAGES_PER_HOUR,
  CHANNEL_MEMBERS_MAX,
  CHANNEL_MESSAGES_PAGE_MAX,
  DIRECT_MESSAGE_RUN_LIMIT,
  USER_DIRECT_SUBSCRIPTION_EVENTS,
  USER_HANDLE,
  channelMemberHandles,
  isUserRef,
  directChannelPaused,
  directChannelRunLength,
  channelSubscriptionModeFromEvents,
  normalizeChannelMessageText,
  channelMessagePreviewText,
  normalizeChannelName,
  normalizeChannelSubscriptionMode,
  parseChannelMentions,
  type Channel,
  type ChannelActor,
  type ChannelChatLocation,
  type ChannelEventRouting,
  type ChannelKind,
  type ChannelMemberRecord,
  type ChannelMessageAuthor,
  type ChannelMessageMention,
  type ChannelMessageAttachment,
  type ChannelMessageLink,
  type ChannelMessageRecord,
  type ChannelSubscriptionMode,
} from './channel-model';
import { ReplyAlreadySettledError, type ChannelRepository, type ChannelSettings } from './channel-repository';
import {
  attachmentFromBytes,
  channelAttachmentKind,
  channelAttachmentsRoot,
  channelAttachmentsUsage,
  describeFileBytes,
  forgetChannelAttachmentBytes,
  takeChannelAttachmentsFolder,
  discardChannelAttachments,
  readChannelAttachment,
  removeChannelAttachments,
  storeChannelAttachments,
} from './channel-attachments';
import { extractWorkspaceLinks, sha256Hex, snapshotLinks, MESSAGE_LINK_COPY_MAX_BYTES } from '../message-files/message-links';
import type { WorkspaceFileRead } from '../message-files/workspace-file-read';
import { readAgentAttachments } from '../message-files/agent-attachments';

export class ChannelError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 429,
    message: string,
  ) {
    super(message);
  }
}

export type ChannelMemberView = {
  chatId: string;
  handle: string;
  droneId: string;
  droneName: string;
  chatName: string;
  /** False while the chat is trashed or after it was deleted. */
  available: boolean;
  canRead: boolean;
  canSend: boolean;
  subscription: ChannelSubscriptionMode;
  /** The subscription exists but is paused, for example while the chat is trashed. */
  subscriptionPaused: boolean;
  addedBy: { kind: 'user' } | { kind: 'chat'; chatId: string; label: string };
  addedAt: string;
};

export type ChannelAuthorView =
  | { kind: 'user'; handle: string }
  | {
      kind: 'chat';
      chatId: string;
      droneId: string;
      droneName: string;
      chatName: string;
      /** Current handle while the chat is a member. */
      handle: string | null;
    };

export type ChannelMessageView = {
  id: string;
  seq: number;
  createdAt: string;
  author: ChannelAuthorView;
  text: string;
  replyTo: { id: string; author: ChannelAuthorView; text: string } | null;
  mentions: ChannelMessageMention[];
  mentionsUser: boolean;
  /** The Hub copied this from the agent's chat, because the agent answered there. */
  viaChat?: boolean;
  /** The user's messages in a direct channel with an agent: whether the agent has it yet. */
  delivery?: 'waiting' | 'delivered' | 'failed';
  /** Files sent with it: the Hub UI loads `url`; agents read them with read_message_file. */
  attachments?: ChannelAttachmentView[];
  /** Workspace files its text links to, with the copy kept from when it was sent. */
  links?: ChannelLinkView[];
  /**
   * Only in the answer to the one who sent it: members who cannot open a linked file live (they get the copy), and links
   * the sender could not read. `notes` says it in words, with what to do.
   */
  linkAccess?: ChannelLinkAccess[];
  notes?: string[];
};

export type ChannelLinkView = {
  /** Its place in the message's links: names it in the copy and access routes. */
  index: number;
  link: string;
  name: string;
  workspaceId: string | null;
  workspaceName: string | null;
  path: string | null;
  size: number | null;
  /** The copy from when it was sent, for the Hub UI; null when none was kept. */
  copyUrl: string | null;
  copyKind?: 'image' | 'text' | 'file';
  unavailable?: string;
  folder?: boolean;
};

export type ChannelLinkAccess = {
  index: number;
  link: string;
  name: string;
  workspaceId: string;
  /** Members who may read the channel but not the linked file's workspace. */
  cannotOpen: { chatId: string; handle: string }[];
};

/** A linked file now, against the version that was sent, for the Hub UI. */
export type ChannelLinkState = {
  index: number;
  /** same / changed: the file is there (with the version sent or another); missing: it cannot be read now. */
  live: 'same' | 'changed' | 'missing' | 'unknown';
  error?: string;
  cannotOpen: { chatId: string; handle: string }[];
};

/** Who reads a linked file: the user (every workspace on this device) or a chat (its own workspaces). */
export type LinkedFileReader = { kind: 'user' } | { kind: 'chat'; droneId: string; chatName: string };

/** A file of a message as a reader gets it: an attachment, or a linked file live or as its copy. */
export type ChannelMessageFile = {
  source: 'attachment' | 'live' | 'copy';
  name: string;
  mime: string;
  kind: 'image' | 'text' | 'file';
  size: number;
  /** Null when it is too large to read here (see `note`). */
  bytes: Buffer | null;
  link?: string;
  workspaceId?: string | null;
  /** A live linked file whose bytes differ from what was sent. */
  changedSinceSent?: boolean;
  note?: string;
};

export type ChannelAttachmentView = {
  name: string;
  /** Names it in read_message_file, and in `url`. */
  fileName: string;
  mime: string;
  size: number;
  kind: 'image' | 'text' | 'file';
  url: string;
};

export type ChannelSummaryView = {
  id: string;
  kind: ChannelKind;
  /** Rooms: the user's name for it. Direct channels: the two members' handles. */
  name: string;
  /** Rooms: members may message each other directly. */
  allowDirectMessages: boolean;
  /** Direct channels: the two member chats. */
  directMembers?: Array<{ chatId: string; handle: string; droneId: string; droneName: string; chatName: string; available: boolean }>;
  /** Direct channels: agent messages in a row since the user last wrote or resumed it. */
  directRunLength?: number;
  /** Direct channels: the agents are paused until the user resumes or writes. */
  directPaused?: boolean;
  /** A direct channel between the user and one agent. */
  directWithUser?: boolean;
  /** No badge or notification for this conversation. */
  userMuted?: boolean;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  lastMessageAt: string | null;
  memberCount: number;
  unreadCount: number;
  mentionCount: number;
  userLastReadSeq: number;
};

/** A chat named by an agent or the UI: its stable ID, or its drone and chat name. */
export type ChannelChatRef = { chatId?: string; drone?: string; chat?: string };

export type ChannelMentionNotification = {
  channel: Channel;
  message: ChannelMessageRecord;
  author: Extract<ChannelMessageAuthor, { kind: 'chat' }>;
};

export type ChannelServiceDependencies = {
  repository: ChannelRepository;
  /** Where message attachments are kept; the Hub's data folder unless given (tests). */
  attachmentsRoot?: string;
  /** A workspace file a message links to, read as its reader may (the user: this device's workspaces). */
  readLinkedFile?: (reader: LinkedFileReader, link: string, maxBytes: number) => Promise<WorkspaceFileRead>;
  /** The workspaces (ids) a chat may read now: those whose links open for it. */
  readableWorkspaces?: (chat: { droneId: string; chatName: string }) => Promise<ReadonlySet<string>>;
  /** Keeps a deleted channel (its messages, members and files folder) in the archive. Without it, they are erased. */
  archiveChannel?: (
    input: {
      channelId: string;
      kind: string;
      name: string;
      createdAt: string | null;
      deletedAt: string;
      members: unknown[];
      messages: unknown[];
    },
    folder: string | null,
  ) => Promise<void>;
  /** Saves bytes into one of a chat's writable workspaces (a message's file it keeps). */
  writeChatFile?: (
    chat: { droneId: string; chatName: string },
    file: { workspace?: string; path: string },
    bytes: Buffer,
    overwrite: boolean,
  ) => Promise<{ workspaceId: string; workspaceName: string; path: string; link: string }>;
  /** The user gives a chat Read on a workspace, so a link into it opens for the chat. */
  grantWorkspaceRead?: (chat: { droneId: string; chatName: string }, workspaceId: string) => Promise<void>;
  /** A file from one of a chat's workspaces, read with that chat's access: what an agent attaches. */
  readChatFile?: (
    chat: { droneId: string; chatName: string },
    file: { workspace?: string; path: string },
    maxBytes: number,
  ) => Promise<{ name: string; bytes: Buffer }>;
  subscriptions: Pick<
    ResourceSubscriptionService,
    'setChannelSubscription' | 'channelSubscriptions' | 'cancelChannelSubscriptions'
  > | null;
  /** Records subscription events inside the message's own transaction. */
  appendEventInTransaction: ((connection: HubDatabaseConnection, event: ResourceEvent) => void) | null;
  resolveChats: (chatIds: string[]) => Map<string, ChannelChatLocation>;
  notifyUserMention?: (notification: ChannelMentionNotification) => void;
  /** Whether events reached their subscriber, for the user's direct messages to an agent. */
  deliveryStates?: (
    eventIds: string[],
  ) => Map<string, { state: 'waiting' | 'delivered' | 'failed'; deliveredAt: string | null }>;
  /** Prompts the chat was given after a time, so a later turn's answer is never taken for the reply. */
  promptsAfter?: (location: ChannelChatLocation, sinceIso: string) => number;
  /** A chat's latest message and whether it is idle, to catch replies written in the chat. */
  readChatStatus?: (location: ChannelChatLocation) => Promise<{
    idle: boolean;
    latest: { role?: string; status?: string; at?: string; text?: string; textOriginalLength?: number } | null;
  }>;
  log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
};

const REPLY_PREVIEW_CHARS = 300;

/**
 * Topics' rules for their channels (apps/drone/src/hub/topics): a Topic channel's members are Topic members, the
 * default channel keeps its members, and it is deleted only with its Topic.
 */
export type ChannelTopicHooks = {
  beforeMembersAdded(channelId: string, chatIds: string[], actor: ChannelActor): Promise<void>;
  leaveBlocker(channelId: string, chatId: string): Promise<string | null>;
  deleteBlocker(channelId: string): Promise<string | null>;
  channelDeleted(channelId: string): Promise<void>;
};

export class ChannelService {
  private topicHooks: ChannelTopicHooks | null = null;

  constructor(private readonly deps: ChannelServiceDependencies) {}

  setTopicHooks(hooks: ChannelTopicHooks | null): void {
    this.topicHooks = hooks;
  }

  private get repository(): ChannelRepository {
    return this.deps.repository;
  }

  listChannels(): ChannelSummaryView[] {
    return this.repository.listChannels().map((channel) => ({
      id: channel.id,
      kind: channel.kind,
      name: channel.kind === 'direct' ? this.directName(channel) : channel.name,
      allowDirectMessages: channel.allowDirectMessages,
      ...(channel.kind === 'direct'
        ? {
            directMembers: this.memberViews(channel.id).map((member) => ({
              chatId: member.chatId,
              handle: member.handle,
              droneId: member.droneId,
              droneName: member.droneName,
              chatName: member.chatName,
              available: member.available,
            })),
            directRunLength: directChannelRunLength(channel),
            directPaused: directChannelPaused(channel),
          }
        : {}),
      createdAt: channel.createdAt,
      updatedAt: channel.updatedAt,
      lastSeq: channel.lastSeq,
      lastMessageAt: channel.lastMessageAt,
      memberCount: channel.memberCount,
      unreadCount: channel.unreadCount,
      // A muted conversation keeps its unread count but raises no badge.
      mentionCount: channel.userMuted ? 0 : channel.mentionCount,
      userLastReadSeq: channel.userLastReadSeq,
      ...(channel.directWithUser ? { directWithUser: true, userMuted: channel.userMuted } : {}),
    }));
  }

  channelName(id: string): string | null {
    const channel = this.repository.getChannel(id);
    if (!channel) return null;
    return channel.kind === 'direct' ? `direct: ${this.directName(channel)}` : channel.name;
  }

  readSettings(): ChannelSettings {
    return this.repository.readSettings();
  }

  /** What channel files take now against their limit, for Settings. */
  async fileStorage(): Promise<{ usedBytes: number; quotaBytes: number }> {
    return { usedBytes: await channelAttachmentsUsage(this.deps.attachmentsRoot), quotaBytes: this.repository.readSettings().filesQuotaBytes };
  }

  async updateSettings(actor: ChannelActor, input: { directMessagesByDefault?: unknown; filesQuotaBytes?: unknown }): Promise<ChannelSettings> {
    this.requireUser(actor, 'change channel settings');
    const patch: Partial<ChannelSettings> = {};
    if (input.directMessagesByDefault !== undefined) {
      patch.directMessagesByDefault = requireBoolean(input.directMessagesByDefault, 'directMessagesByDefault');
    }
    if (input.filesQuotaBytes !== undefined) {
      const bytes = Number(input.filesQuotaBytes);
      if (!Number.isSafeInteger(bytes) || bytes < 1024 ** 2) throw new ChannelError(400, 'the channel file limit must be at least 1 MB');
      patch.filesQuotaBytes = bytes;
    }
    const settings = await this.repository.updateSettings(patch);
    hubChangeEvents.emitChannelsChange(null);
    return settings;
  }

  async createChannel(actor: ChannelActor, rawName: unknown): Promise<Channel> {
    this.requireUser(actor, 'create channels');
    const channel = await this.repository.createChannel(
      normalizeChannelName(rawName),
      this.repository.readSettings().directMessagesByDefault,
    );
    hubChangeEvents.emitChannelsChange(null);
    return channel;
  }

  /** The user lets a room's members message each other directly, or stops them. */
  async setAllowDirectMessages(actor: ChannelActor, channelId: string, raw: unknown): Promise<Channel> {
    this.requireUser(actor, 'change who can message each other');
    const room = this.requireRoom(channelId);
    const channel = await this.repository.setAllowDirectMessages(room.id, requireBoolean(raw, 'allowDirectMessages'));
    if (!channel) throw new ChannelError(404, 'channel not found');
    hubChangeEvents.emitChannelsChange(null);
    return channel;
  }

  /** The user lets agents carry on in a direct channel that paused. */
  async resumeDirectChannel(actor: ChannelActor, channelId: string): Promise<Channel> {
    this.requireUser(actor, 'resume direct messages');
    const direct = this.requireChannel(channelId);
    if (direct.kind !== 'direct') throw new ChannelError(400, 'only direct messages pause');
    const channel = await this.repository.resumeDirectChannel(direct.id);
    if (!channel) throw new ChannelError(404, 'channel not found');
    hubChangeEvents.emitChannelsChange(channel.id);
    return channel;
  }

  async renameChannel(actor: ChannelActor, channelId: string, rawName: unknown): Promise<Channel> {
    this.requireUser(actor, 'rename channels');
    const channel = await this.repository.renameChannel(this.requireRoom(channelId).id, normalizeChannelName(rawName));
    if (!channel) throw new ChannelError(404, 'channel not found');
    hubChangeEvents.emitChannelsChange(channel.id);
    return channel;
  }

  async deleteChannel(actor: ChannelActor, channelId: string): Promise<void> {
    this.requireUser(actor, 'delete channels');
    const channel = this.requireChannel(channelId);
    const blocker = await this.topicHooks?.deleteBlocker(channel.id);
    if (blocker) throw new ChannelError(409, blocker);
    await this.deps.subscriptions?.cancelChannelSubscriptions(channel.id);
    // Read before it goes, for the archive.
    const messages = this.deps.archiveChannel ? this.allMessages(channel.id) : [];
    const members = this.deps.archiveChannel ? this.repository.listMembers(channel.id) : [];
    const name = channel.kind === 'direct' ? this.directName(channel) : channel.name;
    await this.repository.deleteChannel(channel.id);
    await this.archiveDeletedChannel(channel, name, members, messages);
    await this.topicHooks?.channelDeleted(channel.id).catch((error) =>
      this.deps.log?.('warn', 'a deleted channel is still listed in its Topic', { channelId: channel.id, error: String(error) }));
    hubChangeEvents.emitChannelsChange(null);
  }

  private allMessages(channelId: string): ChannelMessageRecord[] {
    const out: ChannelMessageRecord[] = [];
    let afterSeq = 0;
    for (;;) {
      const page = this.repository.listMessages(channelId, { afterSeq, limit: 500 });
      out.push(...page.messages);
      if (!page.hasMore || !page.messages.length) return out;
      afterSeq = page.messages[page.messages.length - 1]!.seq;
    }
  }

  /** A deleted channel's messages and files go to the archive; its files are erased only when that fails. */
  private async archiveDeletedChannel(
    channel: Channel,
    name: string,
    members: ChannelMemberRecord[],
    messages: ChannelMessageRecord[],
  ): Promise<void> {
    const archive = this.deps.archiveChannel;
    if (archive) {
      try {
        const folder = await takeChannelAttachmentsFolder(channel.id, this.deps.attachmentsRoot);
        await archive(
          {
            channelId: channel.id,
            kind: channel.kind,
            name,
            createdAt: channel.createdAt,
            deletedAt: new Date().toISOString(),
            members,
            messages,
          },
          folder?.folder ?? null,
        );
        if (folder) forgetChannelAttachmentBytes(this.deps.attachmentsRoot ?? channelAttachmentsRoot(), folder.bytes);
        return;
      } catch (error) {
        this.deps.log?.('warn', 'a deleted channel could not be archived; its files are erased', { channelId: channel.id, error: String(error) });
      }
    }
    await removeChannelAttachments(channel.id, this.deps.attachmentsRoot);
  }

  async markUserRead(channelId: string, seq: number): Promise<void> {
    const channel = this.requireChannel(channelId);
    if (!Number.isFinite(seq) || seq <= channel.userLastReadSeq) return;
    await this.repository.markUserRead(channel.id, seq);
    hubChangeEvents.emitChannelsChange(channel.id, 'read');
  }

  /** Channels a chat belongs to, as an agent sees them. */
  channelsForChat(chatId: string) {
    const subscriptions = this.deps.subscriptions;
    return this.repository.membershipsForChat(chatId).map(({ channel, member }) => {
      const subscription = subscriptions?.channelSubscriptions(channel.id).get(chatId);
      const common = {
        id: channel.id,
        kind: channel.kind,
        lastMessageAt: channel.lastMessageAt,
        lastSeq: channel.lastSeq,
        canRead: member.canRead,
        canSend: member.canSend,
        subscription: channelSubscriptionModeFromEvents(subscription?.events),
      };
      if (channel.kind === 'room') {
        return { ...common, name: channel.name, directMessages: channel.allowDirectMessages };
      }
      if (channel.directWithUser) {
        return { ...common, name: `@${USER_HANDLE}`, with: { kind: 'user', handle: USER_HANDLE }, paused: false };
      }
      const other = this.directOther(channel.id, chatId);
      return {
        ...common,
        name: other ? `@${other.handle}` : 'direct message',
        with: other ? { kind: 'chat', chatId: other.chatId, handle: other.handle, drone: other.droneName, chat: other.chatName } : null,
        paused: directChannelPaused(channel),
      };
    });
  }

  /**
   * The chats this chat may message directly: the other members of its rooms where direct
   * messages are on, each with the handle it has there.
   */
  directMessageContactsForChat(chatId: string) {
    const contacts = this.repository.directMessageContacts(chatId);
    const locations = this.deps.resolveChats(contacts.map((contact) => contact.member.chatId));
    return contacts
      .filter((contact) => locations.has(contact.member.chatId))
      .map(({ member, rooms }) => {
        const location = locations.get(member.chatId)!;
        const handle = this.memberHandles(this.repository.listMembers(rooms[0]!.id)).get(member.chatId)!;
        return {
          chatId: member.chatId,
          handle,
          drone: location.droneName || member.droneName,
          chat: location.chatName,
          via: rooms.map((room) => `#${room.name}`),
        };
      });
  }

  /**
   * A chat messages another directly. Allowed while both are members of a room with direct
   * messages on; the first message opens their direct channel and subscribes both to it.
   */
  async sendDirectMessage(
    actor: Extract<ChannelActor, { kind: 'chat' }>,
    input: { to: unknown; text: unknown; replyTo?: unknown; attachments?: unknown },
  ): Promise<{ channel: { id: string; name: string }; message: ChannelMessageView; warning?: string }> {
    let subscribeWarning: string | null = null;
    if (isUserRef(input.to)) {
      const self = this.deps.resolveChats([actor.chatId]).get(actor.chatId);
      if (!self) throw new ChannelError(403, 'this chat is not known to the Hub');
      const { channel, warning } = await this.ensureUserDirect(self);
      const message = await this.postMessage(actor, channel.id, { text: input.text, replyTo: input.replyTo, attachments: input.attachments });
      return { channel: { id: channel.id, name: `@${USER_HANDLE}` }, message, ...(warning ? { warning } : {}) };
    }
    const target = this.resolveDirectTarget(actor.chatId, input.to);
    if (target.chatId === actor.chatId) throw new ChannelError(400, 'a chat cannot message itself');
    const self = this.deps.resolveChats([actor.chatId]).get(actor.chatId);
    if (!self) throw new ChannelError(403, 'this chat is not known to the Hub');
    const existing = this.repository.getDirectChannel(actor.chatId, target.chatId);
    if (!existing) this.requireDirectPermission(actor.chatId, target.chatId, target.handle);
    let channel = existing;
    if (!channel) {
      const handles = channelMemberHandles([self, target].map((chat) => ({ ...chat, droneName: chat.droneName || chat.droneId })));
      const ensured = await this.repository.ensureDirectChannel(
        [self, target],
        [...handles.values()].map((handle) => `@${handle}`).join(' ↔ '),
      );
      channel = ensured.channel;
      if (ensured.created) {
        const members = this.repository.listMembers(channel.id);
        // The recipient must be woken by the conversation, or it is not opened at all.
        const recipient = members.find((member) => member.chatId === target.chatId)!;
        try {
          await this.setSubscription(channel.id, recipient, 'mentions');
        } catch (error) {
          await this.repository.deleteChannel(channel.id);
          const reason = error instanceof Error ? error.message : String(error);
          throw new ChannelError(409, `@${target.handle} cannot receive direct messages: ${reason}`);
        }
        const sender = members.find((member) => member.chatId === actor.chatId)!;
        try {
          await this.setSubscription(channel.id, sender, 'mentions');
        } catch (error) {
          subscribeWarning = `replies will not wake you: ${error instanceof Error ? error.message : String(error)}`;
        }
        hubChangeEvents.emitChannelsChange(null);
      }
    }
    const message = await this.postMessage(actor, channel.id, { text: input.text, replyTo: input.replyTo, attachments: input.attachments });
    return {
      channel: { id: channel.id, name: `@${target.handle}` },
      message,
      ...(subscribeWarning ? { warning: subscribeWarning } : {}),
    };
  }

  /** The user opens (or returns to) a direct conversation with an agent chat. */
  async startUserDirect(actor: ChannelActor, ref: ChannelChatRef): Promise<Channel> {
    this.requireUser(actor, 'start a direct conversation with an agent');
    const location = this.resolveChatRef(ref);
    if (!location) throw new ChannelError(404, `chat not found: ${describeChatRef(ref)}`);
    // Without a subscription, the user's first message restores it or says why it cannot.
    return (await this.ensureUserDirect(location)).channel;
  }

  async setUserMuted(actor: ChannelActor, channelId: string, raw: unknown): Promise<Channel> {
    this.requireUser(actor, 'mute conversations');
    const target = this.requireChannel(channelId);
    // Only your direct conversations show a mute control, so only they can be muted.
    if (!target.directWithUser) throw new ChannelError(400, 'only direct conversations with you can be muted');
    const channel = await this.repository.setUserMuted(target.id, requireBoolean(raw, 'muted'));
    if (!channel) throw new ChannelError(404, 'channel not found');
    hubChangeEvents.emitChannelsChange(channel.id);
    return channel;
  }

  /**
   * After a chat's activity: when the agent finished the turn the user's direct message
   * started but answered only in its chat, its final message is copied into the
   * conversation, so the user never waits on a reply that went elsewhere.
   */
  async copyReplyFromChat(chatId: string): Promise<'copied' | 'pending' | 'none'> {
    const channel = this.repository.getUserDirectChannel(chatId);
    if (!channel?.awaitingReplySeq || !this.deps.readChatStatus || !this.deps.deliveryStates) return 'none';
    const asked = this.repository.getMessageBySeq(channel.id, channel.awaitingReplySeq);
    if (!asked || asked.author.kind !== 'user') return 'none';
    const delivery = this.deps.deliveryStates([directEventId(asked.id)]).get(directEventId(asked.id));
    if (delivery?.state === 'failed') return 'none';
    // Not handed to the agent yet, or its turn is still running: check again later.
    if (delivery?.state !== 'delivered' || !delivery.deliveredAt) return 'pending';
    const location = this.deps.resolveChats([chatId]).get(chatId);
    if (!location) return 'none';
    const status = await this.deps.readChatStatus(location);
    const latest = status.latest;
    if (!status.idle) return 'pending';
    if (!latest || latest.role !== 'agent' || latest.status !== 'completed') return 'none';
    if (!latest.text?.trim() || !(Date.parse(latest.at ?? '') > Date.parse(delivery.deliveredAt))) return 'none';
    // Something else reached the agent after the user's message: its last words may answer that instead.
    if ((this.deps.promptsAfter?.(location, delivery.deliveredAt) ?? 0) > 0) return 'none';
    const cut = (latest.textOriginalLength ?? 0) > latest.text.length;
    const text = `${latest.text.trim()}${cut ? '\n\n*Cut short here; the full reply is in its chat.*' : ''}`;
    const members = this.repository.listMembers(channel.id);
    let message: ChannelMessageRecord;
    try {
      // Stored only while the message still waits: a second check, or the agent answering meanwhile, posts nothing.
      message = await this.repository.appendMessage({
        answersAwaitingSeq: channel.awaitingReplySeq,
        channelId: channel.id,
        author: {
          kind: 'chat',
          chatId,
          droneId: location.droneId,
          chatName: location.chatName,
          droneName: location.droneName || members[0]?.droneName || location.droneId,
        },
        text: text.slice(0, 20_000),
        replyToId: asked.id,
        mentions: [],
        mentionsUser: true,
        viaChat: true,
      });
    } catch (error) {
      if (error instanceof ReplyAlreadySettledError) return 'none';
      throw error;
    }
    hubChangeEvents.emitChannelsChange(channel.id, 'messages');
    if (!channel.userMuted && message.author.kind === 'chat') {
      try {
        this.deps.notifyUserMention?.({ channel, message, author: message.author });
      } catch {
        // A notification failure must not undo the copied reply.
      }
    }
    return 'copied';
  }

  private async ensureUserDirect(location: ChannelChatLocation): Promise<{ channel: Channel; warning?: string }> {
    const handle = channelMemberHandles([{ ...location, droneName: location.droneName || location.droneId }]).get(location.chatId)!;
    const ensured = await this.repository.ensureUserDirectChannel(location, `@${USER_HANDLE} ↔ @${handle}`);
    if (ensured.created) {
      const member = this.repository.listMembers(ensured.channel.id)[0]!;
      try {
        await this.setSubscription(ensured.channel.id, member, 'mentions', USER_DIRECT_SUBSCRIPTION_EVENTS);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.deps.log?.('warn', 'direct channel with the user could not subscribe its agent', {
          channelId: ensured.channel.id,
          chatId: member.chatId,
          error: reason,
        });
        hubChangeEvents.emitChannelsChange(null);
        return { channel: ensured.channel, warning: `the user's replies will not wake you: ${reason}` };
      }
      hubChangeEvents.emitChannelsChange(null);
    }
    return { channel: ensured.channel };
  }

  /**
   * A channel named by an agent: its ID, or its name (with or without `#`) among the
   * channels the chat belongs to.
   */
  resolveChannelForChat(chatId: string, rawChannel: unknown): Channel {
    const ref = String(rawChannel ?? '').trim();
    if (!ref) throw new ChannelError(400, 'channel is required');
    const byId = this.repository.getChannel(ref);
    if (byId) return byId;
    // A direct channel goes by the other member's @handle; the one with the user by @user.
    // Only with the @: a room may be named "user".
    if (ref.startsWith('@') && isUserRef(ref)) {
      const direct = this.repository.getUserDirectChannel(chatId);
      if (direct) return direct;
      throw new ChannelError(404, 'no direct messages with the user yet; send one with send_direct_message to "user"');
    }
    if (ref.startsWith('@')) {
      const handle = ref.slice(1).toLowerCase();
      const direct = this.repository
        .membershipsForChat(chatId)
        .map(({ channel }) => channel)
        .find((channel) => channel.kind === 'direct' && this.directOther(channel.id, chatId)?.handle.toLowerCase() === handle);
      if (direct) return direct;
      throw new ChannelError(404, `no direct messages with ${ref} yet; send one with send_direct_message`);
    }
    const name = ref.replace(/^#+/, '').trim().toLowerCase();
    const matches = this.repository
      .membershipsForChat(chatId)
      .map(({ channel }) => channel)
      .filter((channel) => channel.kind === 'room' && channel.name.toLowerCase() === name);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new ChannelError(409, `several channels are named ${ref}; pass the channel ID`);
    throw new ChannelError(404, `channel not found: ${ref}`);
  }

  /** The channel with its members, as the UI or a member agent sees it. */
  getChannel(actor: ChannelActor, channelId: string) {
    const channel = this.requireChannel(channelId);
    if (actor.kind === 'chat') this.requireMember(channel.id, actor);
    const named = { ...channel, name: this.displayName(channel) };
    const { userLastReadSeq, ...shared } = named;
    return { channel: actor.kind === 'user' ? named : shared, members: this.memberViews(channel.id) };
  }

  listMembers(actor: ChannelActor, channelId: string): ChannelMemberView[] {
    const channel = this.requireChannel(channelId);
    if (actor.kind === 'chat') this.requireMember(channel.id, actor);
    return this.memberViews(channel.id);
  }

  /** `options.topicRules: false` is for the Topic service itself, which keeps its channels' members in step. */
  async addMembers(actor: ChannelActor, channelId: string, refs: readonly ChannelChatRef[], options: { topicRules?: boolean } = {}) {
    const channel = this.requireRoom(channelId);
    if (actor.kind === 'chat') this.requireMember(channel.id, actor);
    if (!Array.isArray(refs) || refs.length === 0) throw new ChannelError(400, 'at least one chat is required');
    if (refs.length > CHANNEL_MEMBERS_MAX) throw new ChannelError(400, `at most ${CHANNEL_MEMBERS_MAX} chats at once`);
    const locations: ChannelChatLocation[] = [];
    const notFound: string[] = [];
    for (const ref of refs) {
      const location = this.resolveChatRef(ref);
      if (location) locations.push(location);
      else notFound.push(describeChatRef(ref));
    }
    if (notFound.length) throw new ChannelError(404, `chat not found: ${notFound.join(', ')}`);
    if (this.topicHooks && options.topicRules !== false) {
      try {
        await this.topicHooks.beforeMembersAdded(channel.id, locations.map((location) => location.chatId), actor);
      } catch (error: any) {
        throw new ChannelError(typeof error?.status === 'number' ? error.status : 400, error?.message ?? String(error));
      }
    }
    let added: ChannelMemberRecord[];
    try {
      added = await this.repository.addMembers(
        channel.id,
        locations,
        actor.kind === 'chat' ? actor.chatId : null,
        CHANNEL_MEMBERS_MAX,
      );
    } catch (error) {
      throw new ChannelError(400, error instanceof Error ? error.message : String(error));
    }
    // New members hear about mentions and replies to them; they can switch to every message or none.
    const subscriptionErrors: Array<{ chatId: string; error: string }> = [];
    for (const member of added) {
      try {
        await this.deps.subscriptions?.setChannelSubscription({
          subscriber: { chatId: member.chatId, droneId: member.droneId, chatName: member.chatName },
          channelId: channel.id,
          mode: 'mentions',
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        subscriptionErrors.push({ chatId: member.chatId, error: message });
        this.deps.log?.('warn', 'channel member could not be subscribed to mentions', {
          channelId: channel.id,
          chatId: member.chatId,
          error: message,
        });
      }
    }
    hubChangeEvents.emitChannelsChange(channel.id, 'members');
    const views = this.memberViews(channel.id);
    const addedIds = new Set(added.map((member) => member.chatId));
    return {
      added: views.filter((member) => addedIds.has(member.chatId)),
      alreadyMembers: locations.filter((location) => !addedIds.has(location.chatId)).map((location) => location.chatId),
      ...(subscriptionErrors.length ? { subscriptionErrors } : {}),
    };
  }

  /** The user removes anyone; a chat removes itself and the chats it added. */
  async removeMember(actor: ChannelActor, channelId: string, ref: ChannelChatRef, options: { topicRules?: boolean } = {}): Promise<void> {
    const channel = this.requireRoom(channelId);
    const chatId = this.memberChatId(channel.id, ref);
    const member = this.repository.getMember(channel.id, chatId);
    if (!member) throw new ChannelError(404, 'that chat is not a member of this channel');
    if (actor.kind === 'chat') {
      this.requireMember(channel.id, actor);
      if (member.chatId !== actor.chatId && member.addedByChatId !== actor.chatId) {
        throw new ChannelError(403, 'a chat can only remove itself and the chats it added');
      }
    }
    const blocker = options.topicRules === false ? null : await this.topicHooks?.leaveBlocker(channel.id, member.chatId);
    if (blocker) throw new ChannelError(409, blocker);
    await this.deps.subscriptions?.cancelChannelSubscriptions(channel.id, [member.chatId]);
    await this.repository.removeMember(channel.id, member.chatId);
    hubChangeEvents.emitChannelsChange(channel.id, 'members');
  }

  /** The user's member controls: read and send permissions and the subscription mode. */
  async updateMember(
    actor: ChannelActor,
    channelId: string,
    chatId: string,
    input: { canRead?: unknown; canSend?: unknown; subscription?: unknown },
  ): Promise<ChannelMemberView> {
    this.requireUser(actor, 'change member permissions');
    const channel = this.requireChannel(channelId);
    const member = this.repository.getMember(channel.id, chatId);
    if (!member) throw new ChannelError(404, 'that chat is not a member of this channel');
    const permissions: { canRead?: boolean; canSend?: boolean } = {};
    if (input.canRead !== undefined) permissions.canRead = requireBoolean(input.canRead, 'canRead');
    if (input.canSend !== undefined) permissions.canSend = requireBoolean(input.canSend, 'canSend');
    // Everything is checked before anything is saved, so a refused change leaves the member as it was.
    let mode: ChannelSubscriptionMode | undefined;
    if (input.subscription !== undefined) {
      mode = normalizeChannelSubscriptionMode(input.subscription);
      if (mode !== 'none' && !(permissions.canRead ?? member.canRead)) {
        throw new ChannelError(400, 'a chat without read access cannot subscribe');
      }
    }
    if (mode !== undefined) await this.setSubscription(channel.id, member, mode, this.subscriptionEventsFor(channel, mode));
    if (Object.keys(permissions).length) await this.repository.setMemberPermissions(channel.id, chatId, permissions);
    hubChangeEvents.emitChannelsChange(channel.id, 'members');
    return this.memberViews(channel.id).find((view) => view.chatId === chatId)!;
  }

  /** A member chat chooses what wakes it: mentions, every message, or nothing. */
  async setOwnSubscription(actor: Extract<ChannelActor, { kind: 'chat' }>, channelId: string, rawMode: unknown) {
    const channel = this.requireChannel(channelId);
    const member = this.requireMember(channel.id, actor);
    const mode = normalizeChannelSubscriptionMode(rawMode);
    if (mode !== 'none' && !member.canRead) {
      throw new ChannelError(403, 'read access to this channel is turned off for this chat');
    }
    await this.setSubscription(channel.id, member, mode, this.subscriptionEventsFor(channel, mode));
    return { channelId: channel.id, subscription: mode };
  }

  private async agentAttachments(author: Extract<ChannelMessageAuthor, { kind: 'chat' }>, refs: unknown[]) {
    const readChatFile = this.deps.readChatFile;
    if (!readChatFile) throw new Error('attaching files is unavailable here');
    return readAgentAttachments(refs, (file, maxBytes) => readChatFile({ droneId: author.droneId, chatName: author.chatName }, file, maxBytes));
  }

  /** One attachment's bytes, for the user or a member chat that may read the channel. */
  async readAttachment(actor: ChannelActor, channelId: string, messageId: string, fileName: string) {
    const channel = this.requireChannel(channelId);
    if (actor.kind === 'chat') {
      const member = this.requireMember(channel.id, actor);
      if (!member.canRead) throw new ChannelError(403, 'read access to this channel is turned off for this chat');
    }
    const message = this.repository.getMessage(channel.id, messageId);
    if (!message) throw new ChannelError(404, 'that message is not in this channel');
    const found = await readChannelAttachment(channel.id, message.attachments, fileName, this.deps.attachmentsRoot);
    if (!found) throw new ChannelError(404, `no attachment ${fileName} on that message`);
    return { ...found, kind: channelAttachmentKind(found.attachment) };
  }

  readMessages(
    actor: ChannelActor,
    channelId: string,
    input: { beforeSeq?: unknown; afterSeq?: unknown; limit?: unknown },
  ) {
    const channel = this.requireChannel(channelId);
    if (actor.kind === 'chat') {
      const member = this.requireMember(channel.id, actor);
      if (!member.canRead) throw new ChannelError(403, 'read access to this channel is turned off for this chat');
    }
    const limit = clampInt(input.limit, 50, 1, CHANNEL_MESSAGES_PAGE_MAX);
    const beforeSeq = optionalSeq(input.beforeSeq, 'beforeSeq');
    const afterSeq = optionalSeq(input.afterSeq, 'afterSeq');
    if (beforeSeq !== undefined && afterSeq !== undefined) {
      throw new ChannelError(400, 'pass beforeSeq or afterSeq, not both');
    }
    const page = this.repository.listMessages(channel.id, {
      limit,
      ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      ...(afterSeq !== undefined ? { afterSeq } : {}),
    });
    return {
      channel: {
        id: channel.id,
        kind: channel.kind,
        name: this.displayName(channel),
        lastSeq: channel.lastSeq,
        ...(actor.kind === 'user' ? { userLastReadSeq: channel.userLastReadSeq } : {}),
      },
      messages: this.messageViews(channel.id, page.messages),
      hasMore: page.hasMore,
    };
  }

  async postMessage(
    actor: ChannelActor,
    channelId: string,
    input: { text: unknown; replyTo?: unknown; mentions?: unknown; attachments?: unknown },
  ): Promise<ChannelMessageView> {
    const channel = this.requireChannel(channelId);
    let author: ChannelMessageAuthor;
    if (actor.kind === 'chat') {
      const member = this.requireMember(channel.id, actor);
      if (!member.canSend) throw new ChannelError(403, 'send access to this channel is turned off for this chat');
      if (channel.kind === 'direct' && !channel.directWithUser) {
        const other = this.directOther(channel.id, actor.chatId);
        if (other) this.requireDirectPermission(actor.chatId, other.chatId, other.handle);
        if (directChannelPaused(channel)) {
          throw new ChannelError(
            409,
            `this direct conversation is paused after ${DIRECT_MESSAGE_RUN_LIMIT} messages without the user. ` +
              'Post a short summary of where you are in a channel you share, and wait: the user can resume it.',
          );
        }
      }
      const since = new Date(Date.now() - 60 * 60_000).toISOString();
      if (this.repository.countChatMessagesSince(actor.chatId, since) >= CHANNEL_CHAT_MESSAGES_PER_HOUR) {
        throw new ChannelError(429, `channel message limit reached (${CHANNEL_CHAT_MESSAGES_PER_HOUR} per chat per hour)`);
      }
      const location = this.deps.resolveChats([actor.chatId]).get(actor.chatId);
      author = {
        kind: 'chat',
        chatId: actor.chatId,
        droneId: location?.droneId ?? actor.droneId,
        chatName: location?.chatName ?? actor.chatName,
        droneName: location?.droneName || member.droneName || actor.droneId,
      };
    } else {
      author = { kind: 'user' };
    }
    const hasAttachments = Array.isArray(input.attachments) && input.attachments.length > 0;
    let text: string;
    try {
      text = normalizeChannelMessageText(input.text, { allowEmpty: hasAttachments });
    } catch (error) {
      throw new ChannelError(400, error instanceof Error ? error.message : String(error));
    }
    const replyToId = String(input.replyTo ?? '').trim() || null;
    const replyTo = replyToId ? this.repository.getMessage(channel.id, replyToId) : null;
    if (replyToId && !replyTo) throw new ChannelError(404, 'the message to reply to is not in this channel');
    if (channel.directWithUser && author.kind === 'user') await this.requireAgentListening(channel);
    let attachments: ChannelMessageAttachment[] = [];
    if (hasAttachments) {
      try {
        // An agent names files in its workspaces; the Hub reads them with its access. The user's arrive as bytes.
        const raw = author.kind === 'chat' ? await this.agentAttachments(author, input.attachments as unknown[]) : input.attachments;
        attachments = await storeChannelAttachments(channel.id, raw, this.deps.attachmentsRoot, {
          allowUploads: author.kind === 'user',
          quotaBytes: this.repository.readSettings().filesQuotaBytes,
        });
      } catch (error) {
        throw new ChannelError(400, error instanceof Error ? error.message : String(error));
      }
    }
    const links = await this.messageLinks(channel.id, author, text);
    const discardFiles = () =>
      discardChannelAttachments(channel.id, [...attachments, ...links.flatMap((link) => (link.copy ? [link.copy] : []))], this.deps.attachmentsRoot);

    const members = this.repository.listMembers(channel.id);
    const handles = this.memberHandles(members);
    const mentions = mergeMentions(
      parseChannelMentions(text, handles),
      this.explicitMentions(input.mentions, handles, members),
    ).filter((mention) => !(author.kind === 'chat' && mention.kind === 'chat' && mention.chatId === author.chatId));
    const authorChatId = author.kind === 'chat' ? author.chatId : null;
    const mentionedChatIds = new Set(
      mentions.flatMap((mention) => (mention.kind === 'chat' ? [mention.chatId] : [])),
    );
    if (replyTo?.author.kind === 'chat' && replyTo.author.chatId !== authorChatId) {
      mentionedChatIds.add(replyTo.author.chatId);
    }
    // Every message in a direct channel is addressed to the other member (both, when the user writes).
    if (channel.kind === 'direct') {
      for (const member of members) if (member.chatId !== authorChatId) mentionedChatIds.add(member.chatId);
    }
    // Everything an agent writes to the user directly is for the user.
    const mentionsUser =
      author.kind === 'chat' &&
      (channel.directWithUser || mentions.some((mention) => mention.kind === 'user') || replyTo?.author.kind === 'user');
    const routing: ChannelEventRouting = {
      readerChatIds: members.filter((member) => member.canRead && member.chatId !== authorChatId).map((member) => member.chatId),
      mentionedChatIds: [...mentionedChatIds],
    };
    const appendEvent = this.deps.appendEventInTransaction;
    let message: ChannelMessageRecord;
    try {
      message = await this.repository.appendMessage(
        {
          channelId: channel.id,
          author,
          text,
          replyToId: replyTo?.id ?? null,
          mentions,
          mentionsUser,
          tracksReply: channel.directWithUser,
          attachments,
          links,
        },
        appendEvent
          ? (connection, stored) => {
              for (const event of this.messageEvents(channel, stored, replyTo, handles, routing)) {
                appendEvent(connection, event);
              }
            }
          : undefined,
      );
    } catch (error) {
      await discardFiles();
      throw error;
    }
    hubChangeEvents.emitChannelsChange(channel.id, 'messages');
    reportIssueMentions(text, {
      sourceKind: 'channel',
      sourceId: message.id,
      sourceLabel: channel.kind === 'direct' ? `${this.directName(channel)} (direct message)` : `#${channel.name}`,
      source: { channelId: channel.id },
    });
    if (mentionsUser && author.kind === 'chat' && !channel.userMuted) {
      try {
        this.deps.notifyUserMention?.({ channel, message, author });
      } catch {
        // A notification failure must not fail a stored message.
      }
    }
    const view = this.messageViews(channel.id, [message])[0]!;
    const linkAccess = await this.linkAccess(channel.id, message, authorChatId);
    const notes = linkNotes(message.links, linkAccess, author.kind === 'chat');
    return { ...view, ...(linkAccess.length ? { linkAccess } : {}), ...(notes.length ? { notes } : {}) };
  }

  /** The links in a message's text, looked up as its author can read them, each with a copy kept beside its files. */
  private async messageLinks(channelId: string, author: ChannelMessageAuthor, text: string): Promise<ChannelMessageLink[]> {
    const found = extractWorkspaceLinks(text);
    const readLinked = this.deps.readLinkedFile;
    if (!found.length || !readLinked) return [];
    const reader: LinkedFileReader =
      author.kind === 'chat' ? { kind: 'chat', droneId: author.droneId, chatName: author.chatName } : { kind: 'user' };
    return snapshotLinks<ChannelMessageAttachment | null>(
      found,
      (link, maxBytes) => readLinked(reader, link, maxBytes),
      async (name, bytes) => {
        try {
          return (await storeChannelAttachments(channelId, [attachmentFromBytes(name, bytes)], this.deps.attachmentsRoot, {
            quotaBytes: this.repository.readSettings().filesQuotaBytes,
          }))[0] ?? null;
        } catch {
          // Kept as a link only: a copy that cannot be kept does not stop the message.
          return null;
        }
      },
    );
  }

  /** The members who may read the channel but cannot open a linked file live, per link. */
  private async linkAccess(channelId: string, message: ChannelMessageRecord, authorChatId: string | null): Promise<ChannelLinkAccess[]> {
    const readable = this.deps.readableWorkspaces;
    if (!readable || !message.links.some((link) => link.workspaceId)) return [];
    const members = this.repository.listMembers(channelId).filter((member) => member.canRead && member.chatId !== authorChatId);
    if (!members.length) return [];
    const handles = this.memberHandles(this.repository.listMembers(channelId));
    const locations = this.deps.resolveChats(members.map((member) => member.chatId));
    // Each member's workspaces, read once for every link.
    const workspacesOf = new Map<string, ReadonlySet<string>>();
    for (const member of members) {
      const location = locations.get(member.chatId);
      if (!location) continue;
      workspacesOf.set(member.chatId, await readable({ droneId: location.droneId, chatName: location.chatName }).catch(() => new Set<string>()));
    }
    const out: ChannelLinkAccess[] = [];
    for (const [index, link] of message.links.entries()) {
      if (!link.workspaceId) continue;
      const cannotOpen: ChannelLinkAccess['cannotOpen'] = [];
      for (const member of members) {
        const workspaces = workspacesOf.get(member.chatId);
        if (workspaces && !workspaces.has(link.workspaceId)) {
          cannotOpen.push({ chatId: member.chatId, handle: handles.get(member.chatId) ?? member.chatName });
        }
      }
      if (cannotOpen.length) out.push({ index, link: link.link, name: link.name, workspaceId: link.workspaceId, cannotOpen });
    }
    return out;
  }

  /**
   * One file of a message, as this reader gets it: an attachment as sent; a linked file live when the reader may read
   * its workspace (saying whether it changed since it was sent), else the copy kept when it was sent.
   */
  async readMessageFile(actor: ChannelActor, channelId: string, messageId: string, ref: string, maxBytes = MESSAGE_LINK_COPY_MAX_BYTES): Promise<ChannelMessageFile> {
    const channel = this.requireChannel(channelId);
    let reader: LinkedFileReader = { kind: 'user' };
    if (actor.kind === 'chat') {
      const member = this.requireMember(channel.id, actor);
      if (!member.canRead) throw new ChannelError(403, 'read access to this channel is turned off for this chat');
      const location = this.deps.resolveChats([actor.chatId]).get(actor.chatId);
      reader = { kind: 'chat', droneId: location?.droneId ?? actor.droneId, chatName: location?.chatName ?? actor.chatName };
    }
    const message = this.repository.getMessage(channel.id, messageId);
    if (!message) throw new ChannelError(404, 'that message is not in this channel');
    const wanted = String(ref ?? '').trim();
    if (!wanted) throw new ChannelError(400, 'name the file: an attachment\'s fileName, or a link from the message');

    const attachment = message.attachments.find((item) => item.fileName === wanted || item.name === wanted);
    if (attachment) {
      const found = await readChannelAttachment(channel.id, [attachment], attachment.fileName, this.deps.attachmentsRoot);
      if (!found) throw new ChannelError(404, `the file of ${attachment.name} is gone`);
      return { source: 'attachment', name: attachment.name, mime: attachment.mime, kind: channelAttachmentKind(attachment), size: found.bytes.length, bytes: found.bytes };
    }

    const index = findLinkIndex(message.links, wanted);
    if (index < 0) {
      const names = [...message.attachments.map((item) => item.fileName), ...message.links.map((link) => link.link)];
      throw new ChannelError(404, names.length ? `no file ${wanted} on that message; it has: ${names.join(', ')}` : 'that message has no files');
    }
    const link = message.links[index]!;
    const copy = async (why: string): Promise<ChannelMessageFile> => {
      const kept = link.copy ? await readChannelAttachment(channel.id, [link.copy], link.copy.fileName, this.deps.attachmentsRoot) : null;
      if (!kept) {
        throw new ChannelError(404, `${link.link} cannot be read: ${why}, and no copy was kept when it was sent${link.size && link.size > MESSAGE_LINK_COPY_MAX_BYTES ? ' (too large)' : ''}.`);
      }
      return {
        source: 'copy',
        name: link.name,
        mime: kept.attachment.mime,
        kind: channelAttachmentKind(kept.attachment),
        size: kept.bytes.length,
        bytes: kept.bytes,
        link: link.link,
        workspaceId: link.workspaceId,
        note: `The copy from when it was sent (${message.createdAt}): ${why}.`,
      };
    };
    if (link.folder) {
      throw new ChannelError(400, `${link.link} is a folder: list it with list_files (it takes the link as its path).`);
    }
    const readLinked = this.deps.readLinkedFile;
    if (!readLinked || !link.workspaceId) return copy(link.unavailable ? `its sender could not read it (${link.unavailable})` : 'linked files cannot be opened here');
    const readableByReader = reader.kind === 'chat' ? await this.deps.readableWorkspaces?.(reader).catch(() => null) : null;
    if (reader.kind === 'chat' && !readableByReader?.has(link.workspaceId)) {
      return copy(`you have no access to ${link.workspaceName ?? link.workspaceId}`);
    }
    let live: WorkspaceFileRead;
    try {
      live = await readLinked(reader, link.link, maxBytes);
    } catch (error) {
      return copy(`the live file cannot be read (${error instanceof Error ? error.message : String(error)})`);
    }
    if (!live.bytes) {
      return {
        source: 'live',
        name: live.name,
        mime: 'application/octet-stream',
        kind: 'file',
        size: live.size,
        bytes: null,
        link: link.link,
        workspaceId: live.workspaceId,
        note: `${live.size} bytes: too large to read here. Read it in parts with read_file (it takes the link as its path).`,
      };
    }
    const described = describeFileBytes(live.name, live.bytes);
    return {
      source: 'live',
      name: live.name,
      ...described,
      size: live.bytes.length,
      bytes: live.bytes,
      link: link.link,
      workspaceId: live.workspaceId,
      ...(link.sha256 ? { changedSinceSent: sha256Hex(live.bytes) !== link.sha256 } : {}),
    };
  }

  /**
   * A chat keeps a file of a message in one of its workspaces: an attachment, or a linked file as this chat reads it
   * (live, else the copy). By default under its own name in the chat's default workspace; never over a file unless
   * `overwrite`.
   */
  async saveMessageFile(
    actor: ChannelActor,
    channelId: string,
    messageId: string,
    ref: string,
    to: { path?: unknown; workspace?: unknown; overwrite?: unknown },
  ) {
    if (actor.kind !== 'chat') throw new ChannelError(403, 'the user saves files from the message in the Hub');
    const write = this.deps.writeChatFile;
    if (!write) throw new ChannelError(409, 'saving files is unavailable here');
    const file = await this.readMessageFile(actor, channelId, messageId, ref);
    if (!file.bytes) throw new ChannelError(400, `${file.name} is too large to save this way: ${file.note ?? ''} Use transfer_files from its workspace.`);
    const location = this.deps.resolveChats([actor.chatId]).get(actor.chatId);
    const chat = { droneId: location?.droneId ?? actor.droneId, chatName: location?.chatName ?? actor.chatName };
    const path = String(to.path ?? '').trim() || file.name;
    const workspace = typeof to.workspace === 'string' && to.workspace.trim() ? to.workspace.trim() : undefined;
    try {
      const saved = await write(chat, { path, ...(workspace ? { workspace } : {}) }, file.bytes, to.overwrite === true);
      return { saved, source: file.source, ...(file.changedSinceSent !== undefined ? { changedSinceSent: file.changedSinceSent } : {}) };
    } catch (error) {
      throw new ChannelError(400, error instanceof Error ? error.message : String(error));
    }
  }

  /** The kept copy of one linked file, for the Hub UI. */
  async readLinkCopy(actor: ChannelActor, channelId: string, messageId: string, index: number) {
    const channel = this.requireChannel(channelId);
    if (actor.kind === 'chat') {
      const member = this.requireMember(channel.id, actor);
      if (!member.canRead) throw new ChannelError(403, 'read access to this channel is turned off for this chat');
    }
    const message = this.repository.getMessage(channel.id, messageId);
    const link = message?.links[index];
    if (!link?.copy) throw new ChannelError(404, 'no copy of that linked file was kept');
    const found = await readChannelAttachment(channel.id, [link.copy], link.copy.fileName, this.deps.attachmentsRoot);
    if (!found) throw new ChannelError(404, 'the copy of that linked file is gone');
    return { ...found, kind: channelAttachmentKind(found.attachment) };
  }

  /** Each linked file now, for the user: whether it changed or went since it was sent, and who cannot open it. */
  async linkStates(actor: ChannelActor, channelId: string, messageId: string): Promise<ChannelLinkState[]> {
    if (actor.kind !== 'user') throw new ChannelError(403, 'only the user checks links this way; agents use read_message_file');
    const channel = this.requireChannel(channelId);
    const message = this.repository.getMessage(channel.id, messageId);
    if (!message) throw new ChannelError(404, 'that message is not in this channel');
    const authorChatId = message.author.kind === 'chat' ? message.author.chatId : null;
    const access = await this.linkAccess(channel.id, message, authorChatId);
    const readLinked = this.deps.readLinkedFile;
    const out: ChannelLinkState[] = [];
    for (const [index, link] of message.links.entries()) {
      const cannotOpen = access.find((item) => item.index === index)?.cannotOpen ?? [];
      if (!readLinked || !link.workspaceId) {
        out.push({ index, live: link.unavailable ? 'missing' : 'unknown', ...(link.unavailable ? { error: link.unavailable } : {}), cannotOpen });
        continue;
      }
      try {
        const live = await readLinked({ kind: 'user' }, link.link, MESSAGE_LINK_COPY_MAX_BYTES);
        const live_state: ChannelLinkState['live'] = !live.bytes || !link.sha256 ? 'unknown' : sha256Hex(live.bytes) === link.sha256 ? 'same' : 'changed';
        out.push({ index, live: live_state, cannotOpen });
      } catch (error) {
        out.push({ index, live: 'missing', error: error instanceof Error ? error.message : String(error), cannotOpen });
      }
    }
    return out;
  }

  /** The user gives a member chat Read on a linked file's workspace, so the link opens for it. */
  async grantLinkAccess(actor: ChannelActor, channelId: string, messageId: string, index: number, chatId: string) {
    if (actor.kind !== 'user') throw new ChannelError(403, 'only the user gives access this way; agents use grant_workspace_access');
    const grant = this.deps.grantWorkspaceRead;
    if (!grant) throw new ChannelError(409, 'giving access is unavailable here');
    const channel = this.requireChannel(channelId);
    const message = this.repository.getMessage(channel.id, messageId);
    const link = message?.links[index];
    if (!link?.workspaceId) throw new ChannelError(404, 'that linked file has no workspace to give access to');
    const member = this.repository.listMembers(channel.id).find((item) => item.chatId === String(chatId ?? ''));
    if (!member) throw new ChannelError(404, 'that chat is not a member of this channel');
    const location = this.deps.resolveChats([member.chatId]).get(member.chatId);
    if (!location) throw new ChannelError(409, 'that chat is in the trash or deleted');
    try {
      await grant({ droneId: location.droneId, chatName: location.chatName }, link.workspaceId);
    } catch (error) {
      throw new ChannelError(409, error instanceof Error ? error.message : String(error));
    }
    return { workspaceId: link.workspaceId, chatId: member.chatId, read: true };
  }

  /**
   * The user's message to an agent must be able to reach it: the agent's subscription is
   * restored if it is gone, and the message is refused, not stored unseen, if that fails.
   */
  private async requireAgentListening(channel: Channel): Promise<void> {
    const agent = this.repository.listMembers(channel.id)[0];
    if (!agent) throw new ChannelError(409, 'the agent of this conversation is gone');
    if (this.deps.subscriptions?.channelSubscriptions(channel.id).has(agent.chatId)) return;
    try {
      await this.setSubscription(channel.id, agent, 'mentions', USER_DIRECT_SUBSCRIPTION_EVENTS);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ChannelError(409, `your message cannot reach ${agent.chatName}: ${reason}`);
    }
  }

  private async setSubscription(
    channelId: string,
    member: ChannelMemberRecord,
    mode: ChannelSubscriptionMode,
    events?: readonly ('channel.direct_from_user' | 'channel.mention' | 'channel.message')[],
  ) {
    const subscriptions = this.deps.subscriptions;
    if (!subscriptions) throw new ChannelError(409, 'channel subscriptions are unavailable');
    const location = this.deps.resolveChats([member.chatId]).get(member.chatId);
    if (!location && mode !== 'none') throw new ChannelError(409, 'that chat is in the trash or deleted');
    try {
      await subscriptions.setChannelSubscription({
        subscriber: {
          chatId: member.chatId,
          droneId: location?.droneId ?? member.droneId,
          chatName: location?.chatName ?? member.chatName,
        },
        channelId,
        mode,
        ...(events ? { events } : {}),
      });
    } catch (error) {
      throw new ChannelError(409, error instanceof Error ? error.message : String(error));
    }
  }

  private messageEvents(
    channel: Channel,
    message: ChannelMessageRecord,
    replyTo: ChannelMessageRecord | null,
    handles: ReadonlyMap<string, string>,
    routing: ChannelEventRouting,
  ): ResourceEvent[] {
    const author = eventAuthor(message.author, handles);
    const authorLabel = author.kind === 'user' ? 'The user' : `@${author.handle}`;
    const direct = channel.kind === 'direct';
    const withUser = channel.directWithUser;
    const content = {
      channel: withUser
        ? { id: channel.id, kind: 'direct', with: USER_HANDLE, name: `@${USER_HANDLE}` }
        : direct
        ? { id: channel.id, kind: 'direct', name: [...handles.values()].map((handle) => `@${handle}`).join(' ↔ ') }
        : { id: channel.id, kind: 'room', name: channel.name, directMessages: channel.allowDirectMessages },
      message: {
        id: message.id,
        seq: message.seq,
        at: message.createdAt,
        author,
        text: message.text,
        replyTo: replyTo
          ? {
              id: replyTo.id,
              author: eventAuthor(replyTo.author, handles),
              text: preview(channelMessagePreviewText(replyTo), REPLY_PREVIEW_CHARS),
            }
          : null,
        mentions: message.mentions.map((mention) => `@${mention.handle}`),
        // Files sent with it: read each with read_message_file (this channel, this message id, its fileName).
        ...(message.attachments.length
          ? {
              attachments: message.attachments.map((attachment) => ({
                name: attachment.name,
                fileName: attachment.fileName,
                mime: attachment.mime,
                size: attachment.size,
                kind: channelAttachmentKind(attachment),
              })),
            }
          : {}),
        // Workspace files its text links to: read_message_file gives the live file when you may read its workspace,
        // else the copy kept when it was sent.
        ...(message.links.length
          ? {
              links: message.links.map((link) => ({
                link: link.link,
                name: link.name,
                ...(link.workspaceName ? { workspace: link.workspaceName } : {}),
                copyKept: Boolean(link.copy),
              })),
            }
          : {}),
      },
      routing,
    };
    const base = {
      provider: 'drone-hub' as const,
      resourceType: 'channel' as const,
      resourceId: channel.id,
      parentResourceId: null,
      occurredAt: message.createdAt,
      providerContent: content,
    };
    const events: ResourceEvent[] = [
      {
        ...base,
        id: `${message.id}:message`,
        providerEventId: `channel:${message.id}:message`,
        eventType: 'channel.message',
        summary: direct ? `${authorLabel} wrote in a direct message.` : `${authorLabel} posted in #${channel.name}.`,
      },
    ];
    if (withUser) {
      // The user's direct message has its own event type, so it can be delivered ASAP.
      if (message.author.kind === 'user' && routing.mentionedChatIds.length) {
        events.push({
          ...base,
          id: directEventId(message.id),
          providerEventId: `channel:${message.id}:direct`,
          eventType: 'channel.direct_from_user',
          summary: 'The user sent you a direct message.',
        });
      }
    } else if (routing.mentionedChatIds.length) {
      events.push({
        ...base,
        id: `${message.id}:mention`,
        providerEventId: `channel:${message.id}:mention`,
        eventType: 'channel.mention',
        summary: direct
          ? author.kind === 'user'
            ? 'The user wrote in your direct messages.'
            : `${authorLabel} sent you a direct message.`
          : `${authorLabel} mentioned you or replied to your message in #${channel.name}.`,
      });
    }
    return events;
  }

  private memberHandles(members: readonly ChannelMemberRecord[]): Map<string, string> {
    const locations = this.deps.resolveChats(members.map((member) => member.chatId));
    return channelMemberHandles(
      members.map((member) => {
        const location = locations.get(member.chatId);
        return {
          chatId: member.chatId,
          droneName: location?.droneName || member.droneName,
          chatName: location?.chatName ?? member.chatName,
        };
      }),
    );
  }

  private memberViews(channelId: string): ChannelMemberView[] {
    const members = this.repository.listMembers(channelId);
    const locations = this.deps.resolveChats(members.map((member) => member.chatId));
    const stale = [...locations.values()].filter((location) => {
      const member = members.find((item) => item.chatId === location.chatId);
      return (
        member &&
        (member.droneId !== location.droneId ||
          member.chatName !== location.chatName ||
          (location.droneName && member.droneName !== location.droneName))
      );
    });
    if (stale.length) void this.repository.refreshMemberLocations(stale).catch(() => {});
    const handles = this.memberHandles(members);
    const subscriptions = this.deps.subscriptions?.channelSubscriptions(channelId) ?? new Map<string, ResourceSubscription>();
    return members.map((member) => {
      const location = locations.get(member.chatId);
      const subscription = subscriptions.get(member.chatId);
      const adder = member.addedByChatId ? members.find((item) => item.chatId === member.addedByChatId) : undefined;
      return {
        chatId: member.chatId,
        handle: handles.get(member.chatId)!,
        droneId: location?.droneId ?? member.droneId,
        droneName: location?.droneName || member.droneName,
        chatName: location?.chatName ?? member.chatName,
        available: Boolean(location),
        canRead: member.canRead,
        canSend: member.canSend,
        subscription: channelSubscriptionModeFromEvents(subscription?.events),
        subscriptionPaused: subscription?.status === 'paused',
        addedBy: member.addedByChatId
          ? {
              kind: 'chat' as const,
              chatId: member.addedByChatId,
              label: adder ? `@${handles.get(adder.chatId)}` : 'a chat that has left',
            }
          : { kind: 'user' as const },
        addedAt: member.addedAt,
      };
    });
  }

  private messageViews(channelId: string, messages: readonly ChannelMessageRecord[]): ChannelMessageView[] {
    const replyIds = [...new Set(messages.flatMap((message) => (message.replyToId ? [message.replyToId] : [])))];
    const loaded = new Map(messages.map((message) => [message.id, message]));
    const missing = replyIds.filter((id) => !loaded.has(id));
    for (const [id, message] of this.repository.getMessages(channelId, missing)) loaded.set(id, message);
    const members = this.repository.listMembers(channelId);
    const handles = this.memberHandles(members);
    const authorChatIds = [...new Set([...loaded.values()].flatMap((message) => (message.author.kind === 'chat' ? [message.author.chatId] : [])))];
    const locations = this.deps.resolveChats(authorChatIds);
    const authorView = (author: ChannelMessageAuthor): ChannelAuthorView => {
      if (author.kind === 'user') return { kind: 'user', handle: USER_HANDLE };
      const location = locations.get(author.chatId);
      return {
        kind: 'chat',
        chatId: author.chatId,
        droneId: location?.droneId ?? author.droneId,
        droneName: location?.droneName || author.droneName || author.droneId,
        chatName: location?.chatName ?? author.chatName,
        handle: handles.get(author.chatId) ?? null,
      };
    };
    const channel = this.repository.getChannel(channelId);
    const deliveries = channel?.directWithUser
      ? this.deps.deliveryStates?.(
          messages.filter((message) => message.author.kind === 'user').map((message) => directEventId(message.id)),
        )
      : undefined;
    return messages.map((message) => {
      const reply = message.replyToId ? loaded.get(message.replyToId) : undefined;
      const delivery = deliveries?.get(directEventId(message.id))?.state;
      return {
        id: message.id,
        seq: message.seq,
        createdAt: message.createdAt,
        author: authorView(message.author),
        text: message.text,
        replyTo: reply ? { id: reply.id, author: authorView(reply.author), text: preview(channelMessagePreviewText(reply), REPLY_PREVIEW_CHARS) } : null,
        mentions: message.mentions,
        mentionsUser: message.mentionsUser,
        ...(message.viaChat ? { viaChat: true } : {}),
        ...(delivery ? { delivery } : {}),
        ...(message.attachments.length ? { attachments: attachmentViews(channelId, message) } : {}),
        ...(message.links.length ? { links: linkViews(channelId, message) } : {}),
      };
    });
  }

  private explicitMentions(
    raw: unknown,
    handles: ReadonlyMap<string, string>,
    members: readonly ChannelMemberRecord[],
  ): ChannelMessageMention[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new ChannelError(400, 'mentions must be a list of member handles');
    const byHandle = new Map([...handles].map(([chatId, handle]) => [handle.toLowerCase(), chatId]));
    const memberIds = new Set(members.map((member) => member.chatId));
    return raw.map((item) => {
      const value = String(item ?? '').trim().replace(/^@/, '');
      if (value.toLowerCase() === USER_HANDLE) return { kind: 'user' as const, handle: USER_HANDLE };
      const chatId = byHandle.get(value.toLowerCase()) ?? (memberIds.has(value) ? value : undefined);
      if (!chatId) throw new ChannelError(400, `not a member of this channel: ${String(item)}`);
      return { kind: 'chat' as const, chatId, handle: handles.get(chatId)! };
    });
  }

  private resolveChatRef(ref: ChannelChatRef): ChannelChatLocation | null {
    const chatId = String(ref?.chatId ?? '').trim();
    if (chatId) return this.deps.resolveChats([chatId]).get(chatId) ?? null;
    const drone = String(ref?.drone ?? '').trim();
    if (!drone) return null;
    const chatName = String(ref?.chat ?? '').trim() || 'default';
    const found = this.repository.findChat(drone, chatName);
    if (!found) return null;
    return this.deps.resolveChats([found.chatId]).get(found.chatId) ?? found;
  }

  /** A member named by chat ID, handle, or drone and chat name. */
  private memberChatId(channelId: string, ref: ChannelChatRef): string {
    const chatId = String(ref?.chatId ?? '').trim();
    const members = this.repository.listMembers(channelId);
    if (chatId) {
      if (members.some((member) => member.chatId === chatId)) return chatId;
      const handle = chatId.replace(/^@/, '').toLowerCase();
      for (const [id, value] of this.memberHandles(members)) if (value.toLowerCase() === handle) return id;
      throw new ChannelError(404, 'that chat is not a member of this channel');
    }
    // A qualified handle (`@drone/chat`) reads like a drone and chat name.
    const qualified = `${String(ref?.drone ?? '').replace(/^@/, '')}/${String(ref?.chat ?? '')}`.toLowerCase();
    for (const [id, value] of this.memberHandles(members)) if (value.toLowerCase() === qualified) return id;
    const location = this.resolveChatRef(ref);
    if (!location) throw new ChannelError(404, `chat not found: ${describeChatRef(ref)}`);
    return location.chatId;
  }

  private displayName(channel: Channel): string {
    return channel.kind === 'direct' ? this.directName(channel) : channel.name;
  }

  /** A direct channel's name: its two members' handles (one of them may be the user). */
  private directName(channel: Channel): string {
    const handles = [...this.memberHandles(this.repository.listMembers(channel.id)).values()].map((handle) => `@${handle}`);
    return (channel.directWithUser ? [`@${USER_HANDLE}`, ...handles] : handles).join(' ↔ ');
  }

  /** In a direct channel with the user, the user's messages keep reaching the agent whatever the mode. */
  private subscriptionEventsFor(channel: Channel, mode: ChannelSubscriptionMode) {
    if (!channel.directWithUser || mode === 'none') return undefined;
    return mode === 'all' ? [...USER_DIRECT_SUBSCRIPTION_EVENTS, 'channel.message' as const] : USER_DIRECT_SUBSCRIPTION_EVENTS;
  }

  /** The member of a direct channel that is not this chat. */
  private directOther(channelId: string, chatId: string) {
    const members = this.repository.listMembers(channelId);
    const other = members.find((member) => member.chatId !== chatId);
    if (!other) return null;
    const location = this.deps.resolveChats([other.chatId]).get(other.chatId);
    return {
      chatId: other.chatId,
      handle: this.memberHandles(members).get(other.chatId)!,
      droneName: location?.droneName || other.droneName,
      chatName: location?.chatName ?? other.chatName,
    };
  }

  private requireDirectPermission(chatId: string, otherChatId: string, otherHandle: string): void {
    if (this.repository.sharedDirectMessageRooms(chatId, otherChatId).length) return;
    throw new ChannelError(
      403,
      `you and @${otherHandle} do not share a channel that allows direct messages; write in a shared channel instead`,
    );
  }

  /**
   * Who a direct message is for: a chat ID, drone/chat, or an @handle, among the chats this
   * one may message and the ones it already has a conversation with.
   */
  private resolveDirectTarget(chatId: string, raw: unknown): ChannelChatLocation & { handle: string } {
    const value = String(raw ?? '').trim();
    if (!value) throw new ChannelError(400, 'to is required');
    const candidates: Array<{ chatId: string; handle: string; drone: string; chat: string }> = [
      ...this.directMessageContactsForChat(chatId),
    ];
    for (const { channel } of this.repository.membershipsForChat(chatId)) {
      if (channel.kind !== 'direct') continue;
      const other = this.directOther(channel.id, chatId);
      if (other && !candidates.some((item) => item.chatId === other.chatId)) {
        candidates.push({ chatId: other.chatId, handle: other.handle, drone: other.droneName, chat: other.chatName });
      }
    }
    const bare = value.replace(/^@/, '').toLowerCase();
    let match =
      candidates.find((item) => item.chatId === value) ??
      candidates.find((item) => item.handle.toLowerCase() === bare) ??
      candidates.find((item) => `${item.drone}/${item.chat}`.toLowerCase() === bare);
    if (!match && bare.includes('/')) {
      const found = this.repository.findChat(bare.slice(0, bare.indexOf('/')), value.replace(/^@/, '').slice(bare.indexOf('/') + 1));
      match = found ? candidates.find((item) => item.chatId === found.chatId) : undefined;
    }
    const location = match ? this.deps.resolveChats([match.chatId]).get(match.chatId) : undefined;
    if (!match || !location) {
      throw new ChannelError(404, `${value} is not someone you can message directly: list_channels shows directMessageContacts`);
    }
    return { ...location, handle: match.handle };
  }

  private requireRoom(channelId: string): Channel {
    const channel = this.requireChannel(channelId);
    if (channel.kind !== 'room') throw new ChannelError(400, 'direct messages always have the same two members');
    return channel;
  }

  private requireChannel(channelId: string): Channel {
    const channel = this.repository.getChannel(String(channelId ?? '').trim());
    if (!channel) throw new ChannelError(404, 'channel not found');
    return channel;
  }

  private requireMember(channelId: string, actor: Extract<ChannelActor, { kind: 'chat' }>): ChannelMemberRecord {
    const member = this.repository.getMember(channelId, actor.chatId);
    if (!member) throw new ChannelError(403, 'this chat is not a member of that channel');
    return member;
  }

  private requireUser(actor: ChannelActor, action: string): void {
    if (actor.kind !== 'user') throw new ChannelError(403, `only the user can ${action}`);
  }
}

/** The event a user's direct message to an agent produces; its delivery shows in the conversation. */
function directEventId(messageId: string): string {
  return `${messageId}:direct`;
}

function eventAuthor(author: ChannelMessageAuthor, handles: ReadonlyMap<string, string>) {
  if (author.kind === 'user') return { kind: 'user' as const, handle: USER_HANDLE };
  return {
    kind: 'chat' as const,
    handle: handles.get(author.chatId) ?? `${author.droneName}/${author.chatName}`,
    chatId: author.chatId,
    drone: author.droneName,
    chat: author.chatName,
  };
}

function mergeMentions(...lists: ChannelMessageMention[][]): ChannelMessageMention[] {
  const merged = new Map<string, ChannelMessageMention>();
  for (const mention of lists.flat()) {
    merged.set(mention.kind === 'user' ? 'user' : `chat:${mention.chatId}`, mention);
  }
  return [...merged.values()];
}

function preview(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function describeChatRef(ref: ChannelChatRef): string {
  if (ref?.chatId) return String(ref.chatId);
  return `${String(ref?.drone ?? '')}/${String(ref?.chat ?? 'default')}`;
}

function requireBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new ChannelError(400, `${name} must be true or false`);
  return value;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function optionalSeq(raw: unknown, name: string): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new ChannelError(400, `${name} must be a message sequence number`);
  return Math.floor(value);
}

function linkViews(channelId: string, message: ChannelMessageRecord): ChannelLinkView[] {
  return message.links.map((link, index) => ({
    index,
    link: link.link,
    name: link.name,
    workspaceId: link.workspaceId,
    workspaceName: link.workspaceName,
    path: link.path,
    size: link.size,
    copyUrl: link.copy
      ? `/api/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(message.id)}/links/${index}/copy`
      : null,
    ...(link.copy ? { copyKind: channelAttachmentKind(link.copy) } : {}),
    ...(link.unavailable ? { unavailable: link.unavailable } : {}),
    ...(link.folder ? { folder: true } : {}),
  }));
}

/** A link in a message: the link as written, its workspace and path, or its file name. */
function findLinkIndex(links: readonly ChannelMessageLink[], wanted: string): number {
  const exact = links.findIndex((link) => link.link === wanted);
  if (exact >= 0) return exact;
  const bare = wanted.replace(/#.*$/, '');
  const byLink = links.findIndex((link) => link.link.replace(/#.*$/, '') === bare);
  if (byLink >= 0) return byLink;
  const byPath = links.findIndex((link) => link.path === wanted);
  if (byPath >= 0) return byPath;
  const byName = links.filter((link) => link.name === wanted);
  return byName.length === 1 ? links.indexOf(byName[0]!) : -1;
}

/** What the sender should know about its links, in words: who gets the copy instead, and links it could not read. */
function linkNotes(links: readonly ChannelMessageLink[], access: readonly ChannelLinkAccess[], agent: boolean): string[] {
  const notes: string[] = [];
  for (const item of access) {
    const who = item.cannotOpen.map((member) => `@${member.handle}`).join(', ');
    notes.push(
      `${who} cannot open ${item.name} live (no access to workspace ${item.workspaceId}); they get the copy from when you sent it.` +
        (agent ? ` To let them open the live file, grant_workspace_access with that workspace (Read).` : ''),
    );
  }
  for (const link of links) {
    if (link.unavailable) {
      notes.push(`${link.link} could not be read${agent ? ' as you' : ''}: ${link.unavailable}. It stays a plain link with no copy.`);
    }
  }
  return notes;
}

function attachmentViews(channelId: string, message: ChannelMessageRecord): ChannelAttachmentView[] {
  return message.attachments.map((attachment) => ({
    name: attachment.name,
    fileName: attachment.fileName,
    mime: attachment.mime,
    size: attachment.size,
    kind: channelAttachmentKind(attachment),
    url: `/api/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(attachment.fileName)}`,
  }));
}
