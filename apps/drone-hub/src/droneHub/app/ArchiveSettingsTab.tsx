import React from 'react';
import { UiBadge, UiButton, UiInput, UiSwitch } from '../../ui/components';
import { confirmDeleteDialog } from '../../ui/AppConfirmDialog';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import { requestJson } from '../http';
import { formatBytes } from './selected-drone-workspace-utils';
import { SettingsSection } from './SettingsSurface';

type ArchiveOverview = {
  settings: { keepChatHomes: boolean };
  storage: {
    transcripts: { chats: number; drones: number; turns: number; originalBytes: number; storedBytes: number; fileBytes: number };
    homes: { count: number; bytes: number; files: number };
    channels?: { count: number; messages: number; fileBytes: number; files: number };
  };
  backfill: {
    state: 'idle' | 'running' | 'done' | 'failed';
    running: boolean;
    finishedAt: string | null;
    sourcesTotal: number;
    sourcesDone: number;
    chatsAdded: number;
    skippedSources: number;
    error: string | null;
  };
};

type ArchivedChat = {
  id: number;
  chatId: string | null;
  droneId: string;
  droneName: string | null;
  repoPath: string | null;
  chatName: string;
  agentKind: string | null;
  model: string | null;
  createdAt: string | null;
  lastActivityAt: string | null;
  deletedAt: string | null;
  lastSeenAt: string | null;
  source: 'deleted' | 'trash' | 'drone-deleted' | 'backup';
  turnCount: number;
  transcriptBytes: number;
  home: { bytes: number; files: number } | null;
  matches?: Array<{ turn: number; snippet: string }>;
};

type ArchivedTurn = { id?: string; at?: string; prompt?: string; output?: string; error?: string; ok?: boolean; model?: string };

type HomeEntry =
  | { kind: 'directory'; path: string; entries: Array<{ name: string; path: string; kind: 'file' | 'directory'; bytes: number | null }> }
  | { kind: 'file'; path: string; bytes: number; text: string | null; truncated: boolean };

const PAGE_SIZE = 50;
const TURN_PAGE = 20;

const SOURCE_LABEL: Record<ArchivedChat['source'], string> = {
  deleted: 'Deleted',
  trash: 'Emptied from the trash',
  'drone-deleted': 'Deleted with its drone',
  backup: 'Recovered from a backup',
};

/**
 * Settings → Archive: what is left of chats and drones deleted for good. Transcripts are kept forever; chat home
 * folders are kept only if the user wants them, and can be purged to free space.
 */
export function ArchiveSettingsTab() {
  const [overview, setOverview] = React.useState<ArchiveOverview | null>(null);
  const [error, setError] = React.useState('');
  const [purging, setPurging] = React.useState(false);

  const refreshOverview = React.useCallback(async () => {
    try {
      setOverview(await requestJson<ArchiveOverview>('/api/archive'));
    } catch (cause) {
      setError(errorText(cause));
    }
  }, []);

  const backfillRunning = overview?.backfill.running ?? false;
  React.useEffect(() => {
    void refreshOverview();
    const timer = window.setInterval(() => void refreshOverview(), backfillRunning ? 2_000 : 30_000);
    return () => window.clearInterval(timer);
  }, [refreshOverview, backfillRunning]);

  const setKeepChatHomes = async (keepChatHomes: boolean) => {
    setError('');
    try {
      setOverview(await requestJson<ArchiveOverview>('/api/settings/archive', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keepChatHomes }),
      }));
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const purgeHomes = async () => {
    const homes = overview?.storage.homes;
    if (!homes?.count) return;
    const confirmed = await confirmDeleteDialog(
      `Delete ${homes.count} archived chat home${homes.count === 1 ? '' : 's'}?`,
      `Frees ${formatBytes(homes.bytes)}. The archived transcripts stay; only the files their chats left behind are deleted. This cannot be undone.`,
    );
    if (!confirmed) return;
    setPurging(true);
    setError('');
    try {
      setOverview(await requestJson<ArchiveOverview>('/api/archive/homes/purge', { method: 'POST' }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPurging(false);
    }
  };

  const purgeChannelFiles = async () => {
    const channels = overview?.storage.channels;
    if (!channels?.files) return;
    const confirmed = await confirmDeleteDialog(
      `Delete the files of ${channels.count} deleted channel${channels.count === 1 ? '' : 's'}?`,
      `Frees ${formatBytes(channels.fileBytes)}. Their messages stay in the archive; only the files sent and linked there are deleted. This cannot be undone.`,
    );
    if (!confirmed) return;
    setPurging(true);
    setError('');
    try {
      setOverview(await requestJson<ArchiveOverview>('/api/archive/channels/purge-files', { method: 'POST' }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPurging(false);
    }
  };

  const startBackfill = async () => {
    setError('');
    try {
      setOverview(await requestJson<ArchiveOverview>('/api/archive/backfill', { method: 'POST' }));
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const transcripts = overview?.storage.transcripts;
  const homes = overview?.storage.homes;
  const channels = overview?.storage.channels;
  const backfill = overview?.backfill;

  return (
    <>
      <SettingsSection
        title="Storage"
        description="Chats, drones and channels deleted for good, directly or from the trash, are kept here read-only so you and your agent chats (through the Drone Hub MCP tools) can still read and search them. They cannot be restored."
      >
        {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] p-3" data-archive-storage="transcripts">
            <div className="dh-type-control text-[var(--fg-secondary)]">Transcripts and metadata</div>
            <div className="text-2xl tabular-nums text-[var(--fg-strong)]">{transcripts ? formatBytes(transcripts.fileBytes) : '…'}</div>
            <div className="text-sm text-[var(--muted)]">
              {transcripts
                ? `${transcripts.chats} chat${transcripts.chats === 1 ? '' : 's'} · ${transcripts.turns} turns · ${transcripts.drones} drone${transcripts.drones === 1 ? '' : 's'} · ${formatBytes(transcripts.originalBytes)} uncompressed`
                : 'Loading…'}
            </div>
            <div className="text-sm text-[var(--muted)]">Kept forever.</div>
          </div>
          <div className="flex flex-col gap-2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] p-3" data-archive-storage="homes">
            <div className="dh-type-control text-[var(--fg-secondary)]">Chat home folders</div>
            <div className="text-2xl tabular-nums text-[var(--fg-strong)]">{homes ? formatBytes(homes.bytes) : '…'}</div>
            <div className="text-sm text-[var(--muted)]">
              {homes ? `${homes.count} home${homes.count === 1 ? '' : 's'} · ${homes.files} file${homes.files === 1 ? '' : 's'}` : 'Loading…'}
            </div>
            <UiSwitch
              checked={overview?.settings.keepChatHomes ?? true}
              disabled={!overview}
              onCheckedChange={(checked) => void setKeepChatHomes(checked)}
              label="Keep the home folders of deleted chats"
              description="When off, a deleted chat's home folder is deleted with it. Folders already archived stay until you delete them."
            />
            <div>
              <UiButton size="small" variant="danger" onClick={() => void purgeHomes()} disabled={!homes?.count || purging} loading={purging}>
                Delete archived homes
              </UiButton>
            </div>
          </div>
          <div className="flex flex-col gap-2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] p-3" data-archive-storage="channels">
            <div className="dh-type-control text-[var(--fg-secondary)]">Deleted channels</div>
            <div className="text-2xl tabular-nums text-[var(--fg-strong)]">{channels ? formatBytes(channels.fileBytes) : '…'}</div>
            <div className="text-sm text-[var(--muted)]">
              {channels
                ? `${channels.count} channel${channels.count === 1 ? '' : 's'} · ${channels.messages} message${channels.messages === 1 ? '' : 's'} · ${channels.files} file${channels.files === 1 ? '' : 's'}`
                : 'Loading…'}
            </div>
            <div className="text-sm text-[var(--muted)]">Messages are kept forever; the files sent and linked there until you delete them.</div>
            <div>
              <UiButton size="small" variant="danger" onClick={() => void purgeChannelFiles()} disabled={!channels?.files || purging} loading={purging}>
                Delete their files
              </UiButton>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--muted)]" data-archive-backfill>
          <span>{backfillText(backfill)}</span>
          <UiButton size="small" variant="ghost" onClick={() => void startBackfill()} disabled={!backfill || backfill.running}>
            {backfill?.state === 'idle' ? 'Recover from backups' : 'Check backups again'}
          </UiButton>
        </div>
      </SettingsSection>
      <ArchivedChatsSection refreshKey={transcripts?.chats ?? 0} />
      <ArchivedChannelsSection refreshKey={channels?.count ?? 0} />
    </>
  );
}

type ArchivedChannelSummary = {
  channelId: string;
  kind: string;
  name: string;
  createdAt: string | null;
  deletedAt: string;
  messageCount: number;
  fileBytes: number;
  files: number;
};
type ArchivedChannelMessage = {
  id: string;
  createdAt: string;
  author: { kind: 'user' } | { kind: 'chat'; chatName?: string; droneName?: string; droneId?: string };
  text: string;
  attachments?: Array<{ name: string }>;
};

/** Channels and direct conversations deleted for good: what was said there, read-only. */
function ArchivedChannelsSection({ refreshKey }: { refreshKey: number }) {
  const [channels, setChannels] = React.useState<ArchivedChannelSummary[] | null>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<ArchivedChannelMessage[] | null>(null);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    let cancelled = false;
    void requestJson<{ channels: ArchivedChannelSummary[] }>('/api/archive/channels')
      .then((data) => !cancelled && setChannels(data.channels))
      .catch((cause) => !cancelled && setError(errorText(cause)));
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);
  React.useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setMessages(null);
    void requestJson<{ channel: { messages: ArchivedChannelMessage[] } }>(`/api/archive/channels/${encodeURIComponent(selected)}`)
      .then((data) => !cancelled && setMessages(data.channel.messages))
      .catch((cause) => !cancelled && setError(errorText(cause)));
    return () => {
      cancelled = true;
    };
  }, [selected]);
  if (channels !== null && channels.length === 0 && !error) return null;
  const label = (channel: ArchivedChannelSummary) => (channel.kind === 'direct' ? channel.name : `#${channel.name}`);
  const author = (message: ArchivedChannelMessage) =>
    message.author.kind === 'chat' ? `${message.author.chatName ?? 'chat'}${message.author.droneName ? ` · ${message.author.droneName}` : ''}` : 'You';
  return (
    <SettingsSection title="Deleted channels" description="Channels and direct conversations deleted for good. Their messages are kept read-only; agents that were members can read them too.">
      {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
      {channels === null ? (
        <p role="status" className="text-sm text-[var(--muted)]">Loading…</p>
      ) : (
        <div className="grid min-h-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <ul className="flex flex-col divide-y divide-[var(--border-subtle)]" data-archived-channels="">
            {channels.map((channel) => (
              <li key={channel.channelId}>
                <button
                  type="button"
                  onClick={() => setSelected(channel.channelId)}
                  aria-current={selected === channel.channelId ? 'true' : undefined}
                  className={`flex w-full min-w-0 flex-col items-start gap-0.5 px-2 py-2 text-left hover:bg-[var(--hover)] ${selected === channel.channelId ? 'bg-[var(--selected)]' : ''}`}
                >
                  <span className="min-w-0 truncate text-sm text-[var(--fg)]">{label(channel)}</span>
                  <span className="text-11 text-[var(--muted)]">
                    {channel.messageCount} message{channel.messageCount === 1 ? '' : 's'} · deleted {formatTime(channel.deletedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0" data-archived-channel-messages="">
            {!selected ? (
              <p className="text-sm text-[var(--muted)]">Pick a channel to read it.</p>
            ) : messages === null ? (
              <p role="status" className="text-sm text-[var(--muted)]">Loading messages…</p>
            ) : messages.length === 0 ? (
              <p className="text-sm text-[var(--muted)]">No messages.</p>
            ) : (
              <ol className="flex max-h-[32rem] flex-col gap-3 overflow-y-auto">
                {messages.map((message) => (
                  <li key={message.id} className="min-w-0">
                    <div className="flex items-baseline gap-2 text-11 text-[var(--muted)]">
                      <span className="font-[var(--weight-semibold)] text-[var(--fg-secondary)]">{author(message)}</span>
                      <span>{formatTime(message.createdAt)}</span>
                    </div>
                    {message.text ? <MarkdownMessage text={message.text} className="dh-markdown text-sm" /> : null}
                    {message.attachments?.length ? (
                      <div className="text-11 text-[var(--muted)]">Files: {message.attachments.map((item) => item.name).join(', ')}</div>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </SettingsSection>
  );
}

function backfillText(backfill: ArchiveOverview['backfill'] | undefined): string {
  if (!backfill) return '';
  if (backfill.running) return `Recovering deleted chats from backups… ${backfill.sourcesDone} of ${backfill.sourcesTotal} backups read, ${backfill.chatsAdded} chats recovered so far.`;
  if (backfill.state === 'idle') return 'Chats deleted before the archive existed can be recovered from the Hub’s backups.';
  if (backfill.state === 'failed') return `Recovering from backups stopped: ${(backfill.error ?? 'unknown error').replace(/\.$/, '')}.`;
  const skipped = backfill.skippedSources ? ` ${backfill.skippedSources} backup${backfill.skippedSources === 1 ? '' : 's'} could not be read.` : '';
  return `Last recovery from backups${backfill.finishedAt ? ` (${formatTime(backfill.finishedAt)})` : ''} added ${backfill.chatsAdded} deleted chat${backfill.chatsAdded === 1 ? '' : 's'} from ${backfill.sourcesTotal} backups.${skipped}`;
}

function ArchivedChatsSection({ refreshKey }: { refreshKey: number }) {
  const [query, setQuery] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');
  const [chats, setChats] = React.useState<ArchivedChat[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState('');
  const [selected, setSelected] = React.useState<ArchivedChat | null>(null);
  const requestRef = React.useRef(0);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  /** Loads a page of results; the first page replaces the list, later ones extend it. */
  const loadPage = React.useCallback((offset: number, request: number) => {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset), ...(debouncedQuery ? { q: debouncedQuery } : {}) });
    return requestJson<{ chats: ArchivedChat[]; total: number }>(`/api/archive/chats?${params}`)
      .then((data) => {
        // A slower reply for an earlier search must not replace the current one.
        if (request !== requestRef.current) return;
        setChats((current) => {
          if (offset === 0 || !current) return data.chats;
          // Chats archived meanwhile shift the pages; skip the ones already shown.
          const shown = new Set(current.map((chat) => chat.id));
          return [...current, ...data.chats.filter((chat) => !shown.has(chat.id))];
        });
        setTotal(data.total);
        setError('');
      })
      .catch((cause) => {
        if (request === requestRef.current) setError(errorText(cause));
      });
  }, [debouncedQuery]);

  React.useEffect(() => {
    void loadPage(0, ++requestRef.current);
  }, [loadPage, refreshKey]);

  const showMore = () => {
    if (!chats) return;
    setLoadingMore(true);
    void loadPage(chats.length, requestRef.current).finally(() => setLoadingMore(false));
  };

  return (
    <SettingsSection
      title="Archived chats"
      description="Search names, drones, repositories, prompts and replies."
      actions={
        <UiInput
          type="search"
          value={query}
          placeholder="Search the archive"
          aria-label="Search the archive"
          onChange={(event) => setQuery(event.target.value)}
          className="w-64"
        />
      }
    >
      {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
      {chats === null ? (
        <p role="status" className="text-sm text-[var(--muted)]">Loading the archive…</p>
      ) : chats.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{debouncedQuery ? 'Nothing in the archive matches.' : 'Nothing has been archived yet.'}</p>
      ) : (
        <div className="grid min-h-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="flex min-w-0 flex-col">
            <ul className="flex flex-col divide-y divide-[var(--border-subtle)]" data-archived-chats>
              {chats.map((chat) => (
                <li key={chat.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(chat)}
                    aria-current={selected?.id === chat.id || undefined}
                    className={`flex w-full flex-col gap-1 px-2 py-2 text-left hover:bg-[var(--hover)] ${selected?.id === chat.id ? 'bg-[var(--hover)]' : ''}`}
                    data-archived-chat={chat.id}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-sm text-[var(--fg-secondary)]">{chat.chatName}</span>
                      <span className="min-w-0 truncate text-sm text-[var(--muted)]">{chat.droneName ?? chat.droneId}</span>
                      {chat.home ? <UiBadge tone="neutral">Home</UiBadge> : null}
                    </span>
                    <span className="text-xs text-[var(--muted)]">
                      {chat.turnCount} turn{chat.turnCount === 1 ? '' : 's'} · {whenText(chat)}
                    </span>
                    {chat.matches?.map((match) => (
                      <span key={match.turn} className="line-clamp-2 text-xs text-[var(--muted)]">
                        <Snippet text={match.snippet} />
                      </span>
                    ))}
                  </button>
                </li>
              ))}
            </ul>
            {total > chats.length ? (
              <div className="pt-2">
                <UiButton size="small" variant="ghost" disabled={loadingMore} onClick={showMore}>
                  Show more ({total - chats.length} more)
                </UiButton>
              </div>
            ) : null}
          </div>
          {selected ? <ArchivedChatView key={selected.id} chat={selected} /> : (
            <p className="text-sm text-[var(--muted)]">Pick a chat to read it.</p>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

function ArchivedChatView({ chat }: { chat: ArchivedChat }) {
  const [turns, setTurns] = React.useState<ArchivedTurn[]>([]);
  const [offset, setOffset] = React.useState<number | null>(null);
  const [error, setError] = React.useState('');
  const [showHome, setShowHome] = React.useState(false);
  const [loading, setLoading] = React.useState(false);

  /** Loads `count` turns from `from`; earlier pages go before the turns already shown. */
  const load = React.useCallback(async (from: number, count: number, earlier: boolean) => {
    setLoading(true);
    try {
      const data = await requestJson<{ turns: ArchivedTurn[]; offset: number }>(
        `/api/archive/chats/${chat.id}?offset=${from}&limit=${count}`,
      );
      setTurns((current) => (earlier ? [...data.turns, ...current] : data.turns));
      setOffset(data.offset);
      setError('');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [chat.id]);

  React.useEffect(() => {
    void load(Math.max(0, chat.turnCount - TURN_PAGE), TURN_PAGE, false);
  }, [chat.turnCount, load]);

  return (
    <div className="flex min-w-0 flex-col gap-3" data-archived-chat-view={chat.id}>
      <div className="flex flex-col gap-1">
        <div className="dh-type-heading text-[var(--fg-strong)]">{chat.chatName}</div>
        <div className="text-sm text-[var(--muted)]">
          {[chat.droneName ?? chat.droneId, chat.repoPath, chat.agentKind, chat.model].filter(Boolean).join(' · ')}
        </div>
        <div className="text-sm text-[var(--muted)]">
          {SOURCE_LABEL[chat.source]} · {whenText(chat)}{chat.createdAt ? ` · started ${formatTime(chat.createdAt)}` : ''}
        </div>
        {chat.home ? (
          <div>
            <UiButton size="small" variant="ghost" onClick={() => setShowHome((current) => !current)}>
              {showHome ? 'Show transcript' : `Home folder (${chat.home.files} file${chat.home.files === 1 ? '' : 's'}, ${formatBytes(chat.home.bytes)})`}
            </UiButton>
          </div>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
      {showHome ? <ArchivedHomeView archiveId={chat.id} /> : (
        <div className="flex flex-col gap-4">
          {offset !== null && offset > 0 ? (
            <div>
              <UiButton size="small" variant="ghost" disabled={loading} onClick={() => void load(Math.max(0, offset - TURN_PAGE), Math.min(TURN_PAGE, offset), true)}>
                Show earlier turns ({offset} more)
              </UiButton>
            </div>
          ) : null}
          {turns.map((turn, index) => (
            <div key={`${turn.id ?? ''}:${index}`} className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
              {turn.at ? <time className="text-xs text-[var(--muted)]" dateTime={turn.at}>{formatTime(turn.at)}</time> : null}
              {turn.prompt ? (
                <div className="whitespace-pre-wrap rounded-[var(--radius-medium)] bg-[var(--surface-softest)] px-3 py-2 text-sm text-[var(--fg-secondary)] select-text">
                  {turn.prompt}
                </div>
              ) : null}
              {turn.output ? <MarkdownMessage text={turn.output} className="select-text" /> : null}
              {turn.error ? <p className="whitespace-pre-wrap text-sm text-[var(--red)] select-text">{turn.error}</p> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ArchivedHomeView({ archiveId }: { archiveId: number }) {
  const [entry, setEntry] = React.useState<HomeEntry | null>(null);
  const [error, setError] = React.useState('');

  const open = React.useCallback(async (relativePath: string) => {
    try {
      setEntry(await requestJson<HomeEntry>(`/api/archive/chats/${archiveId}/home?${new URLSearchParams({ path: relativePath })}`));
      setError('');
    } catch (cause) {
      setError(errorText(cause));
    }
  }, [archiveId]);

  React.useEffect(() => {
    void open('');
  }, [open]);

  const parent = entry?.path ? entry.path.split('/').slice(0, -1).join('/') : null;
  return (
    <div className="flex flex-col gap-2" data-archived-home>
      {error ? <p role="alert" className="text-sm text-[var(--red)]">{error}</p> : null}
      {entry ? (
        <div className="flex items-center gap-2 text-sm text-[var(--muted)]">
          {parent !== null ? <UiButton size="small" variant="ghost" onClick={() => void open(parent)}>Up</UiButton> : null}
          <span className="font-mono">/{entry.path}</span>
        </div>
      ) : null}
      {entry?.kind === 'directory' ? (
        entry.entries.length ? (
          <ul className="flex flex-col">
            {entry.entries.map((item) => (
              <li key={item.path}>
                <button
                  type="button"
                  onClick={() => void open(item.path)}
                  className="flex w-full items-center justify-between gap-3 px-2 py-1 text-left text-sm hover:bg-[var(--hover)]"
                >
                  <span className="min-w-0 truncate text-[var(--fg-secondary)]">{item.kind === 'directory' ? `${item.name}/` : item.name}</span>
                  {item.bytes !== null ? <span className="shrink-0 tabular-nums text-[var(--muted)]">{formatBytes(item.bytes)}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-[var(--muted)]">Empty folder.</p>
      ) : entry?.kind === 'file' ? (
        entry.text === null ? (
          <p className="text-sm text-[var(--muted)]">Binary file, {formatBytes(entry.bytes)}.</p>
        ) : (
          <>
            <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-[var(--radius-medium)] bg-[var(--surface-softest)] p-3 text-xs text-[var(--fg-secondary)] select-text">{entry.text}</pre>
            {entry.truncated ? <p className="text-xs text-[var(--muted)]">Showing the first 512 KB of {formatBytes(entry.bytes)}.</p> : null}
          </>
        )
      ) : null}
    </div>
  );
}

/** Search snippets mark each match with \u0002 before and \u0003 after it. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/(\u0002[^\u0003]*\u0003)/g);
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith('\u0002')
          ? <mark key={index} className="bg-transparent text-[var(--fg-secondary)] font-[var(--weight-semibold)]">{part.slice(1, -1)}</mark>
          : <React.Fragment key={index}>{part}</React.Fragment>,
      )}
    </>
  );
}

function whenText(chat: ArchivedChat): string {
  if (chat.deletedAt) return `deleted ${formatTime(chat.deletedAt)}`;
  if (chat.lastSeenAt) return `last seen in a backup ${formatTime(chat.lastSeenAt)}`;
  return chat.lastActivityAt ? `last active ${formatTime(chat.lastActivityAt)}` : 'deleted';
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
