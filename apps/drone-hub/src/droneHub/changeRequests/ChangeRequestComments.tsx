import React from 'react';
import type { ChangeRequestComment, ChangeRequestThreadView } from '@drone/hub-model/change-requests';

import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { UiToolbarButton } from '../../ui/components';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import {
  addChangeRequestComment,
  changeRequestImageResolver,
  editChangeRequestComment,
  listChangeRequestComments,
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
        <UiToolbarButton size="xsmall" tone="accent" active loading={busy} disabled={!body.trim()} onClick={() => void submit()}>
          {submitLabel}
        </UiToolbarButton>
        {onCancel ? (
          <UiToolbarButton size="xsmall" disabled={busy} onClick={onCancel}>
            Cancel
          </UiToolbarButton>
        ) : null}
        {error ? <span className="text-10 text-[var(--red)]">{error}</span> : null}
      </div>
    </div>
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
  // The Hub UI writes as the user; only those comments are editable here.
  const own = comment.author.kind === 'user' && comment.author.id === null && !comment.deleted;
  return (
    <div className="grid gap-1">
      <div className="flex min-w-0 items-baseline gap-2 text-10">
        <span className="font-[var(--weight-semibold)] text-[var(--fg-secondary)]">{comment.author.label}</span>
        <span className="text-[var(--muted-dim)]" title={comment.createdAt}>
          {relativeChangeRequestTime(comment.createdAt)}
          {comment.editedAt ? ' · edited' : ''}
        </span>
        {own && !editing ? (
          <span className="ml-auto flex gap-1">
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
        <MarkdownMessage text={comment.body} className="dh-markdown text-11" resolveImageSrc={resolveImageSrc} />
      )}
    </div>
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
  return (
    <div
      className={`grid gap-2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--surface-softest)] p-2.5 ${
        thread.resolved || outdated ? 'opacity-90' : ''
      }`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-10">
        {showLocation && location ? (
          <button
            type="button"
            className="min-w-0 truncate font-mono text-[var(--link)] hover:text-[var(--link-hover)]"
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
            Resolved{thread.resolvedBy ? ` by ${thread.resolvedBy.label}` : ''}
          </span>
        ) : null}
        {!expanded && first ? (
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-[var(--muted)] hover:text-[var(--fg-secondary)]"
            onClick={() => setExpanded(true)}
          >
            {first.author.label}: {first.deleted ? 'Comment deleted.' : first.body.split('\n')[0]}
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
        <>
          {outdated && thread.anchor.kind === 'lines' ? (
            <pre className="m-0 max-h-40 overflow-auto rounded bg-[var(--surface-inset)] px-2 py-1.5 font-mono text-10 text-[var(--muted)]">
              {thread.anchor.excerpt}
            </pre>
          ) : null}
          {thread.comments.map((comment) => (
            <CommentItem
              key={comment.id}
              requestNumber={thread.requestNumber}
              revision={thread.revision}
              comment={comment}
              onChanged={onChanged}
            />
          ))}
          {replying ? (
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
          ) : (
            <div className="flex gap-1.5">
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
        </>
      ) : null}
    </div>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
