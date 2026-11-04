import React from 'react';
import type { CanvasTopic } from '@drone/hub-model';
import { UiActionMenu, UiButton } from '../../ui';
import { loadUserWorkspaces, type UserWorkspace } from '../workspaces/workspaces-client';
import { topicsApi, type TopicDetail } from './topics-api';
import { TopicNameInput } from './TopicsSidebarSection';
import { IconLinked } from './TopicChip';

const errorText = (cause: any) => String(cause?.message ?? cause);

/**
 * The Topic's workspaces, on its Overview: its own first, then linked ones, with making one, linking one you have,
 * and unlinking. The default one's index.html and status.md show above, as the Topic's page and status. Their files show in the File Explorer while you work in the Topic.
 */
export function TopicWorkspacesSection({ topic, detail, onError }: { topic: CanvasTopic; detail: TopicDetail; onError: (message: string) => void }) {
  const [creating, setCreating] = React.useState(false);
  const [linkable, setLinkable] = React.useState<UserWorkspace[] | null>(null);
  const run = (work: Promise<unknown>) => void work.catch((cause) => onError(errorText(cause)));

  React.useEffect(() => {
    let cancelled = false;
    loadUserWorkspaces()
      .then((state) => {
        if (!cancelled) setLinkable(state.workspaces.filter((workspace) => !workspace.missing));
      })
      .catch(() => {
        if (!cancelled) setLinkable([]);
      });
    return () => {
      cancelled = true;
    };
  }, [detail.workspaces.length]);
  const shownIds = new Set(detail.workspaces.map((workspace) => workspace.id));
  const toLink = (linkable ?? []).filter((workspace) => !shownIds.has(workspace.id));

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {detail.workspaces.length === 0 ? (
        <span className="text-12 text-[var(--muted)]">No workspaces yet.</span>
      ) : null}
      {detail.workspaces.map((workspace) => (
        <div
          key={workspace.id}
          className="flex h-7 items-center gap-1 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] pl-2.5 pr-0.5 text-12 text-[var(--fg-secondary)]"
          title={workspace.root}
        >
          <span className="max-w-[14rem] truncate">{workspace.name}</span>
          {!workspace.owned ? <IconLinked title="Linked: in this topic, belongs elsewhere" /> : null}
          {!workspace.owned ? (
            <UiActionMenu
              label={`Options for ${workspace.name}`}
              size="xsmall"
              entries={[{ id: 'unlink', label: 'Unlink from topic' }]}
              onSelect={() => run(topicsApi.unlinkWorkspace(topic.id, workspace.id))}
            />
          ) : <span className="w-1.5" />}
        </div>
      ))}
      {detail.full ? (
        creating ? (
          <div className="w-52">
            <TopicNameInput
              placeholder="Workspace name"
              onSubmit={async (name) => {
                await topicsApi.createWorkspace(topic.id, name);
                setCreating(false);
              }}
              onCancel={() => setCreating(false)}
            />
          </div>
        ) : (
          <UiButton size="small" variant="ghost" onClick={() => setCreating(true)}>+ Workspace</UiButton>
        )
      ) : null}
      <UiActionMenu
        label="Link workspace…"
        triggerContent={<span className="px-1 text-12">Link workspace…</span>}
        size="small"
        entries={toLink.length
          ? toLink.map((workspace) => ({ id: workspace.id, label: workspace.name }))
          : [{ kind: 'label' as const, id: 'none', label: 'Every workspace is here already' }]}
        onSelect={(id) => run(topicsApi.linkWorkspace(topic.id, id))}
      />
    </div>
  );
}
