import React from 'react';
import { create } from 'zustand';
import { ownedBy, topicMemberChatIds, type CanvasTopic } from '@drone/hub-model';
import { IconContainer } from '../icons';
import { IconMonitor } from '../app/icons';
import { subscribeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useChannelList } from '../channels/channels-api';
import { useChannelsUiStore } from '../channels/channels-ui-store';
import { createCanvasChatNodeId } from '../app/app-config';
import { SidebarContextMenu, type SidebarContextMenuItem } from '../app/SidebarContextMenu';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import { SidebarItemStateIndicator, sidebarChatDisplayState, sidebarDroneStateLabel } from '../overview/DroneCard';
import {
  sidebarChatLabelClass,
  sidebarChatRowTone,
  sidebarChatStateClass,
  sidebarDensityClasses,
  sidebarFolderLabelClass,
} from '../sidebar/presentation';
import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { topicsApi, useTopicsEnabled } from './topics-api';
import { closeTopicPage, isPlainF2, openTopicPage, useTopicPageStore } from './topic-page-store';
import { findChatById, useTopicsContext } from './TopicsContext';
import { renameTopic, deleteTopic } from './topic-actions';
import { startAgentInTopic } from './TopicNewAgent';
import { TopicDropTarget } from './TopicDropTarget';
import { IconLinked, IconTopic } from './TopicChip';
import { IconHash } from '../channels/channel-icons';
import { MentionCount } from '../channels/MentionCount';
import { setCurrentTopic, showInMainPane, useMainPaneView } from './topic-context-store';
import { openAgent } from './agent-open';
import { findUserDirectChannel } from './ChannelInChatSlot';
import { agentConversationsAmong } from './agent-conversations';
import { directTitle } from '../channels/ChannelsDock';

const FOLDED_KEY = 'drone-hub:topics:folded';
const SECTION_FOLDED_KEY = 'drone-hub:topics:section-folded';
const BETWEEN_OPEN_KEY = 'drone-hub:topics:between-agents-open';

function readBetweenOpen(): Record<string, boolean> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(BETWEEN_OPEN_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function readSectionFolded(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(SECTION_FOLDED_KEY) === '1';
  } catch {
    return false;
  }
}

function readFolded(): Record<string, boolean> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(FOLDED_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function IconMessage() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
      <path d="M2.75 4.25a1.5 1.5 0 0 1 1.5-1.5h7.5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-2.75 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5v-5Z" />
    </svg>
  );
}

function IconPlus() {
  return (
    <svg viewBox="0 0 12 12" fill="none" className="h-3 w-3" aria-hidden="true">
      <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function IconChevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 12 12" fill="none" className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true">
      <path d="m4 2.5 3.5 3.5L4 9.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Where a chat runs: this computer, or a container. */
export function RuntimeIcon({ runtime, className = 'h-3 w-3' }: { runtime: 'host' | 'container' | undefined; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center text-[var(--muted-dim)]`} title={runtime === 'container' ? 'Container' : 'Host'}>
      {runtime === 'container' ? <IconContainer className={className} size={12} /> : <IconMonitor className={className} />}
    </span>
  );
}

/**
 * The sidebar's Topics: one row per Topic, expanding to its member chats (owned first, then linked ones, fainter).
 * The Topic's name opens its page; a chat opens the chat. Shown only when Topics are on in Settings.
 */
export function TopicsSidebarSection() {
  const enabled = useTopicsEnabled();
  React.useEffect(() => (enabled ? subscribeCanvasTopics() : undefined), [enabled]);
  const topics = useCanvasTopicsStore((state) => state.topics);
  const owners = useCanvasTopicsStore((state) => state.owners);
  const { drones, openChat, busyChatNodeIds, unreadByChatNodeId, selectedChat } = useTopicsContext();
  const openTopicId = useTopicPageStore((state) => state.topicId);
  const sidebarDensityMode = useDroneHubUiStore((state) => state.sidebarDensityMode);
  const density = sidebarDensityClasses(sidebarDensityMode);
  const channels = useChannelList();
  const confirm = useAppConfirmDialog();
  const [folded, setFolded] = React.useState<Record<string, boolean>>(() => (typeof window === 'undefined' ? {} : readFolded()));
  // Between agents starts folded under each Topic.
  const [betweenOpen, setBetweenOpen] = React.useState<Record<string, boolean>>(() => (typeof window === 'undefined' ? {} : readBetweenOpen()));
  const toggleBetween = (topicId: string) => setBetweenOpen((current) => {
    const next = { ...current, [topicId]: !current[topicId] };
    try {
      window.localStorage.setItem(BETWEEN_OPEN_KEY, JSON.stringify(next));
    } catch {
      // Remembered only where storage works.
    }
    return next;
  });
  const [sectionFolded, setSectionFolded] = React.useState<boolean>(() => readSectionFolded());
  const [menu, setMenu] = React.useState<{ x: number; y: number; topic: CanvasTopic } | null>(null);
  const [chatMenu, setChatMenu] = React.useState<{ x: number; y: number; topic: CanvasTopic; chatId: string; droneId: string; chatName: string; owned: boolean } | null>(null);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // A channel or messages shown in the chat's place is what is selected, not the chat under it.
  const paneView = useMainPaneView();
  const shownChannelId = !openTopicId && paneView?.kind === 'channel' ? paneView.channelId : null;
  const messagesChatId = !openTopicId && paneView?.kind === 'messages' ? paneView.chatId : null;

  // F2 renames a Topic like it renames the selected chat or drone; see topicF2Target.
  React.useEffect(() => {
    if (!enabled) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = topicF2Target(event);
      if (!target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (target.kind === 'page') {
        useTopicPageStore.getState().requestRename();
        return;
      }
      setSectionFolded(false);
      setRenaming(target.topicId);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enabled]);

  if (!enabled) return null;

  const shown = topics.filter((topic) => !topic.trashedAt);
  const mentionsByTopic = (topic: CanvasTopic) => {
    const ids = new Set(ownedBy(owners, 'channels', topic.id));
    return (channels.data ?? []).reduce((total, channel) => total + (ids.has(channel.id) ? channel.mentionCount : 0), 0);
  };
  const toggleSection = () => {
    setSectionFolded((current) => {
      try {
        window.localStorage.setItem(SECTION_FOLDED_KEY, current ? '0' : '1');
      } catch {
        // Remembered only where storage works.
      }
      return !current;
    });
  };
  // Folded, the heading still says what needs a look: any member working, and mentions of you.
  const isWorking = (drone: { id: string; busyChats?: string[] }, chatName: string) =>
    (drone.busyChats ?? []).includes(chatName) || busyChatNodeIds.has(createCanvasChatNodeId(drone.id, chatName));
  const totalMentions = shown.reduce((total, topic) => total + mentionsByTopic(topic), 0);
  const anyWorking = shown.some((topic) => topicMemberChatIds(topic).some((chatId) => {
    const found = findChatById(drones, chatId);
    return found ? isWorking(found.drone, found.chatName) : false;
  }));
  const toggle = (topicId: string) => {
    setFolded((current) => {
      const next = { ...current, [topicId]: !current[topicId] };
      try {
        window.localStorage.setItem(FOLDED_KEY, JSON.stringify(next));
      } catch {
        // Folding is only remembered where storage works.
      }
      return next;
    });
  };
  const menuItems = (topic: CanvasTopic): SidebarContextMenuItem[] => [
    { id: 'open', label: 'Open topic', onSelect: () => openTopicPage(topic.id) },
    { id: 'members', label: 'Members', onSelect: () => openTopicPage(topic.id, 'members') },
    { id: 'new-agent', label: 'New agent…', separatorBefore: true, onSelect: () => startAgentInTopic({ topic }) },
    { id: 'rename', label: 'Rename', shortcut: 'F2', separatorBefore: true, onSelect: () => setRenaming(topic.id) },
    {
      id: 'delete',
      label: 'Delete topic…',
      tone: 'danger',
      separatorBefore: true,
      onSelect: () => void deleteTopic(topic, confirm).catch((cause) => setError(String(cause?.message ?? cause))),
    },
  ];

  /**
   * Opens a Topic's channel where the chat shows. The drone under it is the open chat's when that chat is the Topic's,
   * else the Topic's first chat's, so the tool windows are the Topic's. A Topic with no chats, and nothing open, shows
   * the channel on its page.
   */
  const openChannel = (topic: CanvasTopic, channelId: string) => {
    setCurrentTopic(topic.id);
    const memberIds = topicMemberChatIds(topic);
    const selectedId = selectedChat ? drones.find((drone) => drone.id === selectedChat.droneId)?.chatIds?.[selectedChat.chatName] ?? null : null;
    let hosted = Boolean(selectedChat && selectedId && memberIds.includes(selectedId));
    if (!hosted) {
      const first = memberIds
        .map((chatId) => ({ chatId, found: findChatById(drones, chatId) }))
        .filter((member) => member.found)
        .sort((a, b) => Number(owners.chats[b.chatId] === topic.id) - Number(owners.chats[a.chatId] === topic.id))[0]?.found;
      if (first) openChat(first.drone.id, first.chatName);
      hosted = Boolean(first || selectedChat);
    }
    if (!hosted) {
      useChannelsUiStore.getState().select(channelId);
      openTopicPage(topic.id, 'channels');
      return;
    }
    closeTopicPage();
    showInMainPane({ kind: 'channel', channelId, topicId: topic.id });
  };

  return (
    <section className="mb-2 flex flex-col gap-0.5" data-sidebar-topics="">
      <div className="group/topics-header flex min-h-7 items-center gap-1 px-1.5">
        <button
          type="button"
          onClick={toggleSection}
          aria-expanded={!sectionFolded}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-[var(--muted)] hover:text-[var(--fg-secondary)]"
          title={sectionFolded ? 'Show topics' : 'Hide topics'}
        >
          <IconChevron open={!sectionFolded} />
          <span className={`${sidebarFolderLabelClass} ${density.folderLabel}`}>Topics</span>
          {sectionFolded && anyWorking ? (
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--yellow)]" role="img" aria-label="Some topic chats are working" title="Some topic chats are working" />
          ) : null}
          {sectionFolded && totalMentions > 0 ? (
            <MentionCount count={totalMentions} title={`${totalMentions} mention${totalMentions === 1 ? '' : 's'} of you in topic channels`} />
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
          title="New topic"
          aria-label="New topic"
        >
          <IconPlus />
        </button>
      </div>
      {sectionFolded ? null : (<>
      {error ? (
        <button type="button" onClick={() => setError(null)} className="mx-2 rounded px-1.5 py-1 text-left text-11 text-[var(--red)] hover:bg-[var(--hover)]" title="Dismiss">
          {error}
        </button>
      ) : null}
      {creating ? (
        <TopicNameInput
          placeholder="Topic name"
          onSubmit={async (name) => {
            const topic = await topicsApi.create({ name });
            setCreating(false);
            openTopicPage(topic.id);
          }}
          onCancel={() => setCreating(false)}
        />
      ) : null}
      {shown.map((topic) => {
        const open = !folded[topic.id];
        const mentions = mentionsByTopic(topic);
        const members = topicMemberChatIds(topic)
          .map((chatId) => ({ chatId, found: findChatById(drones, chatId), owned: owners.chats[chatId] === topic.id }))
          .filter((member) => member.found)
          .sort((a, b) => Number(b.owned) - Number(a.owned));
        const conversations = agentConversationsAmong(channels.data, new Set(members.map((member) => member.chatId)));
        const conversationsOpen = betweenOpen[topic.id] === true;
        const conversationMentions = conversations.reduce((total, channel) => total + channel.mentionCount, 0);
        const conversationActivity = conversations.some((channel) => !channel.userMuted && channel.unreadCount > 0);
        const topicChannels = ownedBy(owners, 'channels', topic.id)
          .map((channelId) => (channels.data ?? []).find((channel) => channel.id === channelId))
          .filter((channel): channel is NonNullable<typeof channel> => Boolean(channel))
          .sort((a, b) => Number(b.id === topic.defaultChannelId) - Number(a.id === topic.defaultChannelId) || a.name.localeCompare(b.name));
        // Shown on a folded Topic's row, so it still says its agents are busy; unfolded, its rows say it.
        const working = members.filter(({ found }) => {
          const { drone, chatName } = found!;
          return (drone.busyChats ?? []).includes(chatName) || busyChatNodeIds.has(createCanvasChatNodeId(drone.id, chatName));
        }).length;
        return (
          <TopicDropTarget key={topic.id} topic={topic} onError={setError}>
          <div className="flex flex-col gap-0" onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ x: event.clientX, y: event.clientY, topic });
          }}>
            {renaming === topic.id ? (
              <TopicNameInput
                initial={topic.name}
                placeholder="Topic name"
                onSubmit={async (name) => {
                  renameTopic(topic.id, name);
                  setRenaming(null);
                }}
                onCancel={() => setRenaming(null)}
              />
            ) : (
              <div
                className={`group/topic-row relative flex min-w-0 items-center rounded-[var(--sidebar-row-radius)] ${density.folderRow} ${
                  openTopicId === topic.id ? 'bg-[var(--selected)] text-[var(--fg)]' : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]'
                }`}
              >
                {openTopicId === topic.id ? (
                  <span className="pointer-events-none absolute inset-y-1 left-0 w-0.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
                ) : null}
                {members.length + topicChannels.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => toggle(topic.id)}
                    aria-expanded={open}
                    aria-label={open ? `Fold ${topic.name}` : `Unfold ${topic.name}`}
                    className="ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--muted-dim)] hover:text-[var(--fg)]"
                  >
                    <IconChevron open={open} />
                  </button>
                ) : <span className="ml-1 h-5 w-5 shrink-0" aria-hidden="true" />}
                <button
                  type="button"
                  onClick={() => openTopicPage(topic.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch pl-1 pr-2 text-left dh-type-control-compact"
                  aria-current={openTopicId === topic.id ? 'page' : undefined}
                  title={topic.name}
                  aria-label={`Topic ${topic.name}`}
                  data-topic-row={topic.id}
                >
                  <IconTopic className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                  <span className="min-w-0 flex-1 truncate text-[var(--sidebar-fg)]">{topic.name}</span>
                  {!open && working > 0 ? (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full bg-[var(--yellow)]"
                      title={`${working} working`}
                      role="img"
                      aria-label={`${working} working`}
                    />
                  ) : null}
                  {!open && mentions > 0 ? (
                    <MentionCount count={mentions} title={`${mentions} mention${mentions === 1 ? '' : 's'} of you in its channels`} />
                  ) : null}
                </button>
              </div>
            )}
            {open && members.length + topicChannels.length > 0 ? (
              <div className={`${density.chatIndent} flex flex-col gap-0 border-l border-[var(--tree-guide)] pl-1`}>
                {topicChannels.map((channel) => {
                  const unread = channel.unreadCount > 0 && !channel.userMuted;
                  return (
                    <button
                      key={channel.id}
                      type="button"
                      onClick={() => openChannel(topic, channel.id)}
                      className={`relative flex items-center gap-1 rounded border text-left transition-colors ${density.chatRow} ${sidebarChatRowTone({ selected: shownChannelId === channel.id })}`}
                      title={`#${channel.name}`}
                      aria-label={`${topic.name} / #${channel.name}`}
                      data-topic-channel-row={channel.id}
                    >
                      <span className={sidebarChatStateClass} aria-hidden="true">
                        <IconHash className="h-3 w-3 text-[var(--muted)]" />
                      </span>
                      <span className={`${sidebarChatLabelClass} ${unread || channel.mentionCount > 0 ? 'font-[var(--weight-semibold)] text-[var(--fg)]' : ''}`}>{channel.name}</span>
                      {channel.mentionCount > 0 ? (
                        <MentionCount count={channel.mentionCount} title={`${channel.mentionCount} mention${channel.mentionCount === 1 ? '' : 's'} of you`} />
                      ) : unread ? (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" title={`${channel.unreadCount} unread`} role="img" aria-label={`${channel.unreadCount} unread`} />
                      ) : null}
                    </button>
                  );
                })}
                {members.map(({ chatId, found, owned }) => {
                  const { drone, chatName } = found!;
                  const nodeId = createCanvasChatNodeId(drone.id, chatName);
                  const busy = (drone.busyChats ?? []).includes(chatName) || busyChatNodeIds.has(nodeId);
                  const unread = (drone.unreadChats ?? []).includes(chatName) || unreadByChatNodeId[nodeId] === true;
                  const approval = (drone.approvalChats ?? []).includes(chatName);
                  const state = sidebarChatDisplayState(drone, busy, approval, (drone.queuedChats ?? []).includes(chatName));
                  const label = sidebarDroneStateLabel(state, unread);
                  const direct = findUserDirectChannel(channels.data, chatId);
                  const directUnread = Boolean(direct && !direct.userMuted && (direct.unreadCount > 0 || direct.mentionCount > 0));
                  const showingMessages = messagesChatId === chatId;
                  const agent = { droneId: drone.id, chatName, chatId };
                  return (
                    <div key={chatId} className="group/agent relative">
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentTopic(topic.id);
                        openAgent(openChat, agent);
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setChatMenu({ x: event.clientX, y: event.clientY, topic, chatId, droneId: drone.id, chatName, owned });
                      }}
                      className={`relative flex items-center gap-1 rounded border text-left transition-colors ${density.chatRow} ${sidebarChatRowTone({ selected: showingMessages || (!openTopicId && !paneView && selectedChat?.droneId === drone.id && selectedChat.chatName === chatName) })} w-full pr-1`}
                      title={`${chatName} · ${drone.name}${owned ? '' : ' · linked'}`}
                      aria-label={`${topic.name} / ${chatName}`}
                    >
                      <span className={sidebarChatStateClass} title={label} role="img" aria-label={label}>
                        <SidebarItemStateIndicator state={state} unread={unread} showReadyAnchor />
                      </span>
                      <span className={sidebarChatLabelClass}>{chatName}</span>
                      {/* The message button takes this place on hover, and stays while there are unread messages. */}
                      <span className={`flex shrink-0 items-center gap-1 ${directUnread || showingMessages ? 'invisible' : 'group-hover/agent:invisible'}`}>
                        {owned ? null : <IconLinked />}
                        <RuntimeIcon runtime={drone.runtime} />
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentTopic(topic.id);
                        openAgent(openChat, agent, 'messages');
                      }}
                      className={`absolute right-1 top-1/2 h-5 w-5 -translate-y-1/2 items-center justify-center rounded hover:bg-[var(--hover)] hover:text-[var(--fg)] ${
                        directUnread || showingMessages ? 'inline-flex' : 'hidden group-hover/agent:inline-flex'
                      } ${showingMessages ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                      title={directUnread ? `Unread messages from ${chatName}` : `Message ${chatName} directly`}
                      aria-label={`Message ${chatName} directly`}
                    >
                      <IconMessage />
                      {directUnread ? <span className="absolute right-0 top-0 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" /> : null}
                    </button>
                    </div>
                  );
                })}
                {conversations.length ? (
                  <>
                    <button
                      type="button"
                      onClick={() => toggleBetween(topic.id)}
                      aria-expanded={conversationsOpen}
                      className={`flex items-center gap-1 rounded text-left text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)] ${density.chatRow}`}
                      title="Conversations between two of this topic's agents. You can read and write in them."
                      data-topic-between-agents={topic.id}
                    >
                      <span className={sidebarChatStateClass} aria-hidden="true">
                        <IconChevron open={conversationsOpen} />
                      </span>
                      <span className={`${sidebarChatLabelClass} text-[var(--muted)]`}>Between agents</span>
                      {!conversationsOpen && conversationMentions > 0 ? (
                        <MentionCount count={conversationMentions} />
                      ) : !conversationsOpen && conversationActivity ? (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--muted)]" title="New messages between agents" role="img" aria-label="New messages between agents" />
                      ) : (
                        <span className="shrink-0 tabular-nums text-11 text-[var(--muted-dim)]">{conversations.length}</span>
                      )}
                    </button>
                    {conversationsOpen ? conversations.map((channel) => (
                      <button
                        key={channel.id}
                        type="button"
                        onClick={() => openChannel(topic, channel.id)}
                        className={`relative flex items-center gap-1 rounded border pl-3 text-left transition-colors ${density.chatRow} ${sidebarChatRowTone({ selected: shownChannelId === channel.id })}`}
                        title={`${directTitle(channel)}: their direct messages`}
                        aria-label={`${topic.name} / ${directTitle(channel)}`}
                        data-topic-conversation-row={channel.id}
                      >
                        <span className={`${sidebarChatLabelClass} ${channel.unreadCount > 0 && !channel.userMuted ? 'text-[var(--fg)]' : ''}`}>{directTitle(channel)}</span>
                        {channel.mentionCount > 0 ? <MentionCount count={channel.mentionCount} /> : null}
                      </button>
                    )) : null}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
          </TopicDropTarget>
        );
      })}
      </>)}
      {menu ? (
        <SidebarContextMenu x={menu.x} y={menu.y} label={`Topic ${menu.topic.name}`} items={menuItems(menu.topic)} onClose={() => setMenu(null)} />
      ) : null}
      {chatMenu ? (
        <SidebarContextMenu
          x={chatMenu.x}
          y={chatMenu.y}
          label={chatMenu.chatName}
          onClose={() => setChatMenu(null)}
          items={[
            { id: 'open', label: 'Open chat', onSelect: () => openAgent(openChat, chatMenu, 'chat') },
            { id: 'message', label: 'Message directly', onSelect: () => openAgent(openChat, chatMenu, 'messages') },
            {
              id: 'new-agent',
              label: 'New agent from this chat…',
              onSelect: () => startAgentInTopic({ topic: chatMenu.topic, creator: { chatId: chatMenu.chatId, droneId: chatMenu.droneId, chatName: chatMenu.chatName } }),
            },
            ...(chatMenu.owned
              ? []
              : [{
                id: 'remove',
                label: `Remove from ${chatMenu.topic.name}`,
                tone: 'danger' as const,
                separatorBefore: true,
                onSelect: () => void topicsApi.removeMember(chatMenu.topic.id, chatMenu.chatId).catch((cause) => setError(String(cause?.message ?? cause))),
              }]),
          ]}
        />
      ) : null}
    </section>
  );
}

export function TopicNameInput({
  initial = '',
  placeholder,
  onSubmit,
  onCancel,
}: {
  initial?: string;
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
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name);
    } catch (cause: any) {
      setError(String(cause?.message ?? cause));
      setBusy(false);
    }
  };
  return (
    <div className="mx-1 flex flex-col gap-0.5">
      <input
        autoFocus
        value={value}
        disabled={busy}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void submit();
          if (event.key === 'Escape') onCancel();
        }}
        onBlur={() => {
          if (!value.trim() && !busy) onCancel();
        }}
        className="h-7 rounded border border-[var(--accent-border)] bg-[var(--panel)] px-2 text-12 text-[var(--fg)] outline-none"
      />
      {error ? <span className="px-1 text-11 text-[var(--red)]">{error}</span> : null}
    </div>
  );
}

const DRONES_FOLDED_KEY = 'drone-hub:topics:drones-folded';

const useDronesFoldStore = create<{ folded: boolean; toggle: () => void }>()((set) => ({
  folded: (() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(DRONES_FOLDED_KEY) === '1';
    } catch {
      return false;
    }
  })(),
  toggle: () => set((state) => {
    try {
      window.localStorage.setItem(DRONES_FOLDED_KEY, state.folded ? '0' : '1');
    } catch {
      // Remembered only where storage works.
    }
    return { folded: !state.folded };
  }),
}));

/** Whether the drone list under the Drones heading is folded away. Only while Topics are on, since the heading is. */
export function useDronesFolded(): boolean {
  const enabled = useTopicsEnabled();
  const folded = useDronesFoldStore((state) => state.folded);
  return enabled && folded;
}

/**
 * Which Topic an F2 renames, if any: a focused Topic row's own; the open Topic, on its page when the key comes from
 * there (or the pointer is over it), in its sidebar row when the pointer is over the Topics. The sidebar's chat and
 * drone rename leaves these alone.
 */
export function topicF2Target(event: KeyboardEvent): { kind: 'page' } | { kind: 'row'; topicId: string } | null {
  if (event.defaultPrevented || !isPlainF2(event)) return null;
  const target = event.target instanceof Element ? event.target : null;
  const row = target?.closest<HTMLElement>('[data-topic-row]');
  if (row?.dataset.topicRow) return { kind: 'row', topicId: row.dataset.topicRow };
  const topicId = useTopicPageStore.getState().topicId;
  if (!topicId) return null;
  if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]')) return null;
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return null;
  const inTopics = Boolean(target?.closest('[data-sidebar-topics]'));
  if (inTopics && target?.closest('button')) return null; // a focused chat row: the chat's own rename
  const onBody = !target || target === document.body || target === document.documentElement;
  if (target?.closest('[data-topic-page]') || (onBody && document.querySelector('[data-topic-page]:hover'))) return { kind: 'page' };
  if (inTopics || (onBody && document.querySelector('[data-sidebar-topics]:hover'))) return { kind: 'row', topicId };
  return null;
}

/**
 * The heading over the drone list while Topics are on, so the two parts of the sidebar read as two: Topics above,
 * the drones (by repository) below. It folds the list like the Topics heading folds Topics.
 */
export function TopicsDronesHeading() {
  const enabled = useTopicsEnabled();
  const folded = useDronesFoldStore((state) => state.folded);
  const toggle = useDronesFoldStore((state) => state.toggle);
  const { drones, busyChatNodeIds, unreadByChatNodeId } = useTopicsContext();
  const sidebarDensityMode = useDroneHubUiStore((state) => state.sidebarDensityMode);
  const density = sidebarDensityClasses(sidebarDensityMode);
  if (!enabled) return null;
  // Folded, the heading still says what needs a look: any chat working, any unread.
  const anyWorking = folded && drones.some((drone) =>
    (drone.busyChats ?? []).length > 0 || (drone.chats ?? []).some((chatName) => busyChatNodeIds.has(createCanvasChatNodeId(drone.id, chatName))));
  const anyUnread = folded && drones.some((drone) =>
    (drone.unreadChats ?? []).length > 0 || (drone.chats ?? []).some((chatName) => unreadByChatNodeId[createCanvasChatNodeId(drone.id, chatName)] === true));
  return (
    <div className="flex min-h-7 items-center px-1.5 pt-1" data-sidebar-drones-heading="">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!folded}
        className="flex min-w-0 flex-1 items-center gap-1 text-left text-[var(--muted)] hover:text-[var(--fg-secondary)]"
        title={folded ? 'Show drones' : 'Hide drones'}
      >
        <IconChevron open={!folded} />
        <span className={`${sidebarFolderLabelClass} ${density.folderLabel}`}>Drones</span>
        {anyWorking ? (
          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--yellow)]" role="img" aria-label="Some drone chats are working" title="Some drone chats are working" />
        ) : null}
        {anyUnread ? (
          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" role="img" aria-label="Some drone chats have unread replies" title="Some drone chats have unread replies" />
        ) : null}
      </button>
    </div>
  );
}
