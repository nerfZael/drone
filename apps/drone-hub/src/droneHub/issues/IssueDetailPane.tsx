import React from 'react';
import { useTopicsContext } from '../topics/TopicsContext';
import { ISSUE_STATUS_LABELS, issueScopeKey, type IssueEvent, type IssueStatus } from '@drone/hub-model';
import { UiButton, UiPaneState } from '../../ui';
import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { requestJson } from '../http';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import {
  AgentColorsProvider,
  CommentComposer,
  CommentThreadFrame,
  type CommentThreadAdapter,
} from '../changeRequests/ChangeRequestComments';
import { relativeChangeRequestTime } from '../changeRequests/change-request-presentation';
import { requestOpenChangeRequest } from '../changeRequests/change-request-navigation';
import { openChannel } from '../channels/channels-ui-store';
import { openWorkspaceLink } from '../workspaces/workspace-links';
import { formatWorkspaceLink } from '@drone/assistant-chat';
import { announceIssuesChanged, issueMediaResolver, issuesApi, type IssueDetail, type IssueMention } from './issues-api';
import { actorValue, PersonSelect, ScopeSelect, StatusSelect, useActorLabel, useScopeLabel } from './issue-pickers';

const errorText = (cause: any) => String(cause?.message ?? cause);

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 className="text-11 font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--muted)]">{title}</h3>
        {aside ? <div className="ml-auto">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** Pasted or dropped images and files go into the issue's home; the text gets a link to each. */
function DescriptionEditor({ detail, initial, onSave, onCancel }: {
  detail: IssueDetail;
  initial: string;
  onSave: (text: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = React.useState(initial);
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const insert = (snippet: string) => {
    const element = ref.current;
    if (!element) return setText((value) => `${value}${value.endsWith('\n') || !value ? '' : '\n'}${snippet}`);
    const start = element.selectionStart ?? text.length;
    const end = element.selectionEnd ?? text.length;
    setText((value) => `${value.slice(0, start)}${snippet}${value.slice(end)}`);
  };
  const addFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setNote(`Saving ${files.length} file${files.length === 1 ? '' : 's'} to the issue's home…`);
    try {
      for (const file of files) {
        const name = await issuesApi.upload(detail.home, file);
        const link = encodeURI(name);
        insert(file.type.startsWith('image/') || file.type.startsWith('video/') ? `![${name}](${link})\n` : `[${name}](${link})\n`);
      }
      setNote(null);
    } catch (cause) {
      setNote(errorText(cause));
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <textarea
        ref={ref}
        autoFocus
        value={text}
        rows={10}
        onChange={(event) => setText(event.target.value)}
        onPaste={(event) => {
          const files = [...event.clipboardData.files];
          if (files.length) {
            event.preventDefault();
            void addFiles(files);
          }
        }}
        onDrop={(event) => {
          const files = [...event.dataTransfer.files];
          if (files.length) {
            event.preventDefault();
            void addFiles(files);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            setBusy(true);
            void onSave(text).finally(() => setBusy(false));
          }
          if (event.key === 'Escape') onCancel();
        }}
        placeholder="Markdown. Paste or drop images to add them; mention other issues as I-12."
        className="min-h-40 w-full resize-y rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] p-3 font-mono text-12 leading-relaxed text-[var(--field-fg)] outline-none focus:border-[var(--accent-muted)]"
      />
      <div className="flex items-center gap-2">
        {note ? <span className="min-w-0 flex-1 truncate text-12 text-[var(--muted)]">{note}</span> : <span className="flex-1 text-11 text-[var(--muted-dim)]">Ctrl+Enter saves</span>}
        <UiButton size="small" variant="ghost" onClick={onCancel}>Cancel</UiButton>
        <UiButton size="small" variant="primary" loading={busy} onClick={() => {
          setBusy(true);
          void onSave(text).finally(() => setBusy(false));
        }}>Save</UiButton>
      </div>
    </div>
  );
}

function HomeFiles({ detail, revision }: { detail: IssueDetail; revision: number }) {
  const [entries, setEntries] = React.useState<Array<{ name: string; directory: boolean }> | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    requestJson<{ entries?: Array<{ name: string; directory: boolean }> }>(`/api/issues/${detail.issue.number}/file?path=`)
      .then((result) => {
        if (!cancelled) setEntries(result.entries ?? []);
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [detail.issue.number, revision]);
  const open = (name: string) => openWorkspaceLink(formatWorkspaceLink({ workspace: detail.home.workspaceId, path: name, line: null, column: null }));
  if (!entries) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {entries.length === 0 ? (
        <span className="text-12 text-[var(--muted-dim)]">Nothing yet. Paste or drop files into the description, or write here from an agent.</span>
      ) : entries.map((entry) => (
        <button
          key={entry.name}
          type="button"
          onClick={() => open(entry.name)}
          className="max-w-[16rem] truncate rounded-[var(--radius-medium)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-11 text-[var(--fg-secondary)] hover:border-[var(--border)] hover:text-[var(--fg)]"
          title={`Open ${entry.name}`}
        >
          {entry.name}{entry.directory ? '/' : ''}
        </button>
      ))}
      <button
        type="button"
        onClick={() => openWorkspaceLink(formatWorkspaceLink({ workspace: detail.home.workspaceId, path: '', line: null, column: null }))}
        className="rounded-[var(--radius-medium)] px-2 py-0.5 text-11 text-[var(--accent)] hover:underline"
      >
        Open home
      </button>
    </div>
  );
}

function eventText(event: IssueEvent): string {
  const status = (value: string | null) => (value && value in ISSUE_STATUS_LABELS ? ISSUE_STATUS_LABELS[value as IssueStatus] : value ?? '');
  switch (event.kind) {
    case 'created':
      return 'created it';
    case 'status':
      return `changed the status from ${status(event.before)} to ${status(event.after)}`;
    case 'title':
      return `renamed it from “${event.before ?? ''}”`;
    case 'description':
      return 'edited the description';
    case 'scope':
      return `moved it from ${event.before ?? ''} to ${event.after ?? ''}`;
    case 'assignee':
      return `assigned it to ${event.after ?? ''}`;
    case 'deleted':
      return 'deleted it';
  }
}

export function IssueDetailPane({ number, revision, onOpenIssue, onClose }: {
  number: number;
  revision: number;
  onOpenIssue: (number: number) => void;
  onClose?: () => void;
}) {
  const [detail, setDetail] = React.useState<IssueDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [editingTitle, setEditingTitle] = React.useState(false);
  const [editingDescription, setEditingDescription] = React.useState(false);
  const [reloads, setReloads] = React.useState(0);
  const actorLabel = useActorLabel();
  const scopeLabel = useScopeLabel();
  const confirm = useAppConfirmDialog();
  const { openChat } = useTopicsContext();
  React.useEffect(() => {
    let cancelled = false;
    issuesApi.detail(number)
      .then((next) => {
        if (!cancelled) {
          setDetail(next);
          setError(null);
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(errorText(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [number, revision, reloads]);
  React.useEffect(() => {
    setEditingTitle(false);
    setEditingDescription(false);
  }, [number]);
  const reload = React.useCallback(() => setReloads((value) => value + 1), []);
  const run = (work: Promise<unknown>) => {
    void work.then(() => {
      announceIssuesChanged();
      reload();
    }).catch((cause) => setError(errorText(cause)));
  };
  const resolveImageSrc = React.useMemo(() => (detail ? issueMediaResolver(detail.home) : () => null), [detail]);
  const adapter = React.useMemo<CommentThreadAdapter>(() => ({
    reply: (threadId, body) => issuesApi.comment(number, body, threadId),
    edit: (commentId, body) => issuesApi.editComment(number, commentId, body),
    remove: (commentId) => issuesApi.deleteComment(number, commentId),
    resolve: (threadId, resolved) => issuesApi.resolveThread(number, threadId, resolved),
    versions: (commentId) => issuesApi.commentVersions(number, commentId),
    resolveImageSrc,
  }), [number, resolveImageSrc]);

  if (error && !detail) return <UiPaneState kind="error" title="This issue failed to load" description={error} />;
  if (!detail) return <UiPaneState kind="loading" title="Loading issue…" />;
  const { issue } = detail;
  const openMention = (mention: IssueMention) => {
    const source = mention.source as any;
    if (mention.sourceKind === 'issue' || mention.sourceKind === 'issue-comment') onOpenIssue(Number(source.number));
    else if (mention.sourceKind === 'channel' && source.channelId) openChannel(String(source.channelId));
    else if (mention.sourceKind === 'change-request' && source.droneId && source.number) {
      requestOpenChangeRequest({ droneId: String(source.droneId), requestNumber: Number(source.number) });
    } else if (mention.sourceKind === 'chat' && source.droneId && source.chatName) {
      openChat(String(source.droneId), String(source.chatName));
    }
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-issue-detail={issue.number}>
      <div className="mx-auto flex max-w-3xl flex-col gap-5 px-5 py-4">
        <header className="flex flex-col gap-3">
          <div className="flex items-start gap-2">
            <span className="mt-1 shrink-0 font-mono text-12 text-[var(--muted)]">I-{issue.number}</span>
            {editingTitle ? (
              <input
                autoFocus
                defaultValue={issue.title}
                aria-label="Title"
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setEditingTitle(false);
                  if (event.key === 'Enter') {
                    const title = event.currentTarget.value.trim();
                    setEditingTitle(false);
                    if (title && title !== issue.title) run(issuesApi.update(issue.number, { title }));
                  }
                }}
                onBlur={(event) => {
                  const title = event.currentTarget.value.trim();
                  setEditingTitle(false);
                  if (title && title !== issue.title) run(issuesApi.update(issue.number, { title }));
                }}
                className="min-w-0 flex-1 rounded-[var(--radius-medium)] border border-[var(--accent-border)] bg-[var(--panel)] px-2 py-1 text-[16px] font-[var(--weight-semibold)] text-[var(--fg-strong)] outline-none"
              />
            ) : (
              <h2
                className="min-w-0 flex-1 cursor-text text-[16px] font-[var(--weight-semibold)] leading-snug text-[var(--fg-strong)]"
                onClick={() => setEditingTitle(true)}
                title="Click to rename"
              >
                {issue.title}
              </h2>
            )}
            {onClose ? <UiButton size="small" variant="ghost" onClick={onClose}>Close</UiButton> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-12 text-[var(--muted)]">
            <StatusSelect value={issue.status} onChange={(status) => run(issuesApi.update(issue.number, { status }))} />
            <ScopeSelect value={issueScopeKey(issue.scope)} onChange={(_key, scope) => scope && run(issuesApi.update(issue.number, { scope }))} />
            <PersonSelect title="Assigned to" value={actorValue(issue.assignee)} onChange={(assignee) => run(issuesApi.update(issue.number, { assignee }))} />
            <span className="ml-auto">
              Created by {actorLabel(issue.createdBy)} {relativeChangeRequestTime(issue.createdAt)}
            </span>
            <UiButton
              size="small"
              variant="ghost"
              onClick={async () => {
                const ok = await confirm({
                  title: `Delete I-${issue.number}?`,
                  message: 'It leaves every list; its home goes to the archive. Its number is not reused.',
                  confirmLabel: 'Delete',
                  destructive: true,
                });
                if (ok) run(issuesApi.remove([issue.number]).then(() => onClose?.()));
              }}
            >
              Delete
            </UiButton>
          </div>
        </header>
        {error ? <button type="button" onClick={() => setError(null)} className="text-left text-12 text-[var(--red)]">{error}</button> : null}

        <Section title="Description" aside={editingDescription ? null : <UiButton size="small" variant="ghost" onClick={() => setEditingDescription(true)}>Edit</UiButton>}>
          {editingDescription ? (
            <DescriptionEditor
              detail={detail}
              initial={issue.description}
              onCancel={() => setEditingDescription(false)}
              onSave={async (description) => {
                await issuesApi.update(issue.number, { description });
                setEditingDescription(false);
                announceIssuesChanged();
                reload();
              }}
            />
          ) : issue.description ? (
            <div className="dh-markdown min-w-0 text-13" onDoubleClick={() => setEditingDescription(true)}>
              <MarkdownMessage text={issue.description} resolveImageSrc={resolveImageSrc} />
            </div>
          ) : (
            <button type="button" onClick={() => setEditingDescription(true)} className="text-left text-12 text-[var(--muted-dim)] hover:text-[var(--muted)]">
              No description. Click to write one.
            </button>
          )}
        </Section>

        <Section title="Files">
          <HomeFiles detail={detail} revision={revision + reloads} />
        </Section>

        <Section title={`Comments${detail.threads.length ? ` · ${detail.threads.length}` : ''}`}>
          <AgentColorsProvider authors={detail.threads.flatMap((thread) => thread.comments.map((comment) => comment.author))}>
            <div className="flex flex-col gap-3">
              {detail.threads.map((thread) => (
                <CommentThreadFrame
                  key={thread.threadId}
                  threadId={thread.threadId}
                  comments={thread.comments}
                  resolved={thread.resolved}
                  resolvedBy={thread.resolvedBy}
                  adapter={adapter}
                  onChanged={() => {
                    announceIssuesChanged();
                    reload();
                  }}
                />
              ))}
              <CommentComposer
                placeholder="Comment"
                onSubmit={async (body) => {
                  await issuesApi.comment(issue.number, body);
                  announceIssuesChanged();
                  reload();
                }}
              />
            </div>
          </AgentColorsProvider>
        </Section>

        {detail.mentions.length ? (
          <Section title="Mentioned in">
            <div className="flex flex-col gap-1">
              {detail.mentions.map((mention) => (
                <button
                  key={`${mention.sourceKind}:${mention.sourceId}`}
                  type="button"
                  onClick={() => openMention(mention)}
                  className="flex items-center gap-2 rounded-[var(--radius-medium)] px-2 py-1 text-left text-12 text-[var(--fg-secondary)] hover:bg-[var(--hover)]"
                >
                  <span className="min-w-0 flex-1 truncate">{mention.sourceLabel}</span>
                  <span className="shrink-0 text-11 text-[var(--muted-dim)]">{relativeChangeRequestTime(mention.at)}</span>
                </button>
              ))}
            </div>
          </Section>
        ) : null}

        <Section title="History">
          <ol className="flex flex-col gap-1 text-12 text-[var(--muted)]">
            {detail.events.map((event) => (
              <li key={event.id}>
                <span className="text-[var(--fg-secondary)]">{actorLabel(event.actor)}</span> {eventText(event)}{' '}
                <span className="text-[var(--muted-dim)]" title={event.at}>{relativeChangeRequestTime(event.at)}</span>
              </li>
            ))}
          </ol>
          <span className="text-11 text-[var(--muted-dim)]">Scope: {scopeLabel(issue.scope)}</span>
        </Section>
      </div>
    </div>
  );
}
