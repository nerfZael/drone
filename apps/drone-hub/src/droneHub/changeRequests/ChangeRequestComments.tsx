import React from 'react';
import type {
  ChangeRequestActor,
  ChangeRequestComment,
  ChangeRequestCommentVersion,
  ChangeRequestThreadView,
} from '@drone/hub-model/change-requests';

import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { UiToolbarButton } from '../../ui/components';
import { chatLocationForId } from '../app/chat-identity';
import { requestOpenDroneChat } from '../app/open-drone-chat-request';
import { CollapsibleMarkdown } from '../chat/CollapsibleMarkdown';
import { plainMarkdownPreview } from '../requests/request-text';
import {
  addChangeRequestComment,
  changeRequestImageResolver,
  editChangeRequestComment,
  listChangeRequestComments,
  loadChangeRequestCommentVersions,
  resolveChangeRequestThread,
} from './change-request-api';
import { relativeChangeRequestTime } from './change-request-presentation';

/** Comment threads of a request, positioned on the viewed revision; reloads when reloadKey changes. */
export function useChangeRequestThreads(requestNumber: number, revision: number, reloadKey: unknown) {
  const [threads, setThreads] = React.useState<ChangeRequestThreadView[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => {
    let cancelled = false;
    listChangeRequestComments(requestNumber, revision)
      .then((loaded) => {
        if (cancelled) return;
        setThreads(loaded);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [requestNumber, revision, reloadKey, version]);
  const reload = React.useCallback(() => setVersion((value) => value + 1), []);
  return { threads, error, reload };
}

/** Where a thread is attached, as a short label: "src/app.ts:12-14", "src/app.ts", or nothing. */
export function threadLocationLabel(thread: ChangeRequestThreadView): string | null {
  const { anchor, position } = thread;
  if (anchor.kind === 'request') return null;
  if (anchor.kind === 'file') return anchor.path;
  const start = position.status === 'current' && position.startLine ? position.startLine : anchor.startLine;
  const end = position.status === 'current' && position.endLine ? position.endLine : anchor.endLine;
  const lines = start === end ? `${start}` : `${start}-${end}`;
  return `${anchor.path}:${anchor.side === 'old' ? 'old ' : ''}${lines}`;
}

export function CommentComposer({
  placeholder,
  submitLabel = 'Comment',
  autoFocus = false,
  initialBody = '',
  onSubmit,
  onCancel,
}: {
  placeholder: string;
  submitLabel?: string;
  autoFocus?: boolean;
  initialBody?: string;
  onSubmit: (body: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [body, setBody] = React.useState(initialBody);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submit = async () => {
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(body.trim());
      setBody('');
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-1.5">
      <textarea
        autoFocus={autoFocus}
        value={body}
        rows={3}
        placeholder={placeholder}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit();
          }
          if (event.key === 'Escape' && onCancel) onCancel();
        }}
        className="w-full resize-y rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-2.5 py-2 text-11 text-[var(--field-fg)] focus:border-[var(--accent-muted)] focus:outline-none"
      />
      <div className="flex items-center gap-1.5">
        {error ? <span className="min-w-0 truncate text-10 text-[var(--red)]">{error}</span> : null}
        <span className="ml-auto hidden text-9 text-[var(--muted-dim)] sm:inline">Ctrl+Enter to send</span>
        {onCancel ? (
          <UiToolbarButton size="xsmall" disabled={busy} onClick={onCancel}>
            Cancel
          </UiToolbarButton>
        ) : null}
        <UiToolbarButton size="xsmall" tone="accent" active loading={busy} disabled={!body.trim()} onClick={() => void submit()}>
          {submitLabel}
        </UiToolbarButton>
      </div>
    </div>
  );
}

/** Thread cards are solid so a collapsed comment can fade into them. */
const THREAD_BACKGROUND = 'color-mix(in srgb, var(--fg) 3%, var(--bg))';
/** Replies line up under the first comment's text (avatar 1.5rem + gap .625rem), with a rule to their left. */
const REPLY_INDENT = 'ml-[2.125rem] border-l-2 border-[var(--border-subtle)] pl-3';
const UUID_LABEL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//i;

/**
 * Who wrote a comment. A chat's name opens that chat, and its drone with it, even a change
 * request's hidden agent drone; once the chat is gone it is only a name.
 */
export function CommentAuthor({ author }: { author: ChangeRequestActor }) {
  const location = author.kind === 'chat' ? chatLocationForId(author.id) : null;
  const label = authorLabel(author, location);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {location ? (
        <button
          type="button"
          className="min-w-0 truncate font-[var(--weight-semibold)] text-[var(--fg)] hover:text-[var(--accent)] hover:underline"
          title={`Open ${label}`}
          onClick={() => requestOpenDroneChat(location.droneId, location.chatName, { keepWorkspace: true })}
        >
          {label}
        </button>
      ) : (
        <span className="min-w-0 truncate font-[var(--weight-semibold)] text-[var(--fg)]" title={author.label}>
          {label}
        </span>
      )}
      {author.kind === 'chat' ? (
        <span className="shrink-0 rounded-full border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-1.5 text-9 leading-4 text-[var(--accent)]">
          Agent
        </span>
      ) : null}
    </span>
  );
}

/** Older comments were labelled "<drone id>/<chat>": show the chat's current name, else the name it had. */
function authorLabel(author: ChangeRequestActor, location = author.kind === 'chat' ? chatLocationForId(author.id) : null) {
  if (!UUID_LABEL.test(author.label)) return author.label;
  return location?.chatName ?? author.label.replace(UUID_LABEL, '');
}

/** Theme colours agents are told apart by; red is left out, it reads as an error. */
const AGENT_COLORS = ['var(--accent)', 'var(--green)', 'var(--info)', 'var(--yellow)', 'var(--orange)'];

const agentKey = (author: ChangeRequestActor) => author.id ?? author.label;

/**
 * Colours for the agents of one conversation, in the order they first speak, so the first few
 * never share one. Outside such a conversation a chat's colour comes from its id.
 */
const AgentColorsContext = React.createContext<ReadonlyMap<string, string> | null>(null);

export function AgentColorsProvider({
  authors,
  children,
}: {
  authors: readonly ChangeRequestActor[];
  children: React.ReactNode;
}) {
  const keys = authors.filter((author) => author.kind === 'chat').map(agentKey);
  const signature = keys.join('\u0000');
  const colors = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const key of signature ? signature.split('\u0000') : []) {
      if (!map.has(key)) map.set(key, AGENT_COLORS[map.size % AGENT_COLORS.length]!);
    }
    return map;
  }, [signature]);
  return <AgentColorsContext.Provider value={colors}>{children}</AgentColorsContext.Provider>;
}

/** The same chat keeps its colour, so a page of agents can be scanned by who is talking. */
function agentColor(author: ChangeRequestActor, assigned: ReadonlyMap<string, string> | null): string {
  const key = agentKey(author);
  const color = assigned?.get(key);
  if (color) return color;
  let hash = 0;
  for (let index = 0; index < key.length; index++) hash = (hash * 31 + key.charCodeAt(index)) | 0;
  return AGENT_COLORS[Math.abs(hash) % AGENT_COLORS.length]!;
}

export function AuthorAvatar({ author }: { author: ChangeRequestActor }) {
  const assigned = React.useContext(AgentColorsContext);
  if (author.kind === 'chat') {
    const color = agentColor(author, assigned);
    return (
      <span
        aria-hidden="true"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border"
        style={{
          color,
          borderColor: `color-mix(in srgb, ${color} 45%, transparent)`,
          background: `color-mix(in srgb, ${color} 14%, var(--bg))`,
        }}
      >
        <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5">
          <rect x="3" y="5" width="10" height="8" rx="2" stroke="currentColor" strokeWidth="1.3" />
          <path d="M8 2.5V5M6 9h.01M10 9h.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-strong)] text-9 font-[var(--weight-semibold)] uppercase text-[var(--fg-secondary)]"
    >
      {author.label.trim().charAt(0) || '?'}
    </span>
  );
}

function CommentItem({
  requestNumber,
  revision,
  comment,
  onChanged,
}: {
  requestNumber: number;
  /** The thread's revision; relative images load from its files. */
  revision: number;
  comment: ChangeRequestComment;
  onChanged: () => void;
}) {
  const resolveImageSrc = React.useMemo(
    () => changeRequestImageResolver(requestNumber, revision),
    [requestNumber, revision],
  );
  const confirm = useAppConfirmDialog();
  const [editing, setEditing] = React.useState(false);
  const [showVersions, setShowVersions] = React.useState(false);
  // The Hub UI writes as the user; only those comments are editable here.
  const own = comment.author.kind === 'user' && comment.author.id === null && !comment.deleted;
  return (
    <div className="flex min-w-0 gap-2.5">
      <AuthorAvatar author={comment.author} />
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex min-h-6 min-w-0 items-center gap-2 text-11">
          <CommentAuthor author={comment.author} />
          <span className="shrink-0 text-[var(--muted-dim)]" title={comment.createdAt}>
            {relativeChangeRequestTime(comment.createdAt)}
            {comment.editedAt && !comment.editCount ? ' · edited' : ''}
          </span>
          {comment.editedAt && comment.editCount && !comment.deleted ? (
            // Edits keep the earlier text; the author's replies may answer a version that's gone from view.
            <span className="flex shrink-0 gap-1 text-[var(--muted-dim)]">
              <span aria-hidden="true">·</span>
              <button
                type="button"
                aria-expanded={showVersions}
                className="hover:text-[var(--fg-secondary)] hover:underline"
                onClick={() => setShowVersions((value) => !value)}
              >
                edited {relativeChangeRequestTime(comment.editedAt)}
                {comment.editCount === 1 ? '' : ` (${comment.editCount}×)`}
              </button>
            </span>
          ) : null}
          {own && !editing ? (
            <span className="ml-auto flex shrink-0 gap-2">
              <button type="button" className="text-[var(--muted)] hover:text-[var(--fg-secondary)]" onClick={() => setEditing(true)}>
                Edit
              </button>
              <button
                type="button"
                className="text-[var(--muted)] hover:text-[var(--red)]"
                onClick={async () => {
                  if (
                    !(await confirm({
                      title: 'Delete comment?',
                      message: 'Delete this comment? Replies to it stay.',
                      confirmLabel: 'Delete',
                      destructive: true,
                    }))
                  )
                    return;
                  await editChangeRequestComment(requestNumber, comment.id, { deleted: true });
                  onChanged();
                }}
              >
                Delete
              </button>
            </span>
          ) : null}
        </div>
        {comment.deleted ? (
          <div className="text-11 italic text-[var(--muted)]">Comment deleted.</div>
        ) : editing ? (
          <CommentComposer
            autoFocus
            placeholder="Edit comment"
            submitLabel="Save"
            initialBody={comment.body}
            onCancel={() => setEditing(false)}
            onSubmit={async (body) => {
              await editChangeRequestComment(requestNumber, comment.id, { body });
              setEditing(false);
              onChanged();
            }}
          />
        ) : (
          // Comment text at the UI size, not chat prose, and at a readable line length however wide the panel.
          <CollapsibleMarkdown
            text={comment.body}
            className="dh-markdown max-w-[var(--chat-prose-max)] !text-[length:var(--type-ui)] !leading-[1.6]"
            fadeTo={THREAD_BACKGROUND}
            maxHeightPx={280}
            collapseAfterLines={18}
            resolveImageSrc={resolveImageSrc}
          />
        )}
        {showVersions && !comment.deleted ? (
          <CommentVersions
            // A new edit reloads the list.
            key={comment.editedAt ?? ''}
            requestNumber={requestNumber}
            commentId={comment.id}
            resolveImageSrc={resolveImageSrc}
          />
        ) : null}
      </div>
    </div>
  );
}

/** A comment's earlier text, oldest first, under the current text. */
function CommentVersions({
  requestNumber,
  commentId,
  resolveImageSrc,
}: {
  requestNumber: number;
  commentId: string;
  resolveImageSrc: (src: string) => string | null;
}) {
  const [versions, setVersions] = React.useState<ChangeRequestCommentVersion[] | null>(null);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    let cancelled = false;
    loadChangeRequestCommentVersions(requestNumber, commentId)
      .then((next) => !cancelled && setVersions(next))
      .catch((cause) => !cancelled && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      cancelled = true;
    };
  }, [commentId, requestNumber]);
  if (error) return <p role="alert" className="text-10 text-[var(--red)]">{error}</p>;
  if (!versions) return <p className="text-10 text-[var(--muted-dim)]">Loading earlier versions…</p>;
  const earlier = versions.slice(0, -1);
  return (
    <ol className="mt-1 grid gap-3" aria-label="Earlier versions">
      {earlier.map((version, index) => (
        <li key={`${version.writtenAt}:${index}`} className="border-l-2 border-[var(--border-subtle)] pl-3">
          <div className="mb-1 text-10 text-[var(--muted-dim)]">
            {index === 0 ? 'Original' : `Version ${index + 1}`}, written {relativeChangeRequestTime(version.writtenAt)}
            {version.replacedAt ? `, replaced ${relativeChangeRequestTime(version.replacedAt)}` : ''}
          </div>
          <CollapsibleMarkdown
            text={version.body}
            className="dh-markdown max-w-[var(--chat-prose-max)] !text-[length:var(--type-ui)] !leading-[1.6] text-[var(--muted)]"
            fadeTo={THREAD_BACKGROUND}
            maxHeightPx={200}
            collapseAfterLines={12}
            resolveImageSrc={resolveImageSrc}
          />
        </li>
      ))}
    </ol>
  );
}

/**
 * One thread: its comments, a reply box, and resolve or reopen. Outdated
 * threads show the lines as they were when the thread started.
 */
export function CommentThread({
  thread,
  showLocation,
  onChanged,
  onOpenLocation,
}: {
  thread: ChangeRequestThreadView;
  showLocation: boolean;
  onChanged: () => void;
  onOpenLocation?: (thread: ChangeRequestThreadView) => void;
}) {
  const outdated = thread.position.status === 'outdated';
  const [expanded, setExpanded] = React.useState(!thread.resolved && !outdated);
  const [replying, setReplying] = React.useState(false);
  const location = threadLocationLabel(thread);
  const first = thread.comments[0];
  const open = !thread.resolved && !outdated;
  return (
    <div
      className="overflow-hidden rounded-[var(--radius-large)] border border-[var(--border-subtle)]"
      style={{ background: THREAD_BACKGROUND }}
    >
      {/* Every thread says up front where it is, whether it is open, and which revision it was written on. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-3 py-1.5 text-10">
        {showLocation && location ? (
          <button
            type="button"
            className="min-w-0 truncate rounded-[var(--radius-small)] bg-[var(--surface-strong)] px-1.5 py-0.5 font-mono text-9 text-[var(--link)] hover:text-[var(--link-hover)]"
            title={location}
            onClick={() => onOpenLocation?.(thread)}
          >
            {location}
          </button>
        ) : null}
        {outdated ? (
          <span className="rounded-full bg-[var(--yellow-subtle)] px-1.5 py-0.5 text-9 text-[var(--yellow)]">
            Outdated · revision {thread.revision}
          </span>
        ) : null}
        {thread.resolved ? (
          <span className="rounded-full bg-[var(--green-subtle)] px-1.5 py-0.5 text-9 text-[var(--green)]">
            Resolved{thread.resolvedBy ? ` by ${authorLabel(thread.resolvedBy)}` : ''}
          </span>
        ) : null}
        {open ? (
          <span className="rounded-full bg-[var(--info-subtle)] px-1.5 py-0.5 text-9 text-[var(--info)]">Open</span>
        ) : null}
        {!outdated ? <span className="text-9 text-[var(--muted-dim)]">revision {thread.revision}</span> : null}
        {!expanded && first ? (
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-[var(--muted)] hover:text-[var(--fg-secondary)]"
            onClick={() => setExpanded(true)}
          >
            {authorLabel(first.author)}: {first.deleted ? 'Comment deleted.' : plainMarkdownPreview(first.body)}
            {thread.comments.length > 1 ? ` (+${thread.comments.length - 1})` : ''}
          </button>
        ) : (
          <span className="flex-1" />
        )}
        {expanded && (thread.resolved || outdated) ? (
          <button type="button" className="text-[var(--muted)] hover:text-[var(--fg-secondary)]" onClick={() => setExpanded(false)}>
            Collapse
          </button>
        ) : null}
      </div>
      {expanded ? (
        <div className="grid gap-3 px-3 py-2.5">
          {outdated && thread.anchor.kind === 'lines' ? (
            <pre className="m-0 max-h-40 overflow-auto rounded bg-[var(--surface-inset)] px-2 py-1.5 font-mono text-10 text-[var(--muted)]">
              {thread.anchor.excerpt}
            </pre>
          ) : null}
          {thread.comments.map((comment, index) =>
            index === 0 ? (
              <CommentItem
                key={comment.id}
                requestNumber={thread.requestNumber}
                revision={thread.revision}
                comment={comment}
                onChanged={onChanged}
              />
            ) : (
              // Replies sit under the comment's text, on a line of their own, so they read as answers.
              <div key={comment.id} className={REPLY_INDENT}>
                <CommentItem
                  requestNumber={thread.requestNumber}
                  revision={thread.revision}
                  comment={comment}
                  onChanged={onChanged}
                />
              </div>
            ),
          )}
          {replying ? (
            <div className={REPLY_INDENT}>
              <CommentComposer
                autoFocus
                placeholder="Reply"
                submitLabel="Reply"
                onCancel={() => setReplying(false)}
                onSubmit={async (body) => {
                  await addChangeRequestComment(thread.requestNumber, { body, replyTo: thread.threadId });
                  setReplying(false);
                  onChanged();
                }}
              />
            </div>
          ) : (
            <div className="ml-[2.125rem] flex gap-1">
              <UiToolbarButton size="xsmall" onClick={() => setReplying(true)}>
                Reply
              </UiToolbarButton>
              <UiToolbarButton
                size="xsmall"
                onClick={async () => {
                  await resolveChangeRequestThread(thread.requestNumber, thread.threadId, !thread.resolved);
                  onChanged();
                }}
              >
                {thread.resolved ? 'Reopen' : 'Resolve'}
              </UiToolbarButton>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
