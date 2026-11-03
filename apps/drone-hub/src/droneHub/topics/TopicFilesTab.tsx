import React from 'react';
import { ThingRelated } from './ThingRelated';
import { formatWorkspaceLink } from '@drone/assistant-chat';
import type { CanvasTopic } from '@drone/hub-model';
import { UiActionMenu, UiButton } from '../../ui';
import { FolderWorkspaceFiles } from '../files/FolderWorkspaceFiles';
import { requestJson } from '../http';
import { loadUserWorkspaces, type UserWorkspace } from '../workspaces/workspaces-client';
import type { DroneFsEntry, DroneFsListPayload } from '../types';
import { topicsApi, type TopicDetail, type TopicWorkspaceView } from './topics-api';
import { TopicNameInput } from './TopicsSidebarSection';

const errorText = (cause: any) => String(cause?.message ?? cause);

/** Markdown files at the top of a workspace: candidates for the status document. */
function useMarkdownFiles(workspace: TopicWorkspaceView | null): DroneFsEntry[] {
  const [entries, setEntries] = React.useState<DroneFsEntry[]>([]);
  React.useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    requestJson<Extract<DroneFsListPayload, { ok: true }>>(`/api/drones/${encodeURIComponent(workspace.browseId)}/fs/list?path=`)
      .then((listing) => {
        if (!cancelled) setEntries(listing.entries.filter((entry) => entry.kind === 'file' && /\.(md|markdown)$/i.test(entry.name)));
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace]);
  return entries;
}

/**
 * The Topic's files: its workspaces in a strip (its own first, then linked ones), and the explorer and editor on the
 * one picked.
 */
export function TopicFilesTab({ topic, detail, onError }: { topic: CanvasTopic; detail: TopicDetail; onError: (message: string) => void }) {
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [linkable, setLinkable] = React.useState<UserWorkspace[] | null>(null);
  const selected = detail.workspaces.find((workspace) => workspace.id === selectedId) ?? detail.workspaces[0] ?? null;
  const markdown = useMarkdownFiles(selected);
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
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-5 py-2">
        {detail.workspaces.map((workspace) => (
          <div
            key={workspace.id}
            className={`flex h-7 items-center gap-1 rounded-[var(--radius-medium)] border pl-2.5 pr-0.5 text-12 ${
              workspace.id === selected?.id
                ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--fg-strong)]'
                : 'border-[var(--border-subtle)] text-[var(--muted)] hover:text-[var(--fg-secondary)]'
            }`}
          >
            <button type="button" onClick={() => setSelectedId(workspace.id)} className="flex items-center gap-1.5" title={workspace.root}>
              <span className="max-w-[14rem] truncate">{workspace.name}</span>
              {workspace.owned ? <span className="text-10 uppercase tracking-wide text-[var(--muted-dim)]">{workspace.default ? 'topic' : 'own'}</span> : <span className="text-10 text-[var(--muted-dim)]">linked</span>}
            </button>
            {!workspace.owned ? (
              <UiActionMenu
                label={`Options for ${workspace.name}`}
                size="xsmall"
                entries={[{ id: 'unlink', label: 'Unlink from topic' }]}
                onSelect={() => run(topicsApi.unlinkWorkspace(topic.id, workspace.id))}
              />
            ) : <span className="w-1" />}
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
        {selected ? <ThingRelated kind="workspace" id={selected.browseId} /> : null}
        {selected && markdown.length ? (
          <div className="ml-auto">
            <UiActionMenu
              label="Status document"
              triggerContent={<span className="px-1 text-12">Status document…</span>}
              size="small"
              align="end"
              entries={[
                ...markdown.map((entry) => ({
                  id: entry.name,
                  label: entry.name,
                  checked: topic.statusDocLink === formatWorkspaceLink({ workspace: selected.name, path: entry.name, line: null, column: null }),
                  selectionRole: 'radio' as const,
                })),
                ...(topic.statusDocLink ? [{ kind: 'separator' as const, id: 'separator' }, { id: '', label: 'No status document' }] : []),
              ]}
              onSelect={(name) => run(topicsApi.setStatusDocument(
                topic.id,
                name ? formatWorkspaceLink({ workspace: selected.name, path: name, line: null, column: null }) : '',
              ))}
            />
          </div>
        ) : null}
      </div>
      {selected ? (
        <FolderWorkspaceFiles key={selected.browseId} workspaceId={selected.browseId} name={selected.name} className="min-h-0 flex-1" />
      ) : (
        <div className="flex flex-1 items-center justify-center p-8 text-13 text-[var(--muted)]">
          No workspaces yet. {detail.full ? 'Make one, or link one you have.' : 'Link one you have, or set up the topic’s own from the top of the page.'}
        </div>
      )}
    </div>
  );
}
