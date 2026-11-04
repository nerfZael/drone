import React from 'react';
import { bringMainWindowForward } from './main-window';
import { Popover } from 'radix-ui';
import { requestJson } from '../http';
import { openChannel } from '../channels/channels-ui-store';
import { requestOpenChangeRequest } from '../changeRequests/change-request-navigation';
import { useTopicsEnabled } from './topics-api';
import { openTopicPage } from './topic-page-store';
import { useTopicsContext } from './TopicsContext';
import { openIssue } from '../issues/issues-ui-store';

type Related = {
  topics: Array<{ id: string; name: string; home: boolean; owned: boolean }>;
  channels: Array<{ id: string; name: string; subscription: string }>;
  branches: Array<{ branch: string; repoRoot: string; current: boolean }>;
  changeRequests: Array<{ number: number; title: string; status: string; droneId: string | null }>;
  workspaces: Array<{ id: string; name: string; write: boolean }>;
  createdBy: { chatId: string; droneId: string; chatName: string } | null;
  created: Array<{ chatId: string; droneId: string; chatName: string }>;
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-1">
      <div className="px-2 text-[10px] font-[var(--weight-semibold)] uppercase tracking-[0.08em] text-[var(--muted-dim)]">{title}</div>
      {children}
    </div>
  );
}

const rowClass = 'flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-medium)] px-2 py-1 text-left text-12 text-[var(--fg-secondary)] hover:bg-[var(--hover)] hover:text-[var(--fg)] disabled:hover:bg-transparent';

/**
 * Related: what points at this chat, gathered from links the Hub already keeps: its Topics (home first), channels,
 * branches, change requests, the workspaces it can use, and the chat that made it and the chats it made.
 */
export function ChatRelated({ chatId }: { chatId: string | null | undefined }) {
  const enabled = useTopicsEnabled();
  const { droneById, openChat } = useTopicsContext();
  const [open, setOpen] = React.useState(false);
  const [related, setRelated] = React.useState<Related | null>(null);
  const [issues, setIssues] = React.useState<Array<{ number: number; title: string; status: string; role: string }>>([]);
  const [error, setError] = React.useState<string | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const id = String(chatId ?? '').trim();
  React.useEffect(() => {
    if (!open || !id) return;
    let cancelled = false;
    setError(null);
    // Issues it works on or logged, not yet done.
    const issueQuery = (field: string) => requestJson<{ issues: Array<{ number: number; title: string; status: string }> }>(
      `/api/issues?${new URLSearchParams({ [field]: `chat:${id}`, status: 'open,in_progress', limit: '20' })}`,
    ).then((result) => result.issues).catch(() => []);
    void Promise.all([issueQuery('assignee'), issueQuery('createdBy')]).then(([assigned, created]) => {
      if (cancelled) return;
      const seen = new Set<number>();
      setIssues([
        ...assigned.map((issue) => ({ ...issue, role: 'assigned' })),
        ...created.map((issue) => ({ ...issue, role: 'logged' })),
      ].filter((issue) => !seen.has(issue.number) && Boolean(seen.add(issue.number))));
    });
    requestJson<{ related: Related }>(`/api/topics/related/${encodeURIComponent(id)}`)
      .then((result) => {
        if (!cancelled) setRelated(result.related);
      })
      .catch((cause: any) => {
        if (!cancelled) setError(String(cause?.message ?? cause));
      });
    return () => {
      cancelled = true;
    };
  }, [id, open]);
  if (!enabled || !id) return null;
  const go = (work: () => void) => (event: React.MouseEvent) => {
    setOpen(false);
    work();
    bringMainWindowForward(event.currentTarget);
  };
  const chatButton = (chat: { droneId: string; chatName: string; chatId: string }) => {
    const drone = droneById[chat.droneId];
    const name = drone ? Object.entries(drone.chatIds ?? {}).find(([, value]) => value === chat.chatId)?.[0] ?? chat.chatName : chat.chatName;
    return (
      <button key={chat.chatId} type="button" disabled={!drone} className={rowClass} onClick={go(() => openChat(chat.droneId, name))}>
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <span className="shrink-0 text-11 text-[var(--muted-dim)]">{drone?.name ?? 'gone'}</span>
      </button>
    );
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className="inline-flex min-h-7 items-center rounded-[var(--radius-medium)] px-1 text-[.6875rem] font-medium text-[var(--chat-composer-model-fg)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
          title="What this chat is linked to"
        >
          Related
        </button>
      </Popover.Trigger>
      <Popover.Portal container={triggerRef.current?.ownerDocument.body}>
        <Popover.Content
          align="start"
          side="top"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 flex max-h-[min(60vh,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1.25rem))] flex-col overflow-y-auto rounded-[var(--radius-large)] border border-[var(--border)] bg-[var(--panel)] p-1 shadow-[var(--shadow-dialog)]"
        >
          {error ? <div className="p-2 text-12 text-[var(--red)]">{error}</div> : null}
          {!related && !error ? <div className="p-2 text-12 text-[var(--muted)]">Loading…</div> : null}
          {related ? (
            <>
              {related.topics.length ? (
                <Section title="Topics">
                  {related.topics.map((topic) => (
                    <button key={topic.id} type="button" className={rowClass} onClick={go(() => openTopicPage(topic.id))}>
                      <span className="min-w-0 flex-1 truncate">{topic.name}</span>
                      <span className="shrink-0 text-11 text-[var(--muted-dim)]">{topic.home ? 'home' : ''}{topic.owned ? ' · belongs' : ''}</span>
                    </button>
                  ))}
                </Section>
              ) : null}
              {related.channels.length ? (
                <Section title="Channels">
                  {related.channels.map((channel) => (
                    <button key={channel.id} type="button" className={rowClass} onClick={go(() => openChannel(channel.id))}>
                      <span className="min-w-0 flex-1 truncate">#{channel.name}</span>
                      <span className="shrink-0 text-11 text-[var(--muted-dim)]">{channel.subscription}</span>
                    </button>
                  ))}
                </Section>
              ) : null}
              {related.branches.length ? (
                <Section title="Branches">
                  {related.branches.map((branch) => (
                    <div key={`${branch.repoRoot}\u0000${branch.branch}`} className={rowClass}>
                      <span className="min-w-0 flex-1 truncate font-mono text-11">{branch.branch}</span>
                      <span className="shrink-0 text-11 text-[var(--muted-dim)]">{branch.current ? 'now' : ''}</span>
                    </div>
                  ))}
                </Section>
              ) : null}
              {related.changeRequests.length ? (
                <Section title="Change requests">
                  {related.changeRequests.map((request) => (
                    <button
                      key={request.number}
                      type="button"
                      disabled={!request.droneId}
                      className={rowClass}
                      onClick={go(() => request.droneId && requestOpenChangeRequest({ droneId: request.droneId, requestNumber: request.number }))}
                    >
                      <span className="min-w-0 flex-1 truncate">#{request.number} {request.title}</span>
                      <span className="shrink-0 text-11 text-[var(--muted-dim)]">{request.status}</span>
                    </button>
                  ))}
                </Section>
              ) : null}
              {issues.length ? (
                <Section title="Issues">
                  {issues.map((issue) => (
                    <button key={issue.number} type="button" className={rowClass} onClick={go(() => openIssue(issue.number))}>
                      <span className="shrink-0 font-mono text-11 text-[var(--muted)]">I-{issue.number}</span>
                      <span className="min-w-0 flex-1 truncate">{issue.title}</span>
                      <span className="shrink-0 text-11 text-[var(--muted-dim)]">{issue.role}</span>
                    </button>
                  ))}
                </Section>
              ) : null}
              {related.workspaces.length ? (
                <Section title="Workspaces it can use">
                  {related.workspaces.map((workspace) => (
                    <div key={workspace.id} className={rowClass}>
                      <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
                      <span className="shrink-0 text-11 text-[var(--muted-dim)]">{workspace.write ? 'read & write' : 'read'}</span>
                    </div>
                  ))}
                </Section>
              ) : null}
              {related.createdBy ? <Section title="Made by">{chatButton(related.createdBy)}</Section> : null}
              {related.created.length ? <Section title="Chats it made">{related.created.map(chatButton)}</Section> : null}
              {!related.topics.length && !related.channels.length && !related.branches.length && !related.changeRequests.length && !related.workspaces.length && !related.createdBy && !related.created.length && !issues.length ? (
                <div className="p-2 text-12 text-[var(--muted)]">Nothing links to this chat yet.</div>
              ) : null}
            </>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
