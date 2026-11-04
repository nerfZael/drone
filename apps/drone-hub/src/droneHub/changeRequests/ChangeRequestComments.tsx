import React from 'react';
import { ComposerHomeContext, uploadToHome, type ThingHome } from '../homes/home-attachments';
import { ChatInput, type ChatSendPayload } from '../chat/ChatInput';
import { LinkedFiles, type LinkedFilesSource } from '../channels/MessageFiles';
import { MentionAutocomplete, type MentionOption } from '../messages/MentionAutocomplete';
import { chatMentionLink } from '../messages/chat-mention-links';
import { useTopicsContext } from '../topics/TopicsContext';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import type {
  ChangeRequestActor,
  ChangeRequestComment,
  ChangeRequestCommentVersion,
  ChangeRequestThreadView,
} from '@drone/hub-model/change-requests';

import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import { UiButton } from '../../ui/components';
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

/**
 * A comment's composer: the composer chats and channels use (voice, live dictation, the full editor, file links and
 * attachments), set up for a comment. Files attached go into the thing's home when it is sent, and the comment shows
 * each (images inline). Enter sends, as everywhere; it takes Q, W, E and S once worked in.
 */
export function CommentComposer({
  placeholder,
  submitLabel = 'Comment',
  autoFocus = false,
  initialBody = '',
  home,
  draftKey,
  longForm = false,
  onSubmit,
  onCancel,
}: {
  placeholder: string;
  submitLabel?: string;
  autoFocus?: boolean;
  initialBody?: string;
  /** Where attached files go; the comment links them by name. Defaults to the view's ComposerHomeContext. */
  home?: ThingHome | null;
  /** Keeps an unsent comment across reloads, like a chat's draft. */
  draftKey?: string;
  /** Long text (a description): opens in the full editor, where Enter is a new line and Ctrl+Enter saves. */
  longForm?: boolean;
  onSubmit: (body: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const fallbackKey = React.useId();
  const key = `comment:${draftKey ?? fallbackKey}`;
  // A new comment's text is kept where chat and channel drafts are, so it survives a reload; an edit starts from the
  // comment and is not kept.
  const kept = useDroneHubUiStore((state) => (draftKey ? state.chatInputDrafts[key] : undefined));
  const setChatInputDraft = useDroneHubUiStore((state) => state.setChatInputDraft);
  const [local, setLocal] = React.useState(initialBody);
  const body = draftKey ? kept ?? '' : local;
  const setBody = React.useCallback(
    (next: string) => (draftKey ? setChatInputDraft(key, next) : setLocal(next)),
    [draftKey, key, setChatInputDraft],
  );
  const [error, setError] = React.useState<string | null>(null);
  const contextHome = React.useContext(ComposerHomeContext);
  const target = home === undefined ? contextHome : home;
  const { droneById } = useTopicsContext();
  // Any agent chat can be mentioned: the mention is a link to it, and it hears of the comment if it is subscribed
  // (a mention subscribes it to this thing's mentions when it is not).
  const mentionOptions = React.useCallback((query: string): MentionOption[] => {
    const q = query.toLowerCase();
    const out: MentionOption[] = [];
    for (const drone of Object.values(droneById)) {
      for (const [chatName, chatId] of Object.entries(drone.chatIds ?? {})) {
        if (!chatId) continue;
        const haystack = `${chatName} ${drone.name}`.toLowerCase();
        if (q && !haystack.split(/[\s/]+/).some((word) => word.startsWith(q)) && !haystack.includes(q)) continue;
        out.push({ key: chatId, label: chatName, detail: drone.name, insert: chatMentionLink(chatName, chatId) });
      }
    }
    return out.sort((a, b) => Number(!a.label.toLowerCase().startsWith(q)) - Number(!b.label.toLowerCase().startsWith(q)) || a.label.localeCompare(b.label)).slice(0, 8);
  }, [droneById]);
  return (
    <MentionAutocomplete draft={body} setDraft={setBody} options={mentionOptions} title="Chats">
    <div
      data-composer-scope=""
      data-comment-composer=""
      className="[&_.dh-chat-composer]:px-0 [&_.dh-chat-composer]:pb-0"
      onKeyDown={(event) => {
        // Escape leaves an edit or a reply, unless the composer used it (a recording, a menu).
        if (event.key === 'Escape' && onCancel && !event.defaultPrevented) onCancel();
      }}
    >
      <ChatInput
        resetKey={key}
        {...(draftKey ? { draftPersistenceKey: key } : {})}
        focusTargetId={key}
        droneName="comment"
        placeholder={placeholder}
        promptError={error}
        waiting={false}
        autoFocus={autoFocus}
        sendLabel={submitLabel}
        startInEditorMode={longForm}
        mentionOptions={mentionOptions}
        draftValue={body}
        onDraftValueChange={setBody}
        attachmentsEnabled={Boolean(target)}
        attachmentMode="files"
        composerTopAction={onCancel ? (
          <span className="flex w-full items-center justify-end">
            <UiButton size="small" variant="ghost" onClick={onCancel}>Cancel</UiButton>
          </span>
        ) : undefined}
        onSend={async (payload) => {
          const text = payload.prompt.trim();
          if (!text && !payload.attachments.length) return false;
          setError(null);
          try {
            // Attached files are kept in the home, beside the thing they are about, and linked from the comment.
            const files = target ? await saveAttachmentsToHome(target, payload.attachments) : '';
            await onSubmit(files ? (text ? `${text}\n\n${files}` : files) : text);
            setBody('');
            return true;
          } catch (cause: unknown) {
            setError(errorMessage(cause));
            return false;
          }
        }}
      />
    </div>
    </MentionAutocomplete>
  );
}

/** Composer attachments into a home: each saved under its name (or a free one), as Markdown that shows it. */
async function saveAttachmentsToHome(home: ThingHome, attachments: ChatSendPayload['attachments']): Promise<string> {
  const lines: string[] = [];
  for (const attachment of attachments) {
    if (typeof attachment.dataBase64 !== 'string') throw new Error(`${attachment.name} could not be read; attach it again.`);
    const bytes = Uint8Array.from(atob(attachment.dataBase64), (char) => char.charCodeAt(0));
    const name = await uploadToHome(home, new File([bytes], attachment.name, { type: attachment.mime }));
    // encodeURI leaves parentheses, which would end the Markdown link early.
    const link = encodeURI(name).replace(/\(/g, '%28').replace(/\)/g, '%29');
    lines.push(attachment.mime.startsWith('image/') || attachment.mime.startsWith('video/') ? `![${name}](${link})` : `[${name}](${link})`);
  }
  return lines.join('\n');
}

/** Thread cards are solid so a collapsed comment can fade into them. */
const THREAD_BACKGROUND = 'color-mix(in srgb, var(--fg) 3%, var(--bg))';
const UUID_LABEL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//i;

/**
 * Who wrote a comment. A chat's name opens that chat, and its drone with it, even a change
 * request's hidden agent drone; once the chat is gone it is only a name.
 */
/**
 * The drone of the request being shown: its chats go by their own name ("MCP Server", not
 * "MCP Server · StorySpark"); chats of other drones keep theirs.
 */
export const RequestDroneContext = React.createContext<string>('');

export function CommentAuthor({ author, badge = true }: { author: ChangeRequestActor; badge?: boolean }) {
  const location = author.kind === 'chat' ? chatLocationForId(author.id) : null;
  const droneName = React.useContext(RequestDroneContext);
  const fullLabel = authorLabel(author, location);
  const suffix = ` · ${droneName}`;
  const label = droneName && fullLabel.endsWith(suffix) ? fullLabel.slice(0, -suffix.length) : fullLabel;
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
      {author.kind === 'chat' && badge ? (
        <span className="shrink-0 rounded-[var(--radius-small)] bg-[var(--surface-strong)] px-1.5 text-micro leading-4 text-[var(--muted)]">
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

/**
 * What a comment thread does with its comments, for whatever it is on (a change request, an issue): the thread view is
 * the same, the requests differ.
 */
export type CommentThreadAdapter = {
  reply: (threadId: string, body: string) => Promise<unknown>;
  edit: (commentId: string, body: string) => Promise<unknown>;
  remove: (commentId: string) => Promise<unknown>;
  resolve: (threadId: string, resolved: boolean) => Promise<unknown>;
  versions: (commentId: string) => Promise<ChangeRequestCommentVersion[]>;
  /** Where relative images in comments load from. */
  resolveImageSrc: (src: string) => string | null;
  /** Where its comments' linked workspace files are kept: their chips show under each comment. */
  linkSource?: LinkedFilesSource;
};

/** A comment as the thread view shows it: a change request's, or a discussion's. */
export type ThreadComment = Pick<ChangeRequestComment, 'id' | 'body' | 'createdAt' | 'editedAt' | 'deleted'> & {
  author: ChangeRequestActor;
  editCount?: number | null;
};

function CommentItem({
  adapter,
  comment,
  onChanged,
}: {
  adapter: CommentThreadAdapter;
  comment: ThreadComment;
  onChanged: () => void;
}) {
  const resolveImageSrc = adapter.resolveImageSrc;
  const confirm = useAppConfirmDialog();
  const [editing, setEditing] = React.useState(false);
  const [showVersions, setShowVersions] = React.useState(false);
  // The Hub UI writes as the user; only those comments are editable here.
  const own = comment.author.kind === 'user' && comment.author.id === null && !comment.deleted;
  return (
    <div className="group/comment flex min-w-0 gap-3 px-4 py-3.5">
      <AuthorAvatar author={comment.author} />
      <div className="min-w-0 flex-1">
        <div className="flex h-6 min-w-0 items-center gap-2 text-ui">
          <CommentAuthor author={comment.author} />
          <span className="shrink-0 text-caption text-[var(--muted-dim)]" title={comment.createdAt}>
            {relativeChangeRequestTime(comment.createdAt)}
            {comment.editedAt && !comment.editCount ? ' · edited' : ''}
          </span>
          {comment.editedAt && comment.editCount && !comment.deleted ? (
            // Edits keep the earlier text; the author's replies may answer a version that's gone from view.
            <button
              type="button"
              aria-expanded={showVersions}
              className="shrink-0 text-caption text-[var(--muted-dim)] hover:text-[var(--fg-secondary)] hover:underline"
              onClick={() => setShowVersions((value) => !value)}
            >
              · edited {relativeChangeRequestTime(comment.editedAt)}
              {comment.editCount === 1 ? '' : ` (${comment.editCount}×)`}
            </button>
          ) : null}
          {own && !editing ? (
            <span className="ml-auto flex shrink-0 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/comment:opacity-100">
              <CommentAction label="Edit comment" onClick={() => setEditing(true)}>
                <PencilIcon />
              </CommentAction>
              <CommentAction
                label="Delete comment"
                danger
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
                  await adapter.remove(comment.id);
                  onChanged();
                }}
              >
                <TrashIcon />
              </CommentAction>
            </span>
          ) : null}
        </div>
        <div className="mt-1">
          {comment.deleted ? (
            <div className="text-ui italic text-[var(--muted)]">Comment deleted.</div>
          ) : editing ? (
            <CommentComposer
              autoFocus
              placeholder="Edit comment"
              submitLabel="Save"
              initialBody={comment.body}
              onCancel={() => setEditing(false)}
              onSubmit={async (body) => {
                await adapter.edit(comment.id, body);
                setEditing(false);
                onChanged();
              }}
            />
          ) : (
            // Comment text at the UI size, not chat prose, and at a readable line length however wide the panel.
            <CollapsibleMarkdown
              text={comment.body}
              className="dh-markdown dh-cr-comment max-w-[var(--chat-prose-max)] !text-ui !leading-[1.6]"
              fadeTo={THREAD_BACKGROUND}
              maxHeightPx={280}
              collapseAfterLines={18}
              resolveImageSrc={resolveImageSrc}
            />
          )}
          {!editing && !comment.deleted && adapter.linkSource ? (
            <LinkedFiles source={adapter.linkSource} messageId={comment.id} text={comment.body} />
          ) : null}
        </div>
        {showVersions && !comment.deleted ? (
          <CommentVersions
            // A new edit reloads the list.
            key={comment.editedAt ?? ''}
            adapter={adapter}
            commentId={comment.id}
          />
        ) : null}
      </div>
    </div>
  );
}

function CommentAction({
  label,
  danger = false,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex h-6 w-6 items-center justify-center rounded-[var(--radius-small)] text-[var(--muted)] hover:bg-[var(--hover)] ${
        danger ? 'hover:text-[var(--red)]' : 'hover:text-[var(--fg-secondary)]'
      }`}
    >
      {children}
    </button>
  );
}

/** A comment's earlier text, oldest first, under the current text. */
function CommentVersions({
  adapter,
  commentId,
}: {
  adapter: CommentThreadAdapter;
  commentId: string;
}) {
  const resolveImageSrc = adapter.resolveImageSrc;
  const [versions, setVersions] = React.useState<ChangeRequestCommentVersion[] | null>(null);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    let cancelled = false;
    adapter.versions(commentId)
      .then((next) => !cancelled && setVersions(next))
      .catch((cause) => !cancelled && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      cancelled = true;
    };
    // The adapter is rebuilt with its thread; the comment decides what is read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentId]);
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
            className="dh-markdown dh-cr-comment max-w-[var(--chat-prose-max)] !text-ui !leading-[1.6] text-[var(--muted)]"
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

/** A change request thread's requests, for the thread view. */
export function changeRequestThreadAdapter(requestNumber: number, revision: number): CommentThreadAdapter {
  return {
    reply: (threadId, body) => addChangeRequestComment(requestNumber, { body, replyTo: threadId }),
    edit: (commentId, body) => editChangeRequestComment(requestNumber, commentId, { body }),
    remove: (commentId) => editChangeRequestComment(requestNumber, commentId, { deleted: true }),
    resolve: (threadId, resolved) => resolveChangeRequestThread(requestNumber, threadId, resolved),
    versions: (commentId) => loadChangeRequestCommentVersions(requestNumber, commentId),
    resolveImageSrc: changeRequestImageResolver(requestNumber, revision),
    linkSource: { kind: 'change-request', id: requestNumber },
  };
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
  const location = threadLocationLabel(thread);
  const adapter = React.useMemo(
    () => changeRequestThreadAdapter(thread.requestNumber, thread.revision),
    [thread.requestNumber, thread.revision],
  );
  return (
    <CommentThreadFrame
      threadId={thread.threadId}
      comments={thread.comments}
      resolved={thread.resolved}
      resolvedBy={thread.resolvedBy}
      closed={outdated}
      adapter={adapter}
      onChanged={onChanged}
      leading={
        <>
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
            <ThreadChip tone="warning" title={`Written on revision ${thread.revision}; the lines have changed since`}>
              Outdated
            </ThreadChip>
          ) : null}
        </>
      }
      trailing={<span className="shrink-0 text-[var(--muted-dim)]">revision {thread.revision}</span>}
      beforeComments={
        outdated && thread.anchor.kind === 'lines' ? (
          <pre className="m-0 max-h-40 overflow-auto border-b border-[var(--border-subtle)] bg-[var(--surface-inset)] px-4 py-2 font-mono text-caption text-[var(--muted)]">
            {thread.anchor.excerpt}
          </pre>
        ) : null
      }
    />
  );
}

/**
 * A comment thread, on whatever has them: it says up front whether it is open, lists its comments one under the other,
 * and has a reply box and Resolve or Reopen. `leading` and `trailing` add to its header (where it is, which revision);
 * `closed` folds it like a resolved thread (an outdated one).
 */
export function CommentThreadFrame({
  threadId,
  comments,
  resolved,
  resolvedBy,
  closed = false,
  adapter,
  onChanged,
  leading,
  trailing,
  beforeComments,
}: {
  threadId: string;
  comments: ThreadComment[];
  resolved: boolean;
  resolvedBy: ChangeRequestActor | null;
  closed?: boolean;
  adapter: CommentThreadAdapter;
  onChanged: () => void;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  beforeComments?: React.ReactNode;
}) {
  const [expanded, setExpanded] = React.useState(!resolved && !closed);
  const [replying, setReplying] = React.useState(false);
  const first = comments[0];
  const open = !resolved && !closed;
  return (
    <div
      className="overflow-hidden rounded-[var(--radius-large)] border border-[var(--border-subtle)]"
      style={{ background: THREAD_BACKGROUND }}
    >
      {/* Every thread says up front where it is, whether it is open, and which revision it was written on. */}
      <div
        className={`flex min-h-9 min-w-0 flex-wrap items-center gap-2 px-4 py-1.5 text-caption ${expanded ? 'border-b border-[var(--border-subtle)]' : ''}`}
      >
        {leading}
        {resolved ? (
          <ThreadChip tone="success" title={resolvedBy ? `Resolved by ${authorLabel(resolvedBy)}` : 'Resolved'}>
            Resolved
          </ThreadChip>
        ) : null}
        {open ? <ThreadChip tone="info">Open</ThreadChip> : null}
        {!expanded && first ? (
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-[var(--muted)] hover:text-[var(--fg-secondary)]"
            onClick={() => setExpanded(true)}
          >
            <span className="font-[var(--weight-medium)] text-[var(--fg-secondary)]">{authorLabel(first.author)}</span>
            <span className="text-[var(--muted-dim)]"> · </span>
            {first.deleted ? 'Comment deleted.' : plainMarkdownPreview(first.body)}
          </button>
        ) : (
          <span className="flex-1" />
        )}
        {!expanded && comments.length > 1 ? (
          <span className="shrink-0 tabular-nums text-[var(--muted-dim)]">
            {comments.length - 1} {comments.length === 2 ? 'reply' : 'replies'}
          </span>
        ) : null}
        {trailing}
        {expanded && (resolved || closed) ? (
          <button
            type="button"
            className="shrink-0 rounded-[var(--radius-small)] px-1.5 py-0.5 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
            onClick={() => setExpanded(false)}
          >
            Collapse
          </button>
        ) : null}
      </div>
      {expanded ? (
        <>
          {beforeComments}
          {/* The chain: every comment the same way, one under the other, a rule between. */}
          <div className="divide-y divide-[var(--border-subtle)]">
            {comments.map((comment) => (
              <CommentItem key={comment.id} adapter={adapter} comment={comment} onChanged={onChanged} />
            ))}
          </div>
          <div className="flex items-start gap-2 border-t border-[var(--border-subtle)] px-4 py-2.5">
            {replying ? (
              <div className="min-w-0 flex-1">
                <CommentComposer
                  autoFocus
                  placeholder="Reply"
                  submitLabel="Reply"
                  onCancel={() => setReplying(false)}
                  onSubmit={async (body) => {
                    await adapter.reply(threadId, body);
                    setReplying(false);
                    onChanged();
                  }}
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setReplying(true)}
                className="flex h-8 min-w-0 flex-1 items-center rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-left text-ui text-[var(--muted-dim)] hover:border-[var(--border)] hover:text-[var(--muted)]"
              >
                Reply…
              </button>
            )}
            {!replying ? (
              <UiButton
                size="small"
                variant={resolved ? 'ghost' : 'secondary'}
                className="h-8"
                leadingIcon={resolved ? undefined : <CheckIcon />}
                onClick={async () => {
                  await adapter.resolve(threadId, !resolved);
                  onChanged();
                }}
              >
                {resolved ? 'Reopen' : 'Resolve'}
              </UiButton>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

function ThreadChip({
  tone,
  title,
  children,
}: {
  tone: 'success' | 'warning' | 'info';
  title?: string;
  children: React.ReactNode;
}) {
  const classes = {
    success: 'bg-[var(--green-subtle)] text-[var(--green)]',
    warning: 'bg-[var(--yellow-subtle)] text-[var(--yellow)]',
    info: 'bg-[var(--info-subtle)] text-[var(--info)]',
  }[tone];
  return (
    <span className={`inline-flex h-5 shrink-0 items-center rounded-full px-2 text-micro font-[var(--weight-medium)] ${classes}`} title={title}>
      {children}
    </span>
  );
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <path d="M10.5 2.5 13.5 5.5 6 13H3v-3l7.5-7.5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <path d="m3.5 8.5 3 3 6-7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
