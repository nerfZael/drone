import React from 'react';
import { ThingRelated } from '../topics/ThingRelated';
import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { UiActionMenu, UiButton, UiPaneState, UiPanelStatusStrip, UiToolbarButton } from '../../ui/components';
import { IconMore } from '../overview/icons';
import type { DroneSummary } from '../types';
import {
  addChannelMembers,
  createChannel,
  deleteChannel,
  deleteChannelMessage,
  loadOlderChannelMessages,
  markChannelRead,
  removeChannelMember,
  renameChannel,
  resumeDirectChannel,
  sendChannelMessage,
  setChannelDirectMessages,
  setChannelMuted,
  updateChannelMember,
  useChannelDetail,
  useChannelList,
  useChannelMessages,
  useRefreshChannels,
  type ChannelMember,
  type ChannelMessage,
  type ChannelSummary,
} from './channels-api';
import { markChannelBeingRead, messageChatInChannels, useChannelsUiStore, warnDirectMessageFailed } from './channels-ui-store';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import { ChannelAvatar, ChannelMessageList } from './ChannelMessageList';
import { ChannelComposer, channelDraftKey } from './ChannelComposer';
import { AddChatsPicker, ChannelMembersPanel } from './ChannelMembersPanel';
import { IconBell, IconBellOff, IconChevronRight, IconClose, IconHash, IconPause, IconList, IconPlusSmall, IconUsers } from './channel-icons';
import type { DroppedChat } from './use-chat-drop-target';
import { chatDisplayName, isChatWorking, sharedDroneName } from './channel-presentation';
import { subscribeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { topicsApi, useTopicsEnabled } from '../topics/topics-api';
import { chooseTopicFor } from '../topics/TopicChooser';
import { TopicChannelNewAgent } from '../topics/TopicChannelNewAgent';
import { openTopicPage } from '../topics/topic-page-store';
import { useCurrentTopic } from '../topics/topic-context-store';
import { topicMemberChatIds } from '@drone/hub-model';
import { MentionCount } from './MentionCount';
import { useActiveComposer } from '../chat/ActiveComposerContext';

type Props = {
  droneById: Readonly<Record<string, DroneSummary>>;
  onOpenChat: (droneId: string, chatName: string) => void;
  /**
   * Shows one Topic's channels only (its page's Channels tab): no direct messages, and New channel makes one of the
   * Topic's.
   */
  topicFilter?: {
    topicId: string;
    channelIds: ReadonlySet<string>;
    /** The Topic's agents: conversations between two of them show too, under Between agents. */
    memberChatIds?: ReadonlySet<string>;
    createChannel: (name: string) => Promise<{ id: string }>;
  } | null;
  /** A Channels window: while the workspace is in a Topic, it shows that Topic's channels, with a switch to all. */
  followCurrentTopic?: boolean;
};

type TopicScope = { topicName: string; topicOnly: boolean; setTopicOnly: (topicOnly: boolean) => void };

/** Rooms grouped under the Topics owning them, then the rest; one group with every room when no Topic owns any. */
function groupRoomsByTopic(
  rooms: ChannelSummary[],
  topics: ReadonlyArray<{ id: string; name: string; trashedAt?: string; defaultChannelId?: string }>,
  ownerByChannel: Readonly<Record<string, string>>,
): Array<{ topicId: string | null; name: string; rooms: ChannelSummary[] }> {
  const groups = topics
    .filter((topic) => !topic.trashedAt)
    .map((topic) => ({
      topicId: topic.id as string | null,
      name: topic.name,
      rooms: rooms
        .filter((room) => ownerByChannel[room.id] === topic.id)
        .sort((a, b) => Number(b.id === topic.defaultChannelId) - Number(a.id === topic.defaultChannelId)),
    }))
    .filter((group) => group.rooms.length > 0);
  const grouped = new Set(groups.flatMap((group) => group.rooms.map((room) => room.id)));
  // A trashed Topic's channels are in trash with it.
  const trashedTopicIds = new Set(topics.filter((topic) => topic.trashedAt).map((topic) => topic.id));
  const rest = rooms.filter((room) => !grouped.has(room.id) && !trashedTopicIds.has(ownerByChannel[room.id] ?? ''));
  if (groups.length === 0) return [{ topicId: null, name: '', rooms: rest }];
  return rest.length ? [...groups, { topicId: null, name: 'Other channels', rooms: rest }] : groups;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function useElementWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = React.useState(1000);
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const view = element.ownerDocument.defaultView ?? window;
    const observer = new view.ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 1000));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * Whether the user is looking at this pane: shown, in the focused window. Only then does
 * reading mark the channel read, so mentions that arrive while you work elsewhere stay unread.
 */
function useBeingRead(ref: React.RefObject<HTMLElement | null>): boolean {
  const [beingRead, setBeingRead] = React.useState(false);
  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const view = element.ownerDocument.defaultView ?? window;
    const update = () =>
      setBeingRead(
        element.ownerDocument.visibilityState === 'visible' && element.ownerDocument.hasFocus() && element.offsetWidth > 0,
      );
    update();
    const observer = new view.ResizeObserver(update);
    observer.observe(element);
    element.ownerDocument.addEventListener('visibilitychange', update);
    view.addEventListener('focus', update);
    view.addEventListener('blur', update);
    return () => {
      observer.disconnect();
      element.ownerDocument.removeEventListener('visibilitychange', update);
      view.removeEventListener('focus', update);
      view.removeEventListener('blur', update);
    };
  }, [ref]);
  return beingRead;
}

function NameInput({
  initial,
  placeholder,
  onSubmit,
  onCancel,
}: {
  initial: string;
  placeholder: string;
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = React.useState(initial);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submit = async () => {
    const name = value.trim();
    if (!name || busy) return;
    if (name === initial.trim()) return onCancel();
    setBusy(true);
    try {
      await onSubmit(name);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  return (
    <div className="px-2 py-px">
      <div className="flex items-center gap-2 rounded-[var(--radius-medium)] border border-[var(--accent-border)] bg-[var(--field-bg)] px-2">
        <IconHash className="h-4 w-4 shrink-0 text-[var(--muted)]" />
        <input
          autoFocus
          value={value}
          disabled={busy}
          maxLength={80}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => setValue(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onBlur={() => {
            if (!busy && !value.trim()) onCancel();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void submit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              onCancel();
            }
          }}
          className="h-[30px] min-w-0 flex-1 bg-transparent text-13 text-[var(--field-fg)] outline-none placeholder:text-[var(--field-placeholder)]"
        />
      </div>
      {error ? <div className="px-1 pt-0.5 text-10 text-[var(--red)]">{error}</div> : null}
    </div>
  );
}

function ChannelList({
  channels,
  selectedId,
  onSelect,
  creating,
  onStartCreate,
  onCreate,
  onCancelCreate,
  renamingId,
  onStartRename,
  onRename,
  onCancelRename,
  onDelete,
  droneById,
  onMessageChat,
  topicOnly = false,
  scope = null,
  onError,
}: {
  /** The current Topic's switch between its channels and all of them. */
  scope?: TopicScope | null;
  /** One Topic's channels only: no direct messages and no grouping. */
  topicOnly?: boolean;
  onError?: (message: string) => void;
  droneById: Props['droneById'];
  /** Opens your direct conversation with a chat. */
  onMessageChat: (droneId: string, chatName: string) => void;
  channels: ChannelSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  creating: boolean;
  onStartCreate: () => void;
  onCreate: (name: string) => Promise<void>;
  onCancelCreate: () => void;
  renamingId: string | null;
  onStartRename: (id: string) => void;
  onRename: (id: string, name: string) => Promise<void>;
  onCancelRename: () => void;
  onDelete: (channel: ChannelSummary) => void;
}) {
  const rooms = channels.filter((channel) => channel.kind !== 'direct');
  const topicsEnabled = useTopicsEnabled();
  const topics = useCanvasTopicsStore((state) => state.topics);
  const ownerByChannel = useCanvasTopicsStore((state) => state.owners.channels);
  React.useEffect(() => (topicsEnabled && !topicOnly ? subscribeCanvasTopics() : undefined), [topicsEnabled, topicOnly]);
  const roomGroups = topicsEnabled && !topicOnly ? groupRoomsByTopic(rooms, topics, ownerByChannel) : [{ topicId: null, name: '', rooms }];
  const [foldedTopics, setFoldedTopics] = React.useState<Record<string, boolean>>({});
  // Yours first, by latest message; agents' own conversations fold away below.
  const withYou = channels
    .filter((channel) => channel.kind === 'direct' && channel.directWithUser)
    .sort((a, b) => (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt));
  const direct = channels.filter((channel) => channel.kind === 'direct' && !channel.directWithUser);
  const directOpen = useChannelsUiStore((state) => state.directOpen);
  const setDirectOpen = useChannelsUiStore((state) => state.setDirectOpen);
  // The open conversation stays in the list while the section is folded.
  const shownDirect = directOpen ? direct : direct.filter((channel) => channel.id === selectedId);
  const directMentions = direct.reduce((total, channel) => total + channel.mentionCount, 0);
  return (
    <nav aria-label="Channels" className="flex min-h-0 w-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] pl-3.5 pr-2">
        {scope ? (
          <div className="flex min-w-0 items-center gap-0.5 rounded-[var(--radius-medium)] bg-[var(--surface-softest)] p-0.5 text-12" role="group" aria-label="Which channels">
            <button
              type="button"
              onClick={() => scope.setTopicOnly(true)}
              aria-pressed={scope.topicOnly}
              title={`The channels of ${scope.topicName}`}
              className={`min-w-0 truncate rounded-[calc(var(--radius-medium)-2px)] px-2 py-0.5 ${scope.topicOnly ? 'bg-[var(--selected)] text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'}`}
            >
              {scope.topicName}
            </button>
            <button
              type="button"
              onClick={() => scope.setTopicOnly(false)}
              aria-pressed={!scope.topicOnly}
              title="Every channel"
              className={`shrink-0 rounded-[calc(var(--radius-medium)-2px)] px-2 py-0.5 ${!scope.topicOnly ? 'bg-[var(--selected)] text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'}`}
            >
              All
            </button>
          </div>
        ) : (
          <span className="text-13 font-[var(--weight-semibold)] text-[var(--fg-strong)]">Channels</span>
        )}
        <button
          type="button"
          onClick={onStartCreate}
          className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-medium)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
          title="New channel"
          aria-label="New channel"
        >
          <IconPlusSmall className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-px overflow-y-auto py-2">
        {roomGroups.map((group) => {
          const folded = group.topicId ? foldedTopics[group.topicId] === true : false;
          const shownRooms = folded ? group.rooms.filter((channel) => channel.id === selectedId) : group.rooms;
          const mentions = group.rooms.reduce((total, channel) => total + channel.mentionCount, 0);
          return (
            <div key={group.topicId ?? 'other'} className={group.name ? 'pt-1' : ''}>
              {group.name ? (
                <div className="mx-2 flex h-7 items-center gap-1 pl-1.5 pr-2">
                  {group.topicId ? (
                    <button
                      type="button"
                      onClick={() => setFoldedTopics((current) => ({ ...current, [group.topicId!]: !folded }))}
                      aria-expanded={!folded}
                      aria-label={folded ? `Show ${group.name}'s channels` : `Hide ${group.name}'s channels`}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--hover)]"
                    >
                      <IconChevronRight className={`h-3 w-3 transition-transform ${folded ? '' : 'rotate-90'}`} />
                    </button>
                  ) : null}
                  {group.topicId ? (
                    <button
                      type="button"
                      onClick={() => openTopicPage(group.topicId!)}
                      className="min-w-0 flex-1 truncate text-left text-11 font-[var(--weight-semibold)] text-[var(--muted)] hover:text-[var(--fg-secondary)]"
                      title={`Open the topic ${group.name}`}
                    >
                      {group.name}
                    </button>
                  ) : (
                    <span className="min-w-0 flex-1 truncate pl-1 text-11 font-[var(--weight-semibold)] text-[var(--muted)]">{group.name}</span>
                  )}
                  {folded && mentions > 0 ? (
                    <MentionCount count={mentions} />
                  ) : null}
                </div>
              ) : null}
              {shownRooms.map((channel) =>
          renamingId === channel.id ? (
            <NameInput
              key={channel.id}
              initial={channel.name}
              placeholder="Channel name"
              onSubmit={(name) => onRename(channel.id, name)}
              onCancel={onCancelRename}
            />
          ) : (
            <div
              key={channel.id}
              className={`group mx-2 flex min-w-0 items-center rounded-[var(--radius-medium)] ${
                channel.id === selectedId ? 'bg-[var(--selected,var(--accent-subtle))]' : 'hover:bg-[var(--hover)]'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(channel.id)}
                onDoubleClick={() => onStartRename(channel.id)}
                aria-current={channel.id === selectedId ? 'page' : undefined}
                className={`flex h-8 min-w-0 flex-1 items-center gap-2 pl-2 text-left text-13 ${
                  channel.id === selectedId
                    ? 'font-[var(--weight-medium)] text-[var(--fg-strong)]'
                    : channel.unreadCount > 0
                      ? 'font-[var(--weight-semibold)] text-[var(--fg-strong)]'
                      : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                }`}
                title={`#${channel.name} · ${channel.memberCount} member chat${channel.memberCount === 1 ? '' : 's'}`}
              >
                <IconHash className={`h-4 w-4 shrink-0 ${channel.id === selectedId ? 'text-[var(--accent)]' : 'text-[var(--muted-dim)]'}`} />
                <span className="min-w-0 flex-1 truncate">{channel.name}</span>
                {channel.mentionCount > 0 ? (
                  <MentionCount count={channel.mentionCount} className="mr-1" />
                ) : channel.unreadCount > 0 && channel.id !== selectedId ? (
                   <span className="mr-2 h-2 w-2 shrink-0 rounded-full bg-[var(--fg-strong)]" title={`${channel.unreadCount} unread`} />
                ) : null}
              </button>
              <div className="shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                <UiActionMenu
                  label={`Channel options for #${channel.name}`}
                  icon={<IconMore className="h-3.5 w-3.5" />}
                  size="xsmall"
                  entries={[
                    { id: 'rename', label: 'Rename channel' },
                    ...(topicsEnabled
                      ? [
                        { id: 'move-to-topic', label: ownerByChannel[channel.id] ? 'Move to another topic…' : 'Move to topic…' },
                        ...(ownerByChannel[channel.id] ? [] : [{ id: 'make-topic', label: 'Make topic from channel' }]),
                      ]
                      : []),
                    { kind: 'separator', id: 'separator' },
                    { id: 'delete', label: 'Delete channel', tone: 'danger' },
                  ]}
                  onSelect={(id) => {
                    if (id === 'rename') onStartRename(channel.id);
                    else if (id === 'move-to-topic') chooseTopicFor({ kind: 'channel', channelId: channel.id, label: channel.name });
                    else if (id === 'make-topic') {
                      void topicsApi.create({ name: channel.name, fromChannelId: channel.id })
                        .then((topic) => openTopicPage(topic.id))
                        .catch((cause) => onError?.(errorText(cause)));
                    } else onDelete(channel);
                  }}
                  className="[&_button]:!border-transparent [&_button]:!bg-transparent"
                />
              </div>
            </div>
          ),
              )}
            </div>
          );
        })}
        {creating ? <NameInput initial="" placeholder="New channel name" onSubmit={onCreate} onCancel={onCancelCreate} /> : null}
        {topicOnly ? null : (
        <div className="pt-4">
          <div className="mx-2 flex h-7 items-center gap-1 pl-2.5 pr-0.5">
            <span className="min-w-0 flex-1 truncate text-11 font-[var(--weight-semibold)] text-[var(--muted)]">Direct messages</span>
            <AddChatsPicker
              members={[]}
              droneById={droneById}
              onAdd={(chats) => chats[0] && onMessageChat(chats[0].droneId, chats[0].chatName)}
              closeOnPick
              align="start"
              trigger={{
                content: <IconPlusSmall className="h-3.5 w-3.5" />,
                title: 'Message an agent directly',
                className:
                  'inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-medium)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]',
              }}
            />
          </div>
          <div className="space-y-px">
            {withYou.map((channel) => (
              <UserDirectRow
                key={channel.id}
                channel={channel}
                selected={channel.id === selectedId}
                onSelect={() => onSelect(channel.id)}
                onDelete={() => onDelete(channel)}
              />
            ))}
          </div>
          {withYou.length === 0 ? (
            <p className="mx-2 px-2.5 py-1 text-11 leading-4 text-[var(--muted-dim)]">
              Talk to an agent here without its chat's other traffic. Agents can message you too.
            </p>
          ) : null}
        </div>
        )}
        {/* In a Topic: the conversations between two of its agents. */}
        {direct.length ? (
          <div className="pt-3">
            <button
              type="button"
              onClick={() => setDirectOpen(!directOpen)}
              aria-expanded={directOpen}
              className="mx-2 flex h-7 w-[calc(100%-1rem)] items-center gap-1 rounded-[var(--radius-medium)] pl-1.5 pr-2 text-left text-11 font-[var(--weight-semibold)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
              title="Private conversations between agents. They don't count as unread; you can read and write in them."
            >
              <IconChevronRight className={`h-3 w-3 shrink-0 transition-transform ${directOpen ? 'rotate-90' : ''}`} />
              <span className="min-w-0 flex-1 truncate">Between agents</span>
              {directMentions > 0 && !directOpen ? (
                <MentionCount count={directMentions} />
              ) : (
                <span className="tabular-nums font-[var(--weight-regular)] text-[var(--muted-dim)]">{direct.length}</span>
              )}
            </button>
            <div className="space-y-px pt-px">
              {shownDirect.map((channel) => (
                <DirectChannelRow
                  key={channel.id}
                  channel={channel}
                  selected={channel.id === selectedId}
                  onSelect={() => onSelect(channel.id)}
                  onDelete={() => onDelete(channel)}
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </nav>
  );
}

function UserDirectRow({
  channel,
  selected,
  onSelect,
  onDelete,
}: {
  channel: ChannelSummary;
  selected: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const member = channel.directMembers?.[0];
  const title = directTitle(channel);
  const unread = channel.unreadCount > 0 && !selected;
  return (
    <div
      className={`group mx-2 flex min-w-0 items-center rounded-[var(--radius-medium)] ${
        selected ? 'bg-[var(--selected,var(--accent-subtle))]' : 'hover:bg-[var(--hover)]'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? 'page' : undefined}
        className={`flex h-8 min-w-0 flex-1 items-center gap-2 pl-2 text-left text-13 ${
          selected
            ? 'font-[var(--weight-medium)] text-[var(--fg-strong)]'
            : unread && !channel.userMuted
              ? 'font-[var(--weight-semibold)] text-[var(--fg-strong)]'
              : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
        }`}
        title={`${title}${member ? ` · ${member.droneName}` : ''}${channel.userMuted ? ' · muted' : ''}`}
      >
        {member ? (
          <ChannelAvatar
            author={{ kind: 'chat', chatId: member.chatId, droneName: member.droneName, chatName: member.chatName }}
            size="tiny"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {channel.userMuted ? (
          <IconBellOff className="mr-2 h-3.5 w-3.5 shrink-0 text-[var(--muted-dim)]" />
        ) : channel.mentionCount > 0 && !selected ? (
          <MentionCount count={channel.mentionCount} at={false} title={`${channel.mentionCount} unread`} className="mr-1" />
        ) : null}
      </button>
      <div className="shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <UiActionMenu
          label={`Options for ${title}`}
          icon={<IconMore className="h-3.5 w-3.5" />}
          size="xsmall"
          entries={[{ id: 'delete', label: 'Delete conversation', tone: 'danger' }]}
          onSelect={onDelete}
          className="[&_button]:!border-transparent [&_button]:!bg-transparent"
        />
      </div>
    </div>
  );
}

/** Two agents' names, as a DM is shown: "alpha ↔ beta"; with you, just the agent's. */
export function directTitle(channel: ChannelSummary): string {
  const members = channel.directMembers ?? [];
  return members.length ? members.map((member) => chatDisplayName(member).name).join(' ↔ ') : channel.name;
}

function DirectAvatars({ channel, ring }: { channel: ChannelSummary; ring: string }) {
  return (
    <span className="flex shrink-0 items-center -space-x-1.5">
      {(channel.directMembers ?? []).map((member) => (
        <ChannelAvatar
          key={member.chatId}
          author={{ kind: 'chat', chatId: member.chatId, droneName: member.droneName, chatName: member.chatName }}
          size="tiny"
          ring={ring}
        />
      ))}
    </span>
  );
}

function DirectChannelRow({
  channel,
  selected,
  onSelect,
  onDelete,
}: {
  channel: ChannelSummary;
  selected: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const title = directTitle(channel);
  return (
    <div
      className={`group mx-2 flex min-w-0 items-center rounded-[var(--radius-medium)] ${
        selected ? 'bg-[var(--selected,var(--accent-subtle))]' : 'hover:bg-[var(--hover)]'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? 'page' : undefined}
        className={`flex min-h-10 min-w-0 flex-1 items-center gap-2 py-1 pl-2 text-left ${
          selected ? 'font-[var(--weight-medium)] text-[var(--fg-strong)]' : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
        }`}
        title={`${title} · ${channel.lastSeq} message${channel.lastSeq === 1 ? '' : 's'}${channel.directPaused ? ' · paused' : ''}`}
      >
        <span className="relative h-[26px] w-[26px] shrink-0">
          {(channel.directMembers ?? []).slice(0, 2).map((member, index) => (
            <span key={member.chatId} className={`absolute ${index === 0 ? 'left-0 top-0' : 'bottom-0 right-0'}`}>
              <ChannelAvatar
                author={{ kind: 'chat', chatId: member.chatId, droneName: member.droneName, chatName: member.chatName }}
                size="tiny"
                ring={selected ? 'var(--selected, var(--panel-alt))' : 'var(--panel-alt)'}
              />
            </span>
          ))}
        </span>
        <span className="min-w-0 flex-1 text-12 leading-4">
          {(channel.directMembers ?? []).map((member) => (
            <span key={member.chatId} className="block truncate">{chatDisplayName(member).name}</span>
          ))}
        </span>
        {channel.mentionCount > 0 ? (
          <MentionCount count={channel.mentionCount} className="mr-1" />
        ) : channel.directPaused ? (
          <span className="mr-2 shrink-0 text-[var(--yellow)]" title="Paused until you resume it">
            <IconPause className="h-3.5 w-3.5" />
          </span>
        ) : null}
      </button>
      <div className="shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <UiActionMenu
          label={`Options for ${title}`}
          icon={<IconMore className="h-3.5 w-3.5" />}
          size="xsmall"
          entries={[{ id: 'delete', label: 'Delete conversation', tone: 'danger' }]}
          onSelect={onDelete}
          className="[&_button]:!border-transparent [&_button]:!bg-transparent"
        />
      </div>
    </div>
  );
}

function DirectHeader({ channel, listToggle }: { channel: ChannelSummary; listToggle: React.ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] pl-2 pr-2.5">
      {listToggle}
      <span className="flex min-w-0 items-center gap-2 pl-1.5">
        <DirectAvatars channel={channel} ring="var(--chat-background)" />
        <span className="min-w-0 truncate text-14 font-[var(--weight-semibold)] text-[var(--fg-strong)]">{directTitle(channel)}</span>
      </span>
      <span aria-hidden="true" className="h-4 w-px shrink-0 bg-[var(--border-subtle)]" />
      <span className="min-w-0 truncate text-12 text-[var(--muted)]">Direct messages between two agents</span>
    </header>
  );
}

function UserDirectHeader({
  channel,
  listToggle,
  onOpenChat,
  onToggleMute,
}: {
  channel: ChannelSummary;
  listToggle: React.ReactNode;
  onOpenChat: Props['onOpenChat'];
  onToggleMute: () => void;
}) {
  const member = channel.directMembers?.[0];
  const display = member ? chatDisplayName(member) : null;
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] pl-2 pr-2.5">
      {listToggle}
      <span className="flex min-w-0 items-center gap-2 pl-1.5">
        {member ? (
          <ChannelAvatar
            author={{ kind: 'chat', chatId: member.chatId, droneName: member.droneName, chatName: member.chatName }}
            size="small"
          />
        ) : null}
        <span className="min-w-0 truncate text-14 font-[var(--weight-semibold)] text-[var(--fg-strong)]">{directTitle(channel)}</span>
      </span>
      {display?.drone ? (
        <>
          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-[var(--border-subtle)]" />
          <span className="min-w-0 truncate text-12 text-[var(--muted)]">{display.drone}</span>
        </>
      ) : null}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onToggleMute}
          aria-pressed={Boolean(channel.userMuted)}
          title={channel.userMuted ? 'Muted: no badge or notification. Click to unmute.' : 'Mute: no badge or notification'}
          aria-label={channel.userMuted ? 'Unmute conversation' : 'Mute conversation'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-medium)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
        >
          {channel.userMuted ? <IconBellOff className="h-4 w-4" /> : <IconBell className="h-4 w-4" />}
        </button>
        {member?.available ? (
          <UiButton size="small" variant="ghost" onClick={() => onOpenChat(member.droneId, member.chatName)}>
            Open chat
          </UiButton>
        ) : null}
      </div>
    </header>
  );
}

/** Where your newest message to an agent is: sending, waiting, delivered, being worked on, or failed. */
function DeliveryIcon({ state }: { state: 'sending' | 'waiting' | 'delivered' | 'working' | 'failed' }) {
  const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (state === 'failed') {
    return <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" {...stroke}><circle cx="8" cy="8" r="5.75" /><path d="M8 5v3.5M8 11h.01" /></svg>;
  }
  if (state === 'sending' || state === 'waiting') {
    return <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" {...stroke}><circle cx="8" cy="8" r="5.75" /><path d="M8 5v3.25l2 1.25" /></svg>;
  }
  if (state === 'working') {
    // Two ticks: it has the message, and is on it.
    return <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" {...stroke}><path d="m1.75 8.5 2.75 2.75 5.5-6" /><path d="m7.75 11.25 5.5-6" /></svg>;
  }
  return <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" {...stroke}><path d="m3.5 8.5 3 3 6-6.5" /></svg>;
}

/** Beside your newest message's time: an icon for where it is, the words on hover (and spelled out when it failed). */
function DeliveryStatus({ message, agentName, working }: { message: ChannelMessage; agentName: string; working: boolean }) {
  if (message.author.kind !== 'user' || !message.delivery) return null;
  const state = message.delivery === 'failed'
    ? 'failed'
    : message.delivery === 'delivered'
      ? working ? 'working' : 'delivered'
      : working ? 'waiting' : 'sending';
  const text = {
    failed: `Couldn't deliver to ${agentName}. Try again, or write in its chat.`,
    working: `${agentName} has it and is working`,
    delivered: `Delivered to ${agentName}`,
    waiting: `Waiting: ${agentName} is busy and gets it when it can`,
    sending: 'Sending…',
  }[state];
  const tone = { failed: 'text-[var(--red)]', working: 'text-[var(--accent)]', delivered: 'text-[var(--muted)]', waiting: 'text-[var(--yellow)]', sending: 'text-[var(--muted-dim)]' }[state];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 self-center text-11 ${tone}`} title={text} role="status" aria-label={text}>
      <DeliveryIcon state={state} />
      {state === 'failed' ? <span>Not delivered</span> : null}
    </span>
  );
}

function DirectPausedBar({ channel, onResume }: { channel: ChannelSummary; onResume: () => void }) {
  return (
    <div className="mx-4 mb-2 flex items-center gap-3 rounded-[var(--radius-medium)] border border-[color-mix(in_srgb,var(--yellow)_35%,transparent)] bg-[color-mix(in_srgb,var(--yellow)_8%,transparent)] px-3 py-2 text-12 text-[var(--fg-secondary)]">
      <span className="min-w-0 flex-1">
        Paused after {channel.directRunLength} messages without you. An agent that writes here now is told to post a summary
        in a channel they share instead. Resume to let them carry on, or write here.
      </span>
      <UiButton size="small" variant="secondary" onClick={onResume}>
        Resume
      </UiButton>
    </div>
  );
}

function ChannelHeader({
  channel,
  members,
  messages,
  workingChatIds,
  membersOpen,
  onToggleMembers,
  listToggle,
  onRename,
  compact = false,
}: {
  channel: ChannelSummary;
  members: ChannelMember[];
  messages: ChannelMessage[];
  workingChatIds: ReadonlySet<string>;
  membersOpen: boolean;
  onToggleMembers: () => void;
  listToggle: React.ReactNode;
  onRename?: () => void;
  /** Chat width (a channel in the chat's place): the name may shrink, the rest goes to icons. */
  compact?: boolean;
}) {
  const sharedDrone = sharedDroneName(members, messages);
  const droneCount = new Set(members.map((member) => member.droneId)).size;
  const working = members.filter((member) => workingChatIds.has(member.chatId));
  // Working chats first, so the stack shows who is busy.
  const stack = [...working, ...members.filter((member) => !workingChatIds.has(member.chatId))].slice(0, 4);
  const context = sharedDrone ?? (droneCount > 1 ? `${droneCount} drones` : null);
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] pl-2 pr-2.5">
      {listToggle}
      <button
        type="button"
        className={`flex min-w-0 items-center gap-1.5 rounded-[var(--radius-medium)] py-1 pl-1.5 pr-2 text-left hover:bg-[var(--hover)] ${compact ? '' : 'shrink-0'}`}
        onDoubleClick={onRename}
        title={onRename ? 'Double-click to rename' : `#${channel.name}`}
      >
        <IconHash className="h-[18px] w-[18px] shrink-0 text-[var(--muted)]" />
        <span className="min-w-0 truncate text-14 font-[var(--weight-semibold)] text-[var(--fg-strong)]">{channel.name}</span>
      </button>
      {!compact && (context || working.length) ? (
        <div className="flex min-w-0 items-center gap-2 text-12 text-[var(--muted)]">
          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-[var(--border-subtle)]" />
          {context ? <span className="min-w-0 truncate" title={sharedDrone ? `Every member chat is on ${sharedDrone}` : undefined}>{context}</span> : null}
          {working.length ? (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 text-[var(--green)]"
              title={working.map((member) => chatDisplayName(member).name).join(', ')}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--green)]" />
              {working.length} working
            </span>
          ) : null}
        </div>
      ) : null}
      <span className="min-w-0 flex-1" aria-hidden="true" />
      <TopicChannelNewAgent channelId={channel.id} channelName={channel.name} compact={compact} />
      {channel.kind !== 'direct' ? <ThingRelated kind="channel" id={channel.id} /> : null}
      <button
        type="button"
        onClick={onToggleMembers}
        aria-pressed={membersOpen}
        title={membersOpen ? 'Hide members' : 'Show members'}
        className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-full pl-1 pr-2.5 text-12 tabular-nums ${
          membersOpen ? 'bg-[var(--selected)] text-[var(--fg)]' : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]'
        }`}
      >
        {stack.length && !compact ? (
          <span className="flex items-center -space-x-1.5">
            {stack.map((member) => (
              <ChannelAvatar
                key={member.chatId}
                author={{ kind: 'chat', chatId: member.chatId, droneName: member.droneName, chatName: member.chatName }}
                size="small"
                working={workingChatIds.has(member.chatId)}
                ring="var(--chat-background)"
              />
            ))}
          </span>
        ) : (
          <IconUsers className="ml-1.5 h-4 w-4" />
        )}
        {members.length + 1}
      </button>
    </header>
  );
}

function ChannelView({
  channel,
  droneById,
  onOpenChat,
  membersOpen,
  membersOverlay,
  onToggleMembers,
  onCloseMembers,
  listToggle,
  onRename,
  onMessageChat,
}: {
  channel: ChannelSummary;
  droneById: Props['droneById'];
  onOpenChat: Props['onOpenChat'];
  membersOpen: boolean;
  membersOverlay: boolean;
  onToggleMembers: () => void;
  onCloseMembers: () => void;
  listToggle: React.ReactNode;
  onRename?: () => void;
  /** Your messages with an author; by default they open in the Channels window. */
  onMessageChat?: (droneId: string, chatName: string, chatId: string) => void;
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const refresh = useRefreshChannels();
  const viewWidth = useElementWidth(rootRef);
  const detail = useChannelDetail(channel.id);
  const latest = useChannelMessages(channel.id);
  const [older, setOlder] = React.useState<{ messages: ChannelMessage[]; hasMore: boolean } | null>(null);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const loadingOlderRef = React.useRef(false);
  const [replyTo, setReplyTo] = React.useState<ChannelMessage | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  // Messages deleted here leave at once, from the newest page and from older ones alike.
  const [deletedIds, setDeletedIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const confirmDelete = useAppConfirmDialog();
  const [busyChatIds, setBusyChatIds] = React.useState<ReadonlySet<string>>(new Set());
  // Where "New" goes: fixed when the channel opens, so reading does not move it.
  const [firstUnreadSeq, setFirstUnreadSeq] = React.useState<number | null>(() =>
    channel.lastSeq > channel.userLastReadSeq ? channel.userLastReadSeq + 1 : null,
  );
  const beingRead = useBeingRead(rootRef);
  const direct = channel.kind === 'direct';
  const withUser = Boolean(channel.directWithUser);
  const label = direct ? directTitle(channel) : `#${channel.name}`;
  const members = detail.data?.members ?? NO_MEMBERS;
  const workingChatIds = React.useMemo(
    () => new Set(members.filter((member) => member.available && isChatWorking(droneById[member.droneId], member.chatName)).map((member) => member.chatId)),
    [droneById, members],
  );

  // Older pages count only while they still meet the newest page; a burst of more new messages
  // than one page would leave a gap, so the list then starts again from the newest page.
  const latestFirstSeq = latest.data?.messages[0]?.seq;
  const olderLastSeq = older?.messages[older.messages.length - 1]?.seq;
  const olderJoins = Boolean(older) && (latestFirstSeq === undefined || olderLastSeq === undefined || latestFirstSeq <= olderLastSeq + 1);
  React.useEffect(() => {
    if (older && !olderJoins) setOlder(null);
  }, [older, olderJoins]);
  const shownOlder = olderJoins ? older : null;
  const messages = React.useMemo(() => {
    const byId = new Map<string, ChannelMessage>();
    for (const message of shownOlder?.messages ?? []) byId.set(message.id, message);
    for (const message of latest.data?.messages ?? []) byId.set(message.id, message);
    for (const id of deletedIds) byId.delete(id);
    return [...byId.values()].sort((a, b) => a.seq - b.seq);
  }, [deletedIds, latest.data, shownOlder]);
  const hasMore = shownOlder ? shownOlder.hasMore : Boolean(latest.data?.hasMore);
  const lastSeq = messages[messages.length - 1]?.seq ?? 0;

  React.useEffect(() => {
    if (!beingRead || !lastSeq || lastSeq <= channel.userLastReadSeq) return;
    void markChannelRead(channel.id, lastSeq).then(() => refresh()).catch(() => {});
  }, [beingRead, channel.id, channel.userLastReadSeq, lastSeq, refresh]);
  React.useEffect(() => (beingRead ? markChannelBeingRead(channel.id) : undefined), [beingRead, channel.id]);

  const loadOlder = React.useCallback(async () => {
    const first = messages[0];
    // Scroll events fire faster than state updates: the ref keeps it to one request.
    if (!first || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const page = await loadOlderChannelMessages(channel.id, first.seq);
      // Everything shown so far stays with the older pages, so they still meet the newest page as it moves on.
      setOlder({ messages: [...page.messages, ...messages], hasMore: page.hasMore });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [channel.id, messages]);

  const deleteMessage = React.useCallback(async (message: ChannelMessage) => {
    const ok = await confirmDelete({
      title: 'Delete this message?',
      message: 'It is deleted for everyone, with its attachments. Agents that already read it keep what they read.',
      confirmLabel: 'Delete message',
      destructive: true,
    });
    if (!ok) return;
    setDeletedIds((current) => new Set([...current, message.id]));
    setReplyTo((current) => (current?.id === message.id ? null : current));
    try {
      await deleteChannelMessage(channel.id, message.id);
    } catch (cause) {
      setDeletedIds((current) => new Set([...current].filter((id) => id !== message.id)));
      setError(errorText(cause));
    } finally {
      refresh(channel.id);
    }
  }, [channel.id, confirmDelete, refresh]);

  const run = async (chatIds: string[], work: () => Promise<unknown>) => {
    setError(null);
    setBusyChatIds((current) => new Set([...current, ...chatIds]));
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusyChatIds((current) => new Set([...current].filter((id) => !chatIds.includes(id))));
      refresh(channel.id);
    }
  };
  const addMembers = (chats: DroppedChat[]) => {
    if (!chats.length) return;
    void run([], async () => {
      const result = await addChannelMembers(channel.id, chats.map(({ droneId, chatName }) => ({ droneId, chatName })));
      if (result.subscriptionErrors?.length) {
        setError(`Added, but could not subscribe ${result.subscriptionErrors.length} chat(s) to mentions: ${result.subscriptionErrors[0]!.error}`);
      }
    });
  };
  const updateMember = (member: ChannelMember, input: Parameters<typeof updateChannelMember>[2]) =>
    void run([member.chatId], () => updateChannelMember(channel.id, member.chatId, input));
  const removeMember = (member: ChannelMember) =>
    void run([member.chatId], () => removeChannelMember(channel.id, member.chatId));
  const setAllowDirectMessages = (allow: boolean) => void run([], () => setChannelDirectMessages(channel.id, allow));

  const membersPanel = (
    <ChannelMembersPanel
      members={members}
      droneById={droneById}
      onAdd={addMembers}
      onRemove={removeMember}
      onUpdate={updateMember}
      onOpenChat={onOpenChat}
      busyChatIds={busyChatIds}
      workingChatIds={workingChatIds}
      allowDirectMessages={channel.allowDirectMessages}
      onSetAllowDirectMessages={setAllowDirectMessages}
    />
  );
  // Stable props, so the message list (memoized) does not re-render with every parent render,
  // which re-rendered every message's timestamp on each chat switch.
  const handleLoadOlder = React.useCallback(() => void loadOlder(), [loadOlder]);
  const openChatRef = React.useRef(onOpenChat);
  openChatRef.current = onOpenChat;
  const stableOpenChat = React.useCallback<typeof onOpenChat>((...args) => openChatRef.current(...args), []);
  const messageChatRef = React.useRef(onMessageChat);
  messageChatRef.current = onMessageChat;
  const stableMessageChat = React.useCallback((droneId: string, chatName: string, chatId: string) => {
    if (messageChatRef.current) messageChatRef.current(droneId, chatName, chatId);
    else void messageChatInChannels(droneId, chatName).catch(warnDirectMessageFailed);
  }, []);
  // The list hands over a new channel object on every refresh; the members only matter by value.
  const directMembersKey = JSON.stringify(channel.directMembers ?? []);
  const directMembers = React.useMemo(
    () => JSON.parse(directMembersKey) as NonNullable<ChannelSummary['directMembers']>,
    [directMembersKey],
  );
  const agent = withUser ? directMembers[0] : undefined;
  const agentName = agent ? chatDisplayName(agent).name : 'the agent';
  const directName = directMembers.map((member) => chatDisplayName(member).name).join(' ↔ ');
  const intro = React.useMemo(
    () =>
      withUser ? (
        <div className="px-5 pb-2 pt-8">
          {agent ? (
            <ChannelAvatar
              author={{ kind: 'chat', chatId: agent.chatId, droneName: agent.droneName, chatName: agent.chatName }}
              size="large"
            />
          ) : null}
          <div className="mt-3 text-[22px] font-[var(--weight-semibold)] leading-tight text-[var(--fg-strong)]">{agentName}</div>
          <p className="mt-1 max-w-[36rem] text-12 leading-relaxed text-[var(--muted)]">
            Just you and {agentName}, without the rest of its chat. It gets your messages as soon as it can take them and answers
            here; when it answers only in its chat, its reply is copied over.
          </p>
        </div>
      ) : direct ? (
        <div className="px-5 pb-2 pt-8">
          <span className="flex items-center -space-x-2">
            {directMembers.map((member) => (
              <ChannelAvatar
                key={member.chatId}
                author={{ kind: 'chat', chatId: member.chatId, droneName: member.droneName, chatName: member.chatName }}
                size="large"
                ring="var(--chat-background)"
              />
            ))}
          </span>
          <div className="mt-3 text-[22px] font-[var(--weight-semibold)] leading-tight text-[var(--fg-strong)]">{directName}</div>
          <p className="mt-1 max-w-[36rem] text-12 leading-relaxed text-[var(--muted)]">
            Their direct messages to each other. They can write here while they share a channel that allows direct
            messages, and they are asked to post decisions and results there. Anything you write here goes to both.
          </p>
        </div>
      ) : null,
    [agent, agentName, direct, directMembers, directName, withUser],
  );
  const emptyState = React.useMemo(() => direct ? intro : (
      <div className="px-4 pt-8">
        <div className="flex h-12 w-12 items-center justify-center rounded-[12px] bg-[var(--accent-subtle)] text-[var(--accent)]">
          <IconHash className="h-6 w-6" />
        </div>
        <div className="mt-3 text-[20px] font-[var(--weight-semibold)] text-[var(--fg-strong)]">Welcome to #{channel.name}</div>
        <p className="mt-1 max-w-[34rem] text-12 leading-relaxed text-[var(--muted)]">
          {members.length
            ? 'Member chats can read and post here through the DroneHub MCP server. @mention a chat to wake it; replying to its message works too.'
            : 'Add agent chats from the members panel, then @mention them to get their attention. They read and post here through the DroneHub MCP server.'}
        </p>
      </div>
  ), [channel.name, direct, intro, members.length]);
  // Memoized like the other list props, so the message list does not re-render with every parent render.
  const newest = messages[messages.length - 1];
  const agentWorking = Boolean(agent && workingChatIds.has(agent.chatId));
  const deliveryStatus = React.useMemo(
    () => (withUser && newest && newest.author.kind === 'user' && newest.delivery
      ? { messageId: newest.id, node: <DeliveryStatus message={newest} agentName={agentName} working={agentWorking} /> }
      : null),
    [agentName, agentWorking, newest, withUser],
  );
  const loadError = detail.error ?? latest.error;
  return (
    // The composer takes the chat shortcuts (Q records, S sends) anywhere in the channel.
    <div ref={rootRef} className="relative flex min-h-0 min-w-0 flex-1" data-composer-scope="channel">
      <section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--chat-background)]">
        {withUser ? (
          <UserDirectHeader
            channel={channel}
            listToggle={listToggle}
            onOpenChat={onOpenChat}
            onToggleMute={() => void run([], () => setChannelMuted(channel.id, !channel.userMuted))}
          />
        ) : direct ? <DirectHeader channel={channel} listToggle={listToggle} /> : <ChannelHeader
          channel={channel}
          members={members}
          messages={messages}
          workingChatIds={workingChatIds}
          membersOpen={membersOpen}
          onToggleMembers={onToggleMembers}
          listToggle={listToggle}
          onRename={onRename}
          compact={viewWidth > 0 && viewWidth < 560}
        />}
        {error || loadError ? (
          <UiPanelStatusStrip
            tone="danger"
            action={
              <UiToolbarButton size="xsmall" onClick={() => { setError(null); refresh(channel.id); }}>
                Dismiss
              </UiToolbarButton>
            }
          >
            {error ?? errorText(loadError)}
          </UiPanelStatusStrip>
        ) : null}
        {latest.isLoading ? (
          <UiPaneState kind="loading" title={`Loading ${label}…`} />
        ) : (
          <ChannelMessageList
            channelId={channel.id}
            droneById={droneById}
            channelName={channel.name}
            label={label}
            intro={intro}
            tintMentions={!withUser}
            messageStatus={deliveryStatus}
            channelCreatedAt={detail.data?.channel.createdAt ?? channel.createdAt}
            messages={messages}
            members={members}
            hasMore={hasMore}
            loadingOlder={loadingOlder}
            onLoadOlder={handleLoadOlder}
            firstUnreadSeq={firstUnreadSeq}
            onReply={setReplyTo}
            onDelete={deleteMessage}
            onOpenChat={stableOpenChat}
            onMessageChat={stableMessageChat}
            emptyState={emptyState}
          />
        )}
        {direct && channel.directPaused ? (
          <DirectPausedBar channel={channel} onResume={() => void run([], () => resumeDirectChannel(channel.id))} />
        ) : null}
        <ChannelComposer
          channelId={channel.id}
          label={direct ? (channel.directMembers ?? []).map((member) => chatDisplayName(member).name).join(' and ') : `#${channel.name}`}
          members={members.filter((member) => member.available)}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onSend={async (text, replyToId, attachments) => {
            await sendChannelMessage(channel.id, text, replyToId, attachments);
            setReplyTo(null);
            setFirstUnreadSeq(null);
            refresh(channel.id);
          }}
        />
      </section>
      {membersOpen && !direct ? (
        membersOverlay ? (
          <>
            {/* A click anywhere else, or Esc, puts the overlay away. */}
            <button type="button" aria-label="Hide members" tabIndex={-1} className="absolute inset-0 z-20 cursor-default" onClick={onCloseMembers} />
            <div
              className="absolute inset-y-0 right-0 z-20 flex w-[min(17rem,85%)] border-l border-[var(--border-subtle)] bg-[var(--panel)] shadow-[var(--shadow-dialog)]"
              onKeyDown={(event) => {
                if (event.key === 'Escape') onCloseMembers();
              }}
            >
              {membersPanel}
            </div>
          </>
        ) : (
          <div className="flex w-[15.5rem] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--panel-alt)]">{membersPanel}</div>
        )
      ) : null}
    </div>
  );
}

/**
 * Channels: chat rooms shared by the user and agent chats from any drone. The window
 * belongs to the Hub, not a drone, so switching drones leaves it as it is.
 */
const NO_MEMBERS: never[] = [];

/**
 * One channel where a chat shows (a Topic's channel opened from the sidebar), with the chat's reading width. Closing
 * it shows the chat again.
 */
export function ChannelSlotPane({ channelId, droneById, onOpenChat, onMessageChat, onClose, closeLabel = 'Close the channel and show the chat' }: {
  channelId: string;
  droneById: Props['droneById'];
  onOpenChat: Props['onOpenChat'];
  onMessageChat?: (droneId: string, chatName: string, chatId: string) => void;
  onClose: () => void;
  closeLabel?: string;
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const width = useElementWidth(rootRef);
  const list = useChannelList();
  const membersOpen = useChannelsUiStore((state) => state.membersOpen);
  const setMembersOpen = useChannelsUiStore((state) => state.setMembersOpen);
  const [membersOverlayOpen, setMembersOverlayOpen] = React.useState(false);
  const membersOverlay = width < 920;
  const channel = (list.data ?? []).find((item) => item.id === channelId) ?? null;
  // Opened in the chat's place, its composer takes Q, W, E, S and Tab at once, as the chat's did.
  const focusComposer = useActiveComposer().focusComposer;
  const shown = Boolean(channel);
  React.useEffect(() => {
    if (!shown) return;
    const frame = requestAnimationFrame(() => {
      const id = rootRef.current?.querySelector<HTMLElement>('[data-active-composer-id]')?.dataset.activeComposerId;
      if (id) focusComposer(id);
    });
    return () => cancelAnimationFrame(frame);
  }, [channelId, focusComposer, shown]);
  const close = (
    <button
      type="button"
      onClick={onClose}
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-medium)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
      title={closeLabel}
      aria-label={closeLabel}
    >
      <IconClose className="h-3.5 w-3.5" />
    </button>
  );
  return (
    <div ref={rootRef} className="dh-channels relative flex h-full min-h-0 w-full flex-1 flex-col bg-[var(--chat-background)]" data-channel-slot={channelId}>
      {channel ? (
        <ChannelView
          key={channel.id}
          channel={channel}
          droneById={droneById}
          onOpenChat={onOpenChat}
          membersOpen={membersOverlay ? membersOverlayOpen : membersOpen}
          membersOverlay={membersOverlay}
          onToggleMembers={() => (membersOverlay ? setMembersOverlayOpen((open) => !open) : setMembersOpen(!membersOpen))}
          onCloseMembers={() => (membersOverlay ? setMembersOverlayOpen(false) : setMembersOpen(false))}
          listToggle={close}
          onMessageChat={onMessageChat}
        />
      ) : list.isLoading ? (
        <UiPaneState kind="loading" title="Loading channel…" />
      ) : (
        <UiPaneState kind="empty" title="This channel no longer exists" action={<UiButton onClick={onClose}>Show the chat</UiButton>} />
      )}
    </div>
  );
}

export function ChannelsDock({ droneById, onOpenChat, topicFilter: givenTopicFilter = null, followCurrentTopic = false }: Props) {
  // A Channels window in a Topic shows the Topic's channels, unless switched to all.
  const topicsOn = useTopicsEnabled();
  React.useEffect(() => (followCurrentTopic && topicsOn ? subscribeCanvasTopics() : undefined), [followCurrentTopic, topicsOn]);
  const currentTopic = useCurrentTopic();
  const channelOwners = useCanvasTopicsStore((state) => state.owners.channels);
  const topicOnly = useChannelsUiStore((state) => state.topicOnly);
  const setTopicOnly = useChannelsUiStore((state) => state.setTopicOnly);
  const following = followCurrentTopic && !givenTopicFilter && currentTopic ? currentTopic : null;
  const followedFilter = React.useMemo(() => {
    if (!following || !topicOnly) return null;
    const channelIds = new Set(Object.entries(channelOwners).filter(([, topicId]) => topicId === following.id).map(([channelId]) => channelId));
    const memberChatIds = new Set(topicMemberChatIds(following));
    return { topicId: following.id, channelIds, memberChatIds, createChannel: (name: string) => topicsApi.createChannel(following.id, name) };
  }, [channelOwners, following, topicOnly]);
  const topicFilter = givenTopicFilter ?? followedFilter;
  const scope: TopicScope | null = following ? { topicName: following.name, topicOnly, setTopicOnly } : null;
  const rootRef = React.useRef<HTMLDivElement>(null);
  const width = useElementWidth(rootRef);
  const confirm = useAppConfirmDialog();
  const refresh = useRefreshChannels();
  const list = useChannelList();
  const selectedId = useChannelsUiStore((state) => state.selectedChannelId);
  const select = useChannelsUiStore((state) => state.select);
  const membersOpen = useChannelsUiStore((state) => state.membersOpen);
  const setMembersOpen = useChannelsUiStore((state) => state.setMembersOpen);
  const [creating, setCreating] = React.useState(false);
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [listOpen, setListOpen] = React.useState(false);
  // An overlay covers the messages, so it starts closed and stays a passing choice;
  // the remembered setting is for the docked panel only.
  const [membersOverlayOpen, setMembersOverlayOpen] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const compactList = width < 600;
  const membersOverlay = width < 920;
  const allChannels = list.data ?? [];
  const inTopic = React.useCallback((channel: ChannelSummary) => {
    if (!topicFilter) return true;
    if (topicFilter.channelIds.has(channel.id)) return true;
    const members = topicFilter.memberChatIds;
    return Boolean(members && channel.kind === 'direct' && !channel.directWithUser && channel.directMembers?.length
      && channel.directMembers.every((member) => members.has(member.chatId)));
  }, [topicFilter]);
  const channels = topicFilter ? allChannels.filter(inTopic) : allChannels;
  const selected = channels.find((channel) => channel.id === selectedId) ?? null;

  // A deleted or unknown selection falls back to the first channel.
  React.useEffect(() => {
    if (!list.data || selected) return;
    const shown = topicFilter ? list.data.filter(inTopic) : list.data;
    const first = (shown.find((channel) => channel.kind !== 'direct') ?? shown[0])?.id ?? null;
    if (first !== selectedId) select(first);
  }, [inTopic, list.data, select, selected, selectedId, topicFilter]);

  const create = async (name: string) => {
    const channel = topicFilter ? await topicFilter.createChannel(name) : await createChannel(name);
    setCreating(false);
    select(channel.id);
    setListOpen(false);
    refresh(channel.id);
  };
  const rename = async (id: string, name: string) => {
    await renameChannel(id, name);
    setRenamingId(null);
    refresh(id);
  };
  const remove = async (channel: ChannelSummary) => {
    const ok = await confirm(
      channel.directWithUser
        ? {
            title: `Delete your conversation with ${directTitle(channel)}?`,
            message: 'Its messages are deleted. You or the agent can start a new one at any time.',
            confirmLabel: 'Delete conversation',
            destructive: true,
          }
        : channel.kind === 'direct'
        ? {
            title: `Delete the conversation between ${directTitle(channel).replace(' ↔ ', ' and ')}?`,
            message: 'Its messages are deleted. The two chats can start a new one while they share a channel that allows direct messages.',
            confirmLabel: 'Delete conversation',
            destructive: true,
          }
        : {
            title: `Delete #${channel.name}?`,
            message: `Its messages are deleted and its ${channel.memberCount} member chat${channel.memberCount === 1 ? '' : 's'} stop receiving its messages.`,
            confirmLabel: 'Delete channel',
            destructive: true,
          },
    );
    if (!ok) return;
    try {
      await deleteChannel(channel.id);
      // Its unsent draft and editor mode go with it.
      const ui = useDroneHubUiStore.getState();
      ui.setChatInputDraft(channelDraftKey(channel.id), '');
      ui.setChatInputEditorMode(channelDraftKey(channel.id), false);
    } catch (cause) {
      setError(errorText(cause));
    }
    refresh();
  };

  const listPanel = (
    <ChannelList
      channels={channels}
      selectedId={selectedId}
      onSelect={(id) => {
        select(id);
        setListOpen(false);
      }}
      creating={creating}
      onStartCreate={() => {
        setCreating(true);
        setListOpen(true);
      }}
      onCreate={create}
      onCancelCreate={() => setCreating(false)}
      renamingId={renamingId}
      onStartRename={(id) => {
        setRenamingId(id);
        setListOpen(true);
      }}
      onRename={rename}
      onCancelRename={() => setRenamingId(null)}
      onDelete={(channel) => void remove(channel)}
      topicOnly={Boolean(topicFilter)}
      scope={scope}
      onError={setError}
      droneById={droneById}
      onMessageChat={(droneId, chatName) => {
        setListOpen(false);
        void messageChatInChannels(droneId, chatName).catch((cause) => setError(errorText(cause)));
      }}
    />
  );
  // Direct messages are agents talking to each other: only a mention of you counts.
  const unreadElsewhere = channels.some(
    (channel) =>
      channel.id !== selectedId &&
      (((channel.kind !== 'direct' || (channel.directWithUser && !channel.userMuted)) && channel.unreadCount > 0) ||
        channel.mentionCount > 0),
  );
  const listToggle = compactList ? (
    <button
      type="button"
      onClick={() => setListOpen((open) => !open)}
      className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-medium)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
      title={listOpen ? 'Hide channels' : 'Show channels'}
      aria-label={listOpen ? 'Hide channels' : 'Show channels'}
      aria-expanded={listOpen}
    >
      {listOpen ? <IconClose className="h-3.5 w-3.5" /> : <IconList className="h-3.5 w-3.5" />}
      {unreadElsewhere && !listOpen ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--red)]" /> : null}
    </button>
  ) : null;

  let content: React.ReactNode;
  if (list.isLoading) {
    content = <UiPaneState kind="loading" title="Loading channels…" />;
  } else if (list.error) {
    content = (
      <UiPaneState
        kind="error"
        title="Channels failed to load"
        description={errorText(list.error)}
        action={<UiToolbarButton onClick={() => refresh()}>Retry</UiToolbarButton>}
      />
    );
  } else if (!selected) {
    content = (
      <div className="flex min-h-0 flex-1 flex-col">
        {compactList ? <div className="flex h-12 shrink-0 items-center border-b border-[var(--border-subtle)] px-2">{listToggle}</div> : null}
        <UiPaneState
          kind="empty"
          icon={<IconHash className="h-6 w-6" />}
          title="No channels yet"
          description="Channels are chat rooms for you and your agent chats, across drones. Add chats as members and they can read, post, reply and @mention each other through the DroneHub MCP server."
          action={
            <UiButton
              variant="primary"
              onClick={() => {
                setCreating(true);
                setListOpen(true);
              }}
            >
              Create a channel
            </UiButton>
          }
        />
      </div>
    );
  } else {
    content = (
      <ChannelView
        key={selected.id}
        channel={selected}
        droneById={droneById}
        onOpenChat={onOpenChat}
        membersOpen={membersOverlay ? membersOverlayOpen : membersOpen}
        membersOverlay={membersOverlay}
        onToggleMembers={() => (membersOverlay ? setMembersOverlayOpen((open) => !open) : setMembersOpen(!membersOpen))}
        onCloseMembers={() => (membersOverlay ? setMembersOverlayOpen(false) : setMembersOpen(false))}
        listToggle={listToggle}
        onRename={() => {
          setRenamingId(selected.id);
          setListOpen(true);
        }}
      />
    );
  }

  return (
    <div ref={rootRef} className="dh-channels relative flex h-full min-h-0 w-full flex-col bg-[var(--panel)]" data-channels-dock="">
      {error ? (
        <UiPanelStatusStrip tone="danger" action={<UiToolbarButton size="xsmall" onClick={() => setError(null)}>Dismiss</UiToolbarButton>}>
          {error}
        </UiPanelStatusStrip>
      ) : null}
      <div className="relative flex min-h-0 flex-1">
        {!compactList ? (
          <div className="flex w-[12.5rem] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--panel-alt)]">{listPanel}</div>
        ) : listOpen || creating || renamingId ? (
          <>
            <button
              type="button"
              aria-label="Hide channels"
              tabIndex={-1}
              className="absolute inset-0 z-30 cursor-default"
              onClick={() => {
                setListOpen(false);
                setCreating(false);
                setRenamingId(null);
              }}
            />
            <div className="absolute inset-y-0 left-0 z-30 flex w-[min(15rem,85%)] border-r border-[var(--border-subtle)] bg-[var(--panel)] shadow-[var(--shadow-dialog)]">
              {listPanel}
            </div>
          </>
        ) : null}
        {content}
      </div>
    </div>
  );
}
