import React from 'react';
import type { CanvasTopic } from '@drone/hub-model';
import { createCanvasChatNodeId } from '../app/app-config';
import { SidebarItemStateIndicator, sidebarChatDisplayState, sidebarDroneStateLabel } from '../overview/DroneCard';
import { formatWorkspaceLink } from '@drone/assistant-chat';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import { openWorkspaceLink } from '../workspaces/workspace-links';
import type { ThingHome } from '../homes/home-attachments';
import { HomePageSwitchView, homeMediaResolver, joinRoot, useHomePage, useWorkspaceTextFile } from '../homes/home-page';
import { requestOpenChangeRequest } from '../changeRequests/change-request-navigation';
import type { DroneSummary } from '../types';
import type { TopicDetail, TopicMemberView } from './topics-api';
import type { TopicChangeRequest } from './use-topic-detail';
import { useTopicsContext } from './TopicsContext';
import { RuntimeIcon } from './TopicsSidebarSection';

export function chatState(drone: DroneSummary, chatName: string, busyChatNodeIds: ReadonlySet<string>, unreadByChatNodeId: Readonly<Record<string, boolean>>) {
  const nodeId = createCanvasChatNodeId(drone.id, chatName);
  const busy = (drone.busyChats ?? []).includes(chatName) || busyChatNodeIds.has(nodeId);
  const unread = (drone.unreadChats ?? []).includes(chatName) || unreadByChatNodeId[nodeId] === true;
  const state = sidebarChatDisplayState(drone, busy, (drone.approvalChats ?? []).includes(chatName), (drone.queuedChats ?? []).includes(chatName));
  return { state, unread, label: sidebarDroneStateLabel(state, unread) };
}

export function RuntimeBadge({ drone }: { drone: DroneSummary | undefined }) {
  if (!drone) return null;
  return <RuntimeIcon runtime={drone.runtime} className="h-3.5 w-3.5" />;
}

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-11 font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--muted)]">{title}</h2>
        {aside ? <div className="ml-auto">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

function MemberRow({ member, request }: { member: TopicMemberView; request: TopicChangeRequest | undefined }) {
  const { droneById, openChat, busyChatNodeIds, unreadByChatNodeId } = useTopicsContext();
  const drone = droneById[member.droneId];
  const state = drone ? chatState(drone, member.chatName, busyChatNodeIds, unreadByChatNodeId) : null;
  const branch = drone?.chatWorktrees?.[member.chatName]?.branch ?? null;
  return (
    <div className={`grid grid-cols-[minmax(10rem,1.4fr)_minmax(8rem,1fr)_minmax(8rem,1fr)_minmax(10rem,1.4fr)] items-center gap-3 rounded-[var(--radius-medium)] px-2 py-1.5 hover:bg-[var(--hover)] ${member.owned ? '' : 'opacity-80'}`}>
      <button
        type="button"
        disabled={!drone}
        onClick={() => drone && openChat(drone.id, member.chatName)}
        className="flex min-w-0 items-center gap-2 text-left text-13 text-[var(--fg)] hover:text-[var(--accent)] disabled:text-[var(--muted-dim)]"
        title={member.missing ? 'This chat no longer exists' : `Open ${member.chatName}`}
      >
        {state ? (
          <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center" title={state.label} role="img" aria-label={state.label}>
            <SidebarItemStateIndicator state={state.state} unread={state.unread} showReadyAnchor />
          </span>
        ) : <span className="h-3 w-3 shrink-0" />}
        <span className="min-w-0 truncate">{member.chatName}</span>
        {!member.owned ? <span className="shrink-0 text-10 text-[var(--muted-dim)]">linked</span> : null}
      </button>
      <span className="flex min-w-0 items-center gap-1.5 text-12 text-[var(--muted)]">
        <RuntimeBadge drone={drone} />
        <span className="min-w-0 truncate">{member.droneName || drone?.name || '—'}</span>
      </span>
      <span className="min-w-0 truncate font-mono text-11 text-[var(--muted)]" title={branch ?? undefined}>{branch ?? '—'}</span>
      {request ? (
        <button
          type="button"
          onClick={() => request.droneId && requestOpenChangeRequest({ droneId: request.droneId, requestNumber: request.number })}
          className="min-w-0 truncate text-left text-12 text-[var(--fg-secondary)] hover:text-[var(--accent)]"
          title={request.title}
        >
          #{request.number} {request.title}
        </button>
      ) : <span className="text-12 text-[var(--muted-dim)]">—</span>}
    </div>
  );
}

/** Where a Topic's page (index.html) and status (status.md) live: the root of its default workspace, else its first own one. */
export function topicHome(detail: TopicDetail): ThingHome | null {
  const workspace = detail.workspaces.find((item) => item.default && !item.missing) ?? detail.workspaces.find((item) => item.owned && !item.missing);
  return workspace ? { workspaceId: workspace.browseId, root: workspace.root } : null;
}

export const TOPIC_STATUS_FILE = 'status.md';

export function TopicOverviewTab({ topic, detail, requests }: { topic: CanvasTopic; detail: TopicDetail; requests: TopicChangeRequest[] }) {
  const { droneById, openChat } = useTopicsContext();
  const members = [...detail.members].sort((a, b) => Number(b.owned) - Number(a.owned) || a.chatName.localeCompare(b.chatName));
  const openRequestByChat = new Map<string, TopicChangeRequest>();
  for (const request of requests) {
    if (request.status === 'open' && request.chatId && !openRequestByChat.has(request.chatId)) openRequestByChat.set(request.chatId, request);
  }
  // Chats of drones on the Topic that are not members.
  const memberIds = new Set(detail.members.map((member) => member.chatId));
  const alsoHere = topic.items.flatMap((item) => {
    if (item.kind !== 'drone') return [];
    const drone = droneById[item.droneId];
    if (!drone) return [];
    return (drone.chats ?? [])
      .filter((chatName) => !memberIds.has(drone.chatIds?.[chatName] ?? ''))
      .map((chatName) => ({ drone, chatName }));
  });
  const home = topicHome(detail);
  const page = useHomePage(home);
  const status = useWorkspaceTextFile(home?.workspaceId, home ? joinRoot(home.root, TOPIC_STATUS_FILE) : null);
  const resolveImageSrc = React.useMemo(() => (home ? homeMediaResolver(home) : undefined), [home?.workspaceId, home?.root]);
  // Still reading either file: show neither the page nor the members yet, so nothing jumps.
  const reading = Boolean(home) && (page === undefined || status === undefined);
  const hasPageOrStatus = page != null || status != null;
  const openStatus = () => home && openWorkspaceLink(formatWorkspaceLink({ workspace: home.workspaceId, path: TOPIC_STATUS_FILE, line: null, column: null }));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
      <div className="mx-auto flex max-w-5xl flex-col gap-6">
        {reading ? null : hasPageOrStatus ? (
          // The Topic's page (index.html) and its status (status.md), from its workspace; the Members tab lists members.
          <HomePageSwitchView
            kind="topic"
            home={home}
            page={page}
            otherLabel="Status"
            actions={status != null ? (
              <button type="button" onClick={openStatus} className="text-11 text-[var(--accent)] hover:underline">Edit status</button>
            ) : null}
            other={status != null ? (
              <div className="dh-markdown min-w-0 text-13"><MarkdownMessage text={status} resolveImageSrc={resolveImageSrc} /></div>
            ) : (
              <p className="text-12 text-[var(--muted)]">No {TOPIC_STATUS_FILE} in the Topic&apos;s workspace yet.</p>
            )}
          />
        ) : (
          <Section title="Members">
            {members.length === 0 ? (
              <p className="text-12 text-[var(--muted)]">
                No chats yet. Add some on the Members tab, or start a new agent here.
              </p>
            ) : (
              <div className="flex flex-col">
                <div className="grid grid-cols-[minmax(10rem,1.4fr)_minmax(8rem,1fr)_minmax(8rem,1fr)_minmax(10rem,1.4fr)] gap-3 px-2 pb-1 text-11 text-[var(--muted-dim)]">
                  <span>Chat</span><span>Drone</span><span>Branch</span><span>Open change request</span>
                </div>
                {members.map((member) => <MemberRow key={member.chatId} member={member} request={openRequestByChat.get(member.chatId)} />)}
              </div>
            )}
            {home ? (
              <p className="text-11 text-[var(--muted-dim)]">
                An index.html or {TOPIC_STATUS_FILE} at the root of the Topic&apos;s workspace shows here in place of this list.
              </p>
            ) : null}
          </Section>
        )}
        {alsoHere.length > 0 ? (
          <Section title="Also on this topic">
            <div className="flex flex-wrap gap-1.5">
              {alsoHere.map(({ drone, chatName }) => (
                <button
                  key={`${drone.id}/${chatName}`}
                  type="button"
                  onClick={() => openChat(drone.id, chatName)}
                  className="rounded-[var(--radius-medium)] border border-[var(--border-subtle)] px-2 py-1 text-12 text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--fg)]"
                  title={`${drone.name} / ${chatName}: on this topic through its drone, not a member`}
                >
                  {chatName} <span className="text-[var(--muted-dim)]">· {drone.name}</span>
                </button>
              ))}
            </div>
          </Section>
        ) : null}
      </div>
    </div>
  );
}
