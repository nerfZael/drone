import React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatWorkspaceLink, workspaceLinkPath } from '@drone/assistant-chat';
import { UiButton, UiDialog, UiInput, UiMenuSelect } from '../../ui/components';
import { requestJson } from '../http';
import { formatBytes } from '../app/selected-drone-workspace-utils';
import { droneHomePath } from '../app/helpers';
import type { DroneSummary } from '../types';
import { AttachmentViewerDialog, type ViewedAttachment } from '../media/AttachmentViewerDialog';
import { loadBrowsableWorkspaces, type BrowsableWorkspace } from '../workspaces/workspaces-client';
import { openWorkspaceLink } from '../workspaces/workspace-links';
import { freeNameInFolder } from '../homes/home-attachments';
import { fetchLinkStates, grantLinkAccess, type ChannelAttachment, type ChannelLink, type ChannelLinkState, type ChannelMessage } from './channels-api';

/** A file of a message that can be looked at or kept: an attachment, or the copy of a linked file. */
export type MessageFile = { name: string; url: string; kind: 'image' | 'text' | 'file'; /** Shown in the viewer, when not its name. */ label?: string };

const chip =
  'inline-flex h-8 max-w-[26rem] items-center gap-2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-alt)] px-2.5 text-12 text-[var(--fg-secondary)]';
const iconButton =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-small)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]';
const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

function FileIcon({ text }: { text?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" {...stroke}>
      <path d="M4 1.75h5l3 3v9.5H4z" />
      <path d="M9 1.75v3h3" />
      {text ? <path d="M6 8h4M6 10.5h4" /> : null}
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" {...stroke}>
      <path d="M6.5 9.5a2.5 2.5 0 0 0 3.5 0l2.25-2.25a2.5 2.5 0 0 0-3.5-3.5L8 4.5" />
      <path d="M9.5 6.5a2.5 2.5 0 0 0-3.5 0L3.75 8.75a2.5 2.5 0 0 0 3.5 3.5L8 11.5" />
    </svg>
  );
}

export function SaveIcon() {
  // A folder taking a file in: kept in a workspace, not downloaded.
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" {...stroke}>
      <path d="M1.75 4.25v8h12.5v-6.5H8L6.5 4.25z" />
      <path d="M8 7v3.75M6.25 9.25 8 11l1.75-1.75" />
    </svg>
  );
}

function CopyIcon() {
  // A clock: the file as it was when sent.
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" {...stroke}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 5v3.25l2 1.25" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" {...stroke}>
      <path d="M8 2.25 14.25 13H1.75z" />
      <path d="M8 6.5v3M8 11.25h.01" />
    </svg>
  );
}

function viewed(file: MessageFile): ViewedAttachment | null {
  if (file.kind === 'image') return { kind: 'image', name: file.label ?? file.name, src: file.url };
  if (file.kind === 'text') {
    return {
      kind: 'text',
      name: file.label ?? file.name,
      loadText: async () => {
        const response = await fetch(file.url);
        if (!response.ok) throw new Error(`${file.name} could not be loaded (${response.status}).`);
        return response.text();
      },
    };
  }
  return null;
}

/**
 * Files a message carries: what was attached (images shown, text opened read-only, other files saved), and the
 * workspace files its text links to (opened live, with whether they changed since, who cannot open them, and the copy
 * kept when it was sent). Each can be kept in a workspace.
 */
export function MessageFiles({ channelId, message, droneById }: {
  channelId: string;
  message: ChannelMessage;
  droneById?: Readonly<Record<string, DroneSummary>>;
}) {
  const [viewing, setViewing] = React.useState<ViewedAttachment | null>(null);
  const [saving, setSaving] = React.useState<MessageFile | null>(null);
  const attachments = message.attachments ?? [];
  const links = message.links ?? [];
  if (!attachments.length && !links.length) return null;
  const open = (file: MessageFile) => {
    const view = viewed(file);
    if (view) setViewing(view);
    else window.open(file.url, '_blank', 'noopener,noreferrer');
  };
  return (
    <div className="mt-1.5 flex flex-col gap-1.5" data-channel-files="">
      {attachments.length ? <Attachments attachments={attachments} onOpen={open} onSave={setSaving} /> : null}
      {links.length ? <ChannelLinks channelId={channelId} messageId={message.id} links={links} onOpenCopy={open} onSave={setSaving} /> : null}
      {viewing ? <AttachmentViewerDialog attachment={viewing} onClose={() => setViewing(null)} /> : null}
      {saving ? <SaveToWorkspaceDialog file={saving} droneById={droneById ?? {}} onClose={() => setSaving(null)} /> : null}
    </div>
  );
}

/** Where a message is: an issue's or a change request's (by number), or a chat's (by id: its prompts). */
export type LinkedFilesSource = { kind: 'issue' | 'change-request' | 'chat'; id: string | number };

/**
 * The workspace files a comment or description links to, as channel messages show theirs. Only asks the Hub when the
 * text has a workspace link.
 */
export function LinkedFiles({ source, messageId, text, droneById }: {
  source: LinkedFilesSource;
  messageId: string;
  text: string;
  droneById?: Readonly<Record<string, DroneSummary>>;
}) {
  const [viewing, setViewing] = React.useState<ViewedAttachment | null>(null);
  const [saving, setSaving] = React.useState<MessageFile | null>(null);
  const linked = text.includes('workspace://');
  const found = useQuery({
    queryKey: ['message-links', source.kind, source.id, messageId, text],
    queryFn: ({ signal }) =>
      requestJson<{ links: ChannelLink[]; states?: ChannelLinkState[] }>(
        `/api/message-links/${source.kind}/${encodeURIComponent(String(source.id))}/${encodeURIComponent(messageId)}?states=1`,
        { signal },
      ),
    enabled: linked,
    staleTime: 30_000,
    // A message just sent may be shown before its links are recorded (a chat's prompt records them after it goes):
    // asked again a few times until they are.
    refetchInterval: (query) => (query.state.data?.links.length || query.state.dataUpdateCount >= 5 ? false : 2_000),
  });
  if (!linked || !found.data?.links.length) return null;
  const open = (file: MessageFile) => {
    const view = viewed(file);
    if (view) setViewing(view);
    else window.open(file.url, '_blank', 'noopener,noreferrer');
  };
  return (
    <div className="mt-1.5 flex flex-col gap-1.5" data-linked-files="">
      <Links links={found.data.links} states={found.data.states} onOpenCopy={open} onSave={setSaving} />
      {viewing ? <AttachmentViewerDialog attachment={viewing} onClose={() => setViewing(null)} /> : null}
      {saving ? <SaveToWorkspaceDialog file={saving} droneById={droneById ?? {}} onClose={() => setSaving(null)} /> : null}
    </div>
  );
}

function Attachments({ attachments, onOpen, onSave }: {
  attachments: readonly ChannelAttachment[];
  onOpen: (file: MessageFile) => void;
  onSave: (file: MessageFile) => void;
}) {
  const images = attachments.filter((attachment) => attachment.kind === 'image');
  const files = attachments.filter((attachment) => attachment.kind !== 'image');
  return (
    <div className="flex flex-col gap-1.5" data-channel-attachments="">
      {images.length ? (
        <div className="flex flex-wrap items-start gap-1.5">
          {images.map((attachment) => (
            <div key={attachment.fileName} className="group/file relative">
              <button
                type="button"
                onClick={() => onOpen(attachment)}
                title={`${attachment.name} · ${formatBytes(attachment.size)}`}
                className="block overflow-hidden rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-alt)]"
              >
                <img src={attachment.url} alt={attachment.name} loading="lazy" className="block max-h-60 max-w-[min(24rem,100%)] object-contain" />
              </button>
              <button
                type="button"
                onClick={() => onSave(attachment)}
                className={`${iconButton} absolute right-1 top-1 bg-[var(--panel-raised)] opacity-0 shadow-[var(--shadow-menu)] group-hover/file:opacity-100 focus-visible:opacity-100`}
                title={`Save ${attachment.name} to a workspace`}
                aria-label={`Save ${attachment.name} to a workspace`}
              >
                <SaveIcon />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {files.length ? (
        <div className="flex flex-wrap gap-1.5">
          {files.map((attachment) => (
            <span key={attachment.fileName} className={`${chip} pr-1`}>
              <button
                type="button"
                onClick={() => onOpen(attachment)}
                title={attachment.kind === 'text' ? `Open ${attachment.name}` : `Download ${attachment.name}`}
                className="inline-flex min-w-0 items-center gap-2 hover:text-[var(--fg)]"
              >
                <FileIcon text={attachment.kind === 'text'} />
                <span className="min-w-0 truncate">{attachment.name}</span>
                <span className="shrink-0 text-11 tabular-nums text-[var(--muted-dim)]">{formatBytes(attachment.size)}</span>
              </button>
              <button type="button" onClick={() => onSave(attachment)} className={iconButton} title={`Save ${attachment.name} to a workspace`} aria-label={`Save ${attachment.name} to a workspace`}>
                <SaveIcon />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function useLinkStates(channelId: string, messageId: string) {
  return useQuery({
    queryKey: ['channel-link-states', channelId, messageId],
    queryFn: ({ signal }) => fetchLinkStates(channelId, messageId, signal),
    staleTime: 30_000,
  });
}

/** A channel message's links, with who in the channel cannot open each and a way to give them Read. */
function ChannelLinks({ channelId, messageId, links, onOpenCopy, onSave }: {
  channelId: string;
  messageId: string;
  links: readonly ChannelLink[];
  onOpenCopy: (file: MessageFile) => void;
  onSave: (file: MessageFile) => void;
}) {
  const states = useLinkStates(channelId, messageId);
  const queryClient = useQueryClient();
  const give = async (link: ChannelLink, state: ChannelLinkState) => {
    try {
      for (const member of state.cannotOpen) await grantLinkAccess(channelId, messageId, link.index, member.chatId);
    } finally {
      await queryClient.invalidateQueries({ queryKey: ['channel-link-states', channelId, messageId] });
    }
  };
  return <Links links={links} states={states.data} onGive={give} onOpenCopy={onOpenCopy} onSave={onSave} />;
}

/**
 * The workspace files a message's text links to: open live, "changed" since it was sent, "copy only" once gone, the
 * copy kept when it was sent, and (where the place has members) who cannot open it, with a way to give them Read.
 */
function Links({ links, states, onGive, onOpenCopy, onSave }: {
  links: readonly ChannelLink[];
  states: readonly ChannelLinkState[] | undefined;
  onGive?: (link: ChannelLink, state: ChannelLinkState) => Promise<void>;
  onOpenCopy: (file: MessageFile) => void;
  onSave: (file: MessageFile) => void;
}) {
  const [granting, setGranting] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const give = async (link: ChannelLink, state: ChannelLinkState) => {
    if (!onGive) return;
    setError(null);
    setGranting(String(link.index));
    try {
      await onGive(link, state);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setGranting(null);
    }
  };
  return (
    <div className="flex flex-col gap-1" data-channel-links="">
      <div className="flex flex-wrap gap-1.5">
        {links.map((link) => {
          const state = states?.find((item) => item.index === link.index);
          const gone = Boolean(link.unavailable) || state?.live === 'missing';
          const copy: MessageFile | null = link.copyUrl ? { name: link.name, label: `${link.name} (as sent)`, url: link.copyUrl, kind: link.copyKind ?? 'file' } : null;
          const where = link.workspaceName ? `${link.workspaceName}${link.path ? ` / ${link.path}` : ''}` : link.link;
          const cannotOpen = state?.cannotOpen ?? [];
          return (
            <span key={link.index} className={`${chip} pr-1`} data-channel-link={link.link}>
              <button
                type="button"
                onClick={() => (gone ? copy && onOpenCopy(copy) : openWorkspaceLink(link.link))}
                disabled={gone && !copy}
                title={
                  gone
                    ? `${where}: ${state?.error ?? link.unavailable ?? 'cannot be read now'}${copy ? '. Opens the copy from when it was sent.' : ''}`
                    : `Open ${where}${state?.live === 'changed' ? ' (changed since it was sent)' : ''}`
                }
                className="inline-flex min-w-0 items-center gap-2 hover:text-[var(--fg)] disabled:cursor-default disabled:opacity-60"
              >
                <LinkIcon />
                {/* The file's name keeps its room; its workspace gives way first. */}
                <span className={`min-w-0 max-w-[14rem] shrink-0 truncate ${gone ? 'line-through decoration-[var(--muted-dim)]' : ''}`}>{link.name}</span>
                {link.workspaceName ? <span className="min-w-0 shrink truncate text-11 text-[var(--muted-dim)]">{link.workspaceName}</span> : null}
                {state?.live === 'changed' ? <span className="shrink-0 text-11 text-[var(--accent)]">changed</span> : null}
                {gone ? <span className="shrink-0 text-11 text-[var(--muted)]">{copy ? 'copy only' : 'unavailable'}</span> : null}
              </button>
              {cannotOpen.length && state ? (
                <button
                  type="button"
                  onClick={() => void give(link, state)}
                  disabled={granting !== null}
                  className={`${iconButton} text-[var(--yellow)] hover:text-[var(--yellow)]`}
                  title={`${cannotOpen.map((member) => `@${member.handle}`).join(', ')} cannot open this live (no access to ${link.workspaceName ?? 'its workspace'}) ${
                    copy ? `and get${cannotOpen.length === 1 ? 's' : ''} the copy from when it was sent` : 'and no copy was kept'
                  }. Click to give ${cannotOpen.length === 1 ? 'it' : 'them'} Read access to ${link.workspaceName ?? 'the workspace'}.`}
                  aria-label={`Give ${cannotOpen.map((member) => member.handle).join(', ')} Read access to ${link.workspaceName ?? 'the workspace'}`}
                >
                  <WarningIcon />
                </button>
              ) : null}
              {copy && !gone ? (
                <button type="button" onClick={() => onOpenCopy(copy)} className={iconButton} title="The copy from when it was sent" aria-label={`Open the copy of ${link.name} from when it was sent`}>
                  <CopyIcon />
                </button>
              ) : null}
              {copy ? (
                <button type="button" onClick={() => onSave(copy)} className={iconButton} title={`Save the copy of ${link.name} to a workspace`} aria-label={`Save the copy of ${link.name} to a workspace`}>
                  <SaveIcon />
                </button>
              ) : null}
            </span>
          );
        })}
      </div>
      {error ? <span className="text-11 text-[var(--red)]" role="alert">{error}</span> : null}
    </div>
  );
}

/** Keeps a message's file in a workspace on this device: which one, the folder, and its name there. */
export function SaveToWorkspaceDialog({ file, droneById, onClose }: {
  file: MessageFile;
  droneById: Readonly<Record<string, DroneSummary>>;
  onClose: () => void;
}) {
  const [workspaces, setWorkspaces] = React.useState<BrowsableWorkspace[]>([]);
  const [browseId, setBrowseId] = React.useState('');
  const [folder, setFolder] = React.useState('');
  const [name, setName] = React.useState(file.name);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const rootOf = React.useCallback((workspace: BrowsableWorkspace | undefined) => {
    if (!workspace) return '';
    if (workspace.kind === 'folder') return workspace.path ?? '';
    const drone = workspace.droneId ? droneById[workspace.droneId] : undefined;
    return drone ? droneHomePath(drone) : '';
  }, [droneById]);
  React.useEffect(() => {
    let cancelled = false;
    void loadBrowsableWorkspaces()
      .then((list) => {
        if (cancelled) return;
        const usable = list.filter((workspace) => rootOf(workspace));
        setWorkspaces(usable);
        if (usable[0]) {
          setBrowseId(usable[0].browseId);
          setFolder(rootOf(usable[0]));
        }
      })
      .catch((cause) => !cancelled && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      cancelled = true;
    };
  }, [rootOf]);
  const workspace = workspaces.find((item) => item.browseId === browseId);
  const ready = Boolean(workspace && folder.trim() && name.trim());
  const save = async () => {
    if (!ready || busy || !workspace) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(file.url);
      if (!response.ok) throw new Error(`${file.name} could not be loaded (${response.status}).`);
      const blob = await response.blob();
      const dir = folder.trim();
      // Never over a file already there: a free name next to it instead.
      const freeName = await freeNameInFolder(workspace.browseId, dir, name.trim());
      const saved = await requestJson<{ path?: string }>(
        `/api/drones/${encodeURIComponent(workspace.browseId)}/fs/upload?path=${encodeURIComponent(dir)}&name=${encodeURIComponent(freeName)}`,
        { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: blob },
      );
      const savedPath = saved?.path || `${dir.replace(/\/+$/, '')}/${freeName}`;
      onClose();
      // Shown where it went, in the File Explorer and editor.
      openWorkspaceLink(formatWorkspaceLink({ workspace: workspace.id, path: workspaceLinkPath(rootOf(workspace), savedPath), line: null, column: null }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };
  const label = (text: string) => (
    <span className="text-10 font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--muted-dim)]" style={{ fontFamily: 'var(--display)' }}>{text}</span>
  );
  return (
    <UiDialog
      open
      onClose={onClose}
      title={`Save ${file.name}`}
      description="A copy goes into the folder you pick; the message keeps its own."
      size="small"
      showCloseButton={false}
      footer={(
        <>
          <UiButton onClick={onClose} size="medium">Cancel</UiButton>
          <UiButton onClick={() => void save()} variant="primary" size="medium" disabled={!ready || busy} data-save-message-file="">
            {busy ? 'Saving…' : 'Save'}
          </UiButton>
        </>
      )}
    >
      <form
        className="grid gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="grid gap-1">
          {label('Workspace')}
          <UiMenuSelect
            variant="form"
            value={browseId}
            entries={workspaces.map((item) => ({ value: item.browseId, label: item.name, title: rootOf(item), searchText: `${item.name} ${rootOf(item)}` }))}
            onValueChange={(next) => {
              setBrowseId(next);
              setFolder(rootOf(workspaces.find((item) => item.browseId === next)));
            }}
            triggerLabel={workspace?.name ?? 'Pick a workspace'}
          />
        </label>
        <label className="grid gap-1">
          {label('Folder')}
          <UiInput value={folder} onChange={(event) => setFolder(event.target.value)} className="font-mono text-11" />
        </label>
        <label className="grid gap-1">
          {label('Name')}
          <UiInput value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        {error ? <p className="text-12 text-[var(--red)]" role="alert">{error}</p> : null}
      </form>
    </UiDialog>
  );
}
