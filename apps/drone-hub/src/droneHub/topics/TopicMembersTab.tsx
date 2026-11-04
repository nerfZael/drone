import React from 'react';
import { IconLinked } from './TopicChip';
import type { CanvasTopic } from '@drone/hub-model';
import { UiActionMenu, UiButton } from '../../ui';
import { addChannelMembers, removeChannelMember, updateChannelMember } from '../channels/channels-api';
import { messageChatInChannels } from '../channels/channels-ui-store';
import { useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { announceTopicChanged, topicsApi, type ChannelSubscription, type TopicAccessLevel, type TopicDetail, type TopicMemberView } from './topics-api';
import { findChatById, useTopicsContext } from './TopicsContext';
import { RuntimeBadge } from './TopicOverviewTab';
import { ChatPicker } from './ChatPicker';
import { TopicMenuSelect } from './TopicMenuSelect';
import { topicMemberChatIds } from '@drone/hub-model';
import { TopicNameInput } from './TopicsSidebarSection';

const errorText = (cause: any) => String(cause?.message ?? cause);


/**
 * Who is in the Topic and what each member can reach: a row per member, a column per channel and per workspace the
 * Topic owns. Cells change the member's channel membership and access directly; the Channels window and the chat's
 * Workspaces picker change the same records.
 */
export function TopicMembersTab({ topic, detail, onError }: { topic: CanvasTopic; detail: TopicDetail; onError: (message: string) => void }) {
  const { drones, droneById, openChat } = useTopicsContext();
  const topics = useCanvasTopicsStore((state) => state.topics);
  const [picking, setPicking] = React.useState(false);
  const [creatingChannel, setCreatingChannel] = React.useState(false);
  const [creatingWorkspace, setCreatingWorkspace] = React.useState(false);
  const run = (work: Promise<unknown>) => {
    void work.then(() => announceTopicChanged()).catch((cause) => {
      onError(errorText(cause));
      announceTopicChanged();
    });
  };
  const owned = detail.members.filter((member) => member.owned).sort((a, b) => a.chatName.localeCompare(b.chatName));
  const linked = detail.members.filter((member) => !member.owned).sort((a, b) => a.chatName.localeCompare(b.chatName));
  const workspaces = detail.workspaces.filter((workspace) => workspace.owned);
  // A home Topic only matters for a linked chat that is in more than one Topic.
  const topicsByChat = new Map<string, number>();
  for (const item of topics) {
    if (item.trashedAt) continue;
    for (const chatId of topicMemberChatIds(item)) topicsByChat.set(chatId, (topicsByChat.get(chatId) ?? 0) + 1);
  }
  const homeMatters = (member: TopicMemberView) => !member.owned && (topicsByChat.get(member.chatId) ?? 0) > 1;
  const showHome = detail.members.some(homeMatters);
  const columns = `minmax(12rem,1.5fr) ${detail.channels.map(() => 'minmax(8rem,1fr)').join(' ')} ${workspaces.map(() => 'minmax(8.5rem,1fr)').join(' ')} ${showHome ? '3rem ' : ''}2.5rem`;
  const others = topics.filter((item) => item.id !== topic.id && !item.trashedAt);

  const addedByLabel = (member: TopicMemberView) => {
    if (!member.addedBy || member.addedBy === 'user') return 'Added by you';
    const found = findChatById(drones, member.addedBy);
    return `Added by ${found ? found.chatName : 'an agent chat'}`;
  };

  const row = (member: TopicMemberView) => {
    const drone = droneById[member.droneId];
    return (
      <div key={member.chatId} role="row" className={`grid items-center gap-2 rounded-[var(--radius-medium)] px-2 py-1 hover:bg-[var(--hover)] ${member.missing ? 'opacity-50' : ''}`} style={{ gridTemplateColumns: columns }}>
        <button
          type="button"
          role="cell"
          disabled={!drone}
          onClick={() => drone && openChat(drone.id, member.chatName)}
          className="flex min-w-0 items-center gap-2 text-left text-13 text-[var(--fg)] hover:text-[var(--accent)]"
          title={`${member.chatName} · ${member.droneName}`}
        >
          <RuntimeBadge drone={drone} />
          <span className="min-w-0 truncate">{member.chatName}</span>
        </button>
        {detail.channels.map((channel) => {
          const subscription = member.channels[channel.id];
          const inChannel = subscription !== undefined;
          return (
            <div role="cell" key={channel.id}>
              <TopicMenuSelect
                label={`${member.chatName} in #${channel.name}`}
                value={inChannel ? subscription : 'out'}
                quiet={!inChannel}
                className="w-full [&_button]:w-full [&_button]:justify-between"
                options={[
                  ...(!channel.default || !inChannel ? [{ value: 'out', label: 'Not in it' }] : []),
                  { value: 'mentions', label: 'Mentions' },
                  { value: 'all', label: 'Every message' },
                  { value: 'none', label: 'In it, muted' },
                ]}
                onChange={(next) => {
                  const value = next as ChannelSubscription | 'out';
                  if (value === 'out') run(removeChannelMember(channel.id, member.chatId));
                  else if (!inChannel) run(addChannelMembers(channel.id, [{ chatId: member.chatId }]).then(() => (value === 'mentions' ? undefined : updateChannelMember(channel.id, member.chatId, { subscription: value }))));
                  else run(updateChannelMember(channel.id, member.chatId, { subscription: value }));
                }}
              />
            </div>
          );
        })}
        {workspaces.map((workspace) => {
          const cell = member.workspaces[workspace.id];
          const level: TopicAccessLevel | 'none' = cell?.topicLevel ?? 'none';
          const effective = cell?.access ? (cell.access.write ? 'Read & write' : 'Read') : 'No access';
          return (
            <div role="cell" key={workspace.id} className="flex items-center gap-1" title={`${member.chatName} on ${workspace.name}: ${effective}${cell?.otherSource ? ` (some of it not from this topic${cell.grantedBy ? `: ${cell.grantedBy}` : ''})` : ''}`}>
              <TopicMenuSelect
                label={`${member.chatName} on ${workspace.name}`}
                value={level}
                quiet={level === 'none'}
                className="min-w-0 flex-1 [&_button]:w-full [&_button]:justify-between"
                options={[
                  { value: 'none', label: 'No access' },
                  { value: 'read', label: 'Read' },
                  { value: 'write', label: 'Read & write' },
                ]}
                onChange={(value) => run(topicsApi.setAccess(topic.id, member.chatId, workspace.id, value === 'none' ? null : (value as TopicAccessLevel)))}
              />
              {cell?.otherSource ? <span className="shrink-0 text-10 text-[var(--muted-dim)]" aria-hidden="true">+</span> : null}
            </div>
          );
        })}
        {showHome ? (
        <div role="cell" className="flex justify-center">
          {homeMatters(member) ? (
          <button
            type="button"
            disabled={member.owned}
            onClick={() => run(topicsApi.setHome(member.chatId, member.home ? null : topic.id))}
            className={`text-14 ${member.home ? 'text-[var(--yellow)]' : 'text-[var(--muted-dim)] hover:text-[var(--muted)]'} disabled:cursor-default`}
            title={member.owned ? 'Its home topic: it belongs here' : member.home ? 'Home topic' : 'Make this its home topic'}
            aria-label={member.home ? `${member.chatName}: home topic` : `Make this ${member.chatName}'s home topic`}
            aria-pressed={member.home}
          >
            {member.home ? '★' : '☆'}
          </button>
          ) : null}
        </div>
        ) : null}
        <div role="cell">
          <UiActionMenu
            label={`Member options for ${member.chatName}`}
            size="xsmall"
            entries={[
              { id: 'open', label: 'Open chat', disabled: !drone },
              { id: 'dm', label: 'Message directly', disabled: !drone },
              ...(member.owned
                ? others.map((other) => ({ id: `move:${other.id}`, label: `Move to ${other.name}` }))
                : [
                  { id: 'own', label: 'Make it belong to this topic' },
                  { kind: 'separator' as const, id: 'separator' },
                  { id: 'remove', label: 'Remove from topic', tone: 'danger' as const },
                ]),
              { kind: 'label' as const, id: 'added-by', label: addedByLabel(member) },
            ]}
            onSelect={(id) => {
              if (id === 'open' && drone) openChat(drone.id, member.chatName);
              else if (id === 'dm' && drone) run(messageChatInChannels(drone.id, member.chatName));
              else if (id === 'remove') run(topicsApi.removeMember(topic.id, member.chatId));
              else if (id === 'own') run(topicsApi.move('chats', member.chatId, topic.id));
              else if (id.startsWith('move:')) run(topicsApi.move('chats', member.chatId, id.slice('move:'.length)));
            }}
          />
        </div>
      </div>
    );
  };

  if (!detail.full) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-13 text-[var(--muted)]">
        This topic has no channel or workspace yet: its chats are on its board only. Set them up from the top of the page.
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
      <div role="table" aria-label="Members and their access" className="flex min-w-fit flex-col gap-0.5">
        <div role="row" className="grid items-end gap-2 px-2 pb-2 text-11 text-[var(--muted)]" style={{ gridTemplateColumns: columns }}>
          <span role="columnheader">Chat</span>
          {detail.channels.map((channel) => (
            <span role="columnheader" key={channel.id} className="flex min-w-0 items-baseline gap-1 pl-3" title={channel.default ? `#${channel.name}: every member is in it` : `#${channel.name}`}>
              <span className="min-w-0 truncate">#{channel.name}</span>
              {channel.default ? <span className="shrink-0 text-10 text-[var(--muted-dim)]">default</span> : null}
            </span>
          ))}
          {workspaces.map((workspace) => (
            <span role="columnheader" key={workspace.id} className="truncate pl-3" title={workspace.root}>{workspace.name}</span>
          ))}
          {showHome ? <span role="columnheader" className="text-center" title="The topic a chat in several topics starts its agents in">Home</span> : null}
          <span />
        </div>
        {owned.length ? <div className="px-2 pt-1 text-10 uppercase tracking-wide text-[var(--muted-dim)]">Belong to this topic</div> : null}
        {owned.map(row)}
        {linked.length ? <div className="flex items-center gap-1 px-2 pt-3 text-10 uppercase tracking-wide text-[var(--muted-dim)]"><IconLinked />Linked</div> : null}
        {linked.map(row)}
      </div>
      <div className="mt-4 flex flex-wrap items-start gap-2">
        <UiButton size="small" onClick={() => setPicking(true)}>+ Add member</UiButton>
        {creatingChannel ? (
          <div className="w-56">
            <TopicNameInput
              placeholder="Channel name"
              onSubmit={async (name) => {
                await topicsApi.createChannel(topic.id, name);
                setCreatingChannel(false);
              }}
              onCancel={() => setCreatingChannel(false)}
            />
          </div>
        ) : (
          <UiButton size="small" variant="ghost" onClick={() => setCreatingChannel(true)}>+ Channel</UiButton>
        )}
        {creatingWorkspace ? (
          <div className="w-56">
            <TopicNameInput
              placeholder="Workspace name"
              onSubmit={async (name) => {
                await topicsApi.createWorkspace(topic.id, name);
                setCreatingWorkspace(false);
              }}
              onCancel={() => setCreatingWorkspace(false)}
            />
          </div>
        ) : (
          <UiButton size="small" variant="ghost" onClick={() => setCreatingWorkspace(true)}>+ Workspace</UiButton>
        )}
      </div>
      <p className="mt-3 max-w-2xl text-11 text-[var(--muted-dim)]">
        A workspace cell is what this topic gives the chat; a + means it has access there from somewhere else too, which stays when the topic's is taken away.
      </p>
      {picking ? (
        <ChatPicker
          title={`Add to ${topic.name}`}
          exclude={new Set(detail.members.map((member) => member.chatId))}
          onCancel={() => setPicking(false)}
          onPick={async (chatIds) => {
            await topicsApi.addMembers(topic.id, chatIds, false);
            setPicking(false);
          }}
        />
      ) : null}
    </div>
  );
}
