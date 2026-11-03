import React from 'react';
import { UiPaneState } from '../../ui';
import { requestJson } from '../http';
import { showWorktreeInChanges } from '../canvas/canvas-item-actions';
import { requestOpenChangeRequest } from '../changeRequests/change-request-navigation';
import { useTopicRevision } from './topics-api';
import { useTopicsContext } from './TopicsContext';

export type TopicBranch = {
  repoRoot: string;
  branch: string;
  path: string | null;
  droneId: string | null;
  chats: Array<{ chatId: string; chatName: string; current: boolean }>;
  added: boolean;
  request: { number: number; title: string; status: string; droneId: string | null } | null;
};

const repoName = (repoRoot: string) => repoRoot.split(/[\\/]/).filter(Boolean).pop() ?? repoRoot;

/**
 * The Topic's branches: each one its members worked in (by repository and name), the chats that did, its change
 * request, and its changes in the Changes explorer.
 */
export function TopicBranchesTab({ topicId }: { topicId: string }) {
  const { droneById, openChat } = useTopicsContext();
  const revision = useTopicRevision((state) => state.revision);
  const [branches, setBranches] = React.useState<TopicBranch[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    requestJson<{ branches: TopicBranch[] }>(`/api/topics/${encodeURIComponent(topicId)}/branches`)
      .then((result) => {
        if (!cancelled) setBranches(result.branches);
      })
      .catch((cause: any) => {
        if (!cancelled) setError(String(cause?.message ?? cause));
      });
    return () => {
      cancelled = true;
    };
  }, [topicId, revision]);
  if (error && !branches) return <UiPaneState kind="error" title="Branches failed to load" description={error} />;
  if (!branches) return <UiPaneState kind="loading" title="Loading branches…" />;
  if (branches.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center text-13 text-[var(--muted)]">
        No branches yet. A branch shows here once a member chat works in a worktree (agents report it with set_current_worktree), or when you add a worktree to the topic.
      </div>
    );
  }
  const chatIn = (droneId: string | null, chatName: string) => {
    const drone = droneId ? droneById[droneId] : undefined;
    return drone && (drone.chats ?? []).includes(chatName) ? drone : null;
  };
  const showChanges = (branch: TopicBranch) => {
    if (!branch.droneId || !branch.path) return;
    const drone = droneById[branch.droneId];
    if (!drone) return;
    // The Changes explorer belongs to a drone's workspace: open it at a chat in this branch.
    const chatName = branch.chats.find((chat) => chatIn(branch.droneId, chat.chatName))?.chatName ?? drone.chats?.[0] ?? 'default';
    openChat(drone.id, chatName);
    showWorktreeInChanges({ kind: 'worktree', droneId: drone.id, path: branch.path, branch: branch.branch });
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <div className="mx-auto flex max-w-5xl flex-col">
        <div className="grid grid-cols-[minmax(12rem,1.4fr)_minmax(10rem,1.2fr)_minmax(10rem,1.3fr)_7rem] gap-3 px-2 pb-1 text-11 text-[var(--muted-dim)]">
          <span>Branch</span><span>Chats</span><span>Change request</span><span />
        </div>
        {branches.map((branch) => (
          <div key={`${branch.repoRoot}\u0000${branch.branch}\u0000${branch.path}`} className="grid grid-cols-[minmax(12rem,1.4fr)_minmax(10rem,1.2fr)_minmax(10rem,1.3fr)_7rem] items-center gap-3 rounded-[var(--radius-medium)] px-2 py-2 hover:bg-[var(--hover)]">
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-mono text-12 text-[var(--fg)]" title={branch.branch}>{branch.branch}</span>
              <span className="truncate text-11 text-[var(--muted-dim)]" title={branch.repoRoot || branch.path || undefined}>
                {branch.repoRoot ? repoName(branch.repoRoot) : 'worktree'}{branch.added ? ' · added' : ''}
              </span>
            </span>
            <span className="flex min-w-0 flex-wrap gap-1">
              {branch.chats.map((chat) => {
                const drone = chatIn(branch.droneId, chat.chatName);
                return (
                  <button
                    key={chat.chatId}
                    type="button"
                    disabled={!drone}
                    onClick={() => drone && openChat(drone.id, chat.chatName)}
                    className={`max-w-full truncate rounded-[var(--radius-medium)] border px-1.5 py-0.5 text-11 ${chat.current ? 'border-[var(--accent-border)] text-[var(--fg)]' : 'border-[var(--border-subtle)] text-[var(--muted)]'} hover:text-[var(--fg)]`}
                    title={chat.current ? `${chat.chatName} is working in it now` : `${chat.chatName} worked in it`}
                  >
                    {chat.chatName}
                  </button>
                );
              })}
            </span>
            {branch.request ? (
              <button
                type="button"
                onClick={() => {
                  const droneId = branch.request!.droneId;
                  if (!droneId || !droneById[droneId]) return;
                  openChat(droneId, droneById[droneId]!.chats?.[0] ?? 'default');
                  requestOpenChangeRequest({ droneId, requestNumber: branch.request!.number });
                }}
                className="min-w-0 truncate text-left text-12 text-[var(--fg-secondary)] hover:text-[var(--accent)]"
                title={`#${branch.request.number} ${branch.request.title} (${branch.request.status})`}
              >
                #{branch.request.number} {branch.request.title} <span className="text-[var(--muted-dim)]">· {branch.request.status}</span>
              </button>
            ) : <span className="text-12 text-[var(--muted-dim)]">—</span>}
            <button
              type="button"
              disabled={!branch.path || !branch.droneId || !droneById[branch.droneId]}
              onClick={() => showChanges(branch)}
              className="justify-self-end text-12 text-[var(--accent)] hover:underline disabled:text-[var(--muted-dim)] disabled:no-underline"
            >
              Show changes
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
