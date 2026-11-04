import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { applyHubDatabaseMigrations, type HubDatabase, type HubDatabaseMigration } from '../../host/hub-database';
import { droneRootPath } from '../../host/paths';
import { attachmentFromBytes, describeFileBytes } from '../channels/channel-attachments';
import { extractWorkspaceLinks, MESSAGE_LINK_COPY_MAX_BYTES, sha256Hex, snapshotLinks } from './message-links';
import type { WorkspaceFileRead } from './workspace-file-read';

/**
 * Workspace files linked from messages that are not channel messages (issue and change request comments and
 * descriptions): each link's place and version, and a copy kept when it was written, as channels keep theirs. Keyed by
 * where the message is (`issue:12`, `change-request:42`) and its id there, so no surface's own tables change.
 */

export type LinkReader = { kind: 'user' } | { kind: 'chat'; droneId: string; chatName: string };

export type StoredLinkCopy = { blob: string; name: string; mime: string; size: number; kind: 'image' | 'text' | 'file' };

export type StoredLink = {
  link: string;
  workspaceId: string | null;
  workspaceName: string | null;
  path: string | null;
  name: string;
  size: number | null;
  sha256: string | null;
  copy: StoredLinkCopy | null;
  unavailable?: string;
  folder?: boolean;
};

export type MessageLinkView = {
  index: number;
  link: string;
  name: string;
  workspaceId: string | null;
  workspaceName: string | null;
  path: string | null;
  size: number | null;
  copyUrl: string | null;
  copyKind?: 'image' | 'text' | 'file';
  unavailable?: string;
  folder?: boolean;
};

export type MessageLinkState = {
  index: number;
  live: 'same' | 'changed' | 'missing' | 'unknown';
  error?: string;
  cannotOpen: { chatId: string; handle: string }[];
};

/** A linked file as a reader gets it: live when it may read the workspace, else the copy kept. */
export type LinkedFileForReader = {
  source: 'live' | 'copy';
  name: string;
  mime: string;
  kind: 'image' | 'text' | 'file';
  size: number;
  bytes: Buffer | null;
  link: string;
  workspaceId: string | null;
  changedSinceSent?: boolean;
  note?: string;
};

export class LinkReadError extends Error {
  constructor(readonly status: 400 | 404, message: string) {
    super(message);
  }
}

/**
 * One linked file for a reader: live when its workspace is one the reader may read (saying whether it changed since it
 * was sent), else the copy kept, with why. Shared by channels and every other place messages link files.
 */
export async function readLinkForReader(input: {
  link: StoredLink | (Omit<StoredLink, 'copy'> & { copy: unknown });
  sentAt: string;
  reader: LinkReader;
  readLinked?: (reader: LinkReader, link: string, maxBytes: number) => Promise<WorkspaceFileRead>;
  readableWorkspaces?: (chat: { droneId: string; chatName: string }) => Promise<ReadonlySet<string>>;
  readCopy: () => Promise<{ bytes: Buffer; mime: string; kind: 'image' | 'text' | 'file' } | null>;
  maxBytes?: number;
}): Promise<LinkedFileForReader> {
  const { link, reader, readLinked } = input;
  const maxBytes = input.maxBytes ?? MESSAGE_LINK_COPY_MAX_BYTES;
  if (link.folder) throw new LinkReadError(400, `${link.link} is a folder: list it with list_files (it takes the link as its path).`);
  const copy = async (why: string): Promise<LinkedFileForReader> => {
    const kept = link.copy ? await input.readCopy() : null;
    if (!kept) {
      throw new LinkReadError(
        404,
        `${link.link} cannot be read: ${why}, and no copy was kept when it was sent${link.size && link.size > maxBytes ? ' (too large)' : ''}.`,
      );
    }
    return {
      source: 'copy',
      name: link.name,
      mime: kept.mime,
      kind: kept.kind,
      size: kept.bytes.length,
      bytes: kept.bytes,
      link: link.link,
      workspaceId: link.workspaceId,
      note: `The copy from when it was sent (${input.sentAt}): ${why}.`,
    };
  };
  if (!readLinked || !link.workspaceId) {
    return copy(link.unavailable ? `its sender could not read it (${link.unavailable})` : 'linked files cannot be opened here');
  }
  if (reader.kind === 'chat') {
    const readable = await input.readableWorkspaces?.(reader).catch(() => null);
    if (!readable?.has(link.workspaceId)) return copy(`you have no access to ${link.workspaceName ?? link.workspaceId}`);
  }
  let live: WorkspaceFileRead;
  try {
    live = await readLinked(reader, link.link, maxBytes);
  } catch (error) {
    return copy(`the live file cannot be read (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!live.bytes) {
    return {
      source: 'live',
      name: live.name,
      mime: 'application/octet-stream',
      kind: 'file',
      size: live.size,
      bytes: null,
      link: link.link,
      workspaceId: live.workspaceId,
      note: `${live.size} bytes: too large to read here. Read it in parts with read_file (it takes the link as its path).`,
    };
  }
  return {
    source: 'live',
    name: live.name,
    ...describeFileBytes(live.name, live.bytes),
    size: live.bytes.length,
    bytes: live.bytes,
    link: link.link,
    workspaceId: live.workspaceId,
    ...(link.sha256 ? { changedSinceSent: sha256Hex(live.bytes) !== link.sha256 } : {}),
  };
}

/** A link in a message: the link as written, its workspace and path, or its file name. */
export function findLinkIndex(links: readonly { link: string; path: string | null; name: string }[], wanted: string): number {
  const exact = links.findIndex((link) => link.link === wanted);
  if (exact >= 0) return exact;
  const bare = wanted.replace(/#.*$/, '');
  const byLink = links.findIndex((link) => link.link.replace(/#.*$/, '') === bare);
  if (byLink >= 0) return byLink;
  const byPath = links.findIndex((link) => link.path === wanted);
  if (byPath >= 0) return byPath;
  const byName = links.filter((link) => link.name === wanted);
  return byName.length === 1 ? links.indexOf(byName[0]!) : -1;
}

const MIGRATIONS: readonly HubDatabaseMigration[] = [
  {
    version: 1,
    name: 'message links',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE message_links (
          source TEXT NOT NULL,
          message_id TEXT NOT NULL,
          sent_at TEXT NOT NULL,
          links_json TEXT NOT NULL,
          PRIMARY KEY (source, message_id)
        );
      `);
    },
  },
];

/** Where a message is: an issue's or change request's (by number), or a chat's (by its id: its prompts). */
const SOURCE = /^(?:(?:issue|change-request):[0-9]{1,9}|chat:[A-Za-z0-9_-]{1,128})$/;
const BLOB = /^[0-9a-f]{64}$/;

export function isMessageLinkSource(source: string): boolean {
  return SOURCE.test(source);
}

/** What copies of linked files outside channels may take; past it, links are still recorded, without a copy. */
export const MESSAGE_LINK_COPIES_MAX_BYTES = 2 * 1024 ** 3;

async function folderBytes(folder: string): Promise<number> {
  let total = 0;
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(folder, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) total += await folderBytes(full);
    else if (entry.isFile()) total += (await fs.stat(full).catch(() => null))?.size ?? 0;
  }
  return total;
}

export class MessageLinkStore {
  /** What the copies take, read from disk once and kept as copies are added. */
  private usage: Promise<number> | null = null;

  constructor(
    private readonly database: HubDatabase,
    readonly root: string = droneRootPath('message-links'),
    private readonly maxBytes: number = MESSAGE_LINK_COPIES_MAX_BYTES,
  ) {
    this.database.read((connection) => applyHubDatabaseMigrations(connection, MIGRATIONS, 'message-links'));
  }

  private blobPath(blob: string): string {
    if (!BLOB.test(blob)) throw new Error('invalid file id');
    return path.join(this.root, 'blobs', blob.slice(0, 2), blob);
  }

  /** Keeps bytes once by content; answers how the copy is named. Refused past the store's limit. */
  async keep(name: string, bytes: Buffer): Promise<StoredLinkCopy> {
    const blob = sha256Hex(bytes);
    const file = this.blobPath(blob);
    try {
      await fs.access(file);
    } catch {
      this.usage ??= folderBytes(this.root);
      const used = await this.usage;
      if (used + bytes.length > this.maxBytes) throw new Error('copies of linked files have reached their limit');
      await fs.mkdir(path.dirname(file), { recursive: true });
      const partial = `${file}.${process.pid}.${crypto.randomUUID()}.partial`;
      try {
        await fs.writeFile(partial, bytes, { mode: 0o600 });
        await fs.rename(partial, file);
      } catch (error) {
        await fs.rm(partial, { force: true }).catch(() => undefined);
        throw error;
      }
      this.usage = Promise.resolve(used + bytes.length);
    }
    const { mime } = attachmentFromBytes(name, bytes.subarray(0, 8192));
    return { blob, name, mime, size: bytes.length, kind: describeFileBytes(name, bytes).kind };
  }

  async readCopy(copy: StoredLinkCopy): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.blobPath(copy.blob));
    } catch {
      return null;
    }
  }

  async save(source: string, messageId: string, links: StoredLink[]): Promise<void> {
    if (!isMessageLinkSource(source)) throw new Error(`not a message source: ${source}`);
    await this.database.writeTransaction('record message links', (connection) => {
      if (!links.length) {
        connection.prepare('DELETE FROM message_links WHERE source = ? AND message_id = ?').run(source, messageId);
        return;
      }
      connection
        .prepare(
          `INSERT INTO message_links (source, message_id, sent_at, links_json) VALUES (?, ?, ?, ?)
           ON CONFLICT(source, message_id) DO UPDATE SET sent_at = excluded.sent_at, links_json = excluded.links_json`,
        )
        .run(source, messageId, new Date().toISOString(), JSON.stringify(links));
    });
  }

  /** The newest message of a source that links `ref` (a chat's own prompts, when it does not know their ids). */
  latestLinking(source: string, ref: string): { messageId: string; sentAt: string; links: StoredLink[] } | null {
    const rows = this.database.read((connection) =>
      connection
        .prepare('SELECT message_id, sent_at, links_json FROM message_links WHERE source = ? ORDER BY sent_at DESC LIMIT 200')
        .all(source) as Array<{ message_id: string; sent_at: string; links_json: string }>,
    );
    for (const row of rows) {
      try {
        const links = JSON.parse(row.links_json);
        if (Array.isArray(links) && findLinkIndex(links, ref) >= 0) return { messageId: row.message_id, sentAt: row.sent_at, links };
      } catch {
        // A broken row is skipped.
      }
    }
    return null;
  }

  /** Forgets every message of a source (a deleted issue's comments and description). */
  async forgetSource(source: string): Promise<void> {
    await this.database.writeTransaction('forget message links', (connection) => {
      connection.prepare('DELETE FROM message_links WHERE source = ?').run(source);
    });
  }

  /**
   * Cleans up: rows of sources that are gone (`sourceGone`), then copies no row names any more that are older than an
   * hour (a message being sent may have kept one a moment ago). Answers what was freed.
   */
  async sweep(sourceGone: (source: string) => boolean): Promise<{ rows: number; files: number; bytes: number }> {
    const rows = this.database.read((connection) =>
      connection.prepare('SELECT source, message_id, links_json FROM message_links').all() as Array<{ source: string; message_id: string; links_json: string }>,
    );
    const sources = [...new Set(rows.map((row) => row.source))];
    let goneSources = sources.filter((source) => sourceGone(source));
    // Every chat at once looking gone means the chat list could not be read, not that every chat was deleted: as the
    // chat homes sweep does, nothing is removed then.
    const chatSources = sources.filter((source) => source.startsWith('chat:'));
    if (chatSources.length > 1 && chatSources.every((source) => goneSources.includes(source))) {
      goneSources = goneSources.filter((source) => !source.startsWith('chat:'));
    }
    if (goneSources.length) {
      await this.database.writeTransaction('forget message links of gone sources', (connection) => {
        const remove = connection.prepare('DELETE FROM message_links WHERE source = ?');
        for (const source of goneSources) remove.run(source);
      });
    }
    const kept = new Set<string>();
    for (const row of rows) {
      if (goneSources.includes(row.source)) continue;
      try {
        for (const link of JSON.parse(row.links_json) as StoredLink[]) if (link?.copy?.blob) kept.add(link.copy.blob);
      } catch {
        // A broken row keeps nothing.
      }
    }
    let files = 0;
    let bytes = 0;
    const cutoff = Date.now() - 60 * 60_000;
    const blobsRoot = path.join(this.root, 'blobs');
    let shards: string[] = [];
    try {
      shards = await fs.readdir(blobsRoot);
    } catch {
      return { rows: goneSources.length, files, bytes };
    }
    for (const shard of shards) {
      let names: string[] = [];
      try {
        names = await fs.readdir(path.join(blobsRoot, shard));
      } catch {
        continue;
      }
      for (const name of names) {
        if (kept.has(name)) continue;
        const file = path.join(blobsRoot, shard, name);
        const stat = await fs.stat(file).catch(() => null);
        if (!stat?.isFile() || stat.mtimeMs > cutoff) continue;
        await fs.rm(file, { force: true });
        files += 1;
        bytes += stat.size;
      }
    }
    if (bytes) this.usage = this.usage?.then((used) => Math.max(0, used - bytes)) ?? null;
    return { rows: goneSources.length, files, bytes };
  }

  get(source: string, messageId: string): { sentAt: string; links: StoredLink[] } | null {
    return this.database.read((connection) => {
      const row = connection
        .prepare('SELECT sent_at, links_json FROM message_links WHERE source = ? AND message_id = ?')
        .get(source, messageId) as { sent_at: string; links_json: string } | undefined;
      if (!row) return null;
      try {
        const links = JSON.parse(row.links_json);
        return { sentAt: row.sent_at, links: Array.isArray(links) ? links : [] };
      } catch {
        return null;
      }
    });
  }
}

export type MessageLinkServiceDependencies = {
  store: MessageLinkStore;
  readLinkedFile: (reader: LinkReader, link: string, maxBytes: number) => Promise<WorkspaceFileRead>;
  readableWorkspaces: (chat: { droneId: string; chatName: string }) => Promise<ReadonlySet<string>>;
};

/** Links in comments and descriptions: recorded when written, shown with their state, read live or as the copy. */
export class MessageLinkService {
  constructor(private readonly deps: MessageLinkServiceDependencies) {}

  /**
   * Looks up the links in a message's text as its author can read them and keeps a copy of each; replaces what was
   * recorded for that message (an edit). Answers what its author should know.
   */
  async record(source: string, messageId: string, author: LinkReader, text: string): Promise<{ links: StoredLink[]; notes: string[] }> {
    const found = extractWorkspaceLinks(text);
    if (!found.length && !this.deps.store.get(source, messageId)) return { links: [], notes: [] };
    const links = await snapshotLinks<StoredLinkCopy | null>(
      found,
      (link, maxBytes) => this.deps.readLinkedFile(author, link, maxBytes),
      async (name, bytes) => this.deps.store.keep(name, bytes).catch(() => null),
    );
    await this.deps.store.save(source, messageId, links);
    const notes = links.flatMap((link) =>
      link.unavailable ? [`${link.link} could not be read${author.kind === 'chat' ? ' as you' : ''}: ${link.unavailable}. It stays a plain link with no copy.`] : [],
    );
    return { links, notes };
  }

  views(source: string, messageId: string): MessageLinkView[] {
    const stored = this.deps.store.get(source, messageId);
    if (!stored) return [];
    const [kind, id] = source.split(':');
    const base = `/api/message-links/${kind}/${id}/${encodeURIComponent(messageId)}`;
    return stored.links.map((link, index) => ({
      index,
      link: link.link,
      name: link.name,
      workspaceId: link.workspaceId,
      workspaceName: link.workspaceName,
      path: link.path,
      size: link.size,
      // Named by its content too: an edit records the links again, and a cached older copy must not stand in.
      copyUrl: link.copy ? `${base}/${index}/copy?v=${link.copy.blob.slice(0, 16)}` : null,
      ...(link.copy ? { copyKind: link.copy.kind } : {}),
      ...(link.unavailable ? { unavailable: link.unavailable } : {}),
      ...(link.folder ? { folder: true } : {}),
    }));
  }

  /** Each linked file now, for the user: changed or gone since it was written. */
  async states(source: string, messageId: string): Promise<MessageLinkState[]> {
    const stored = this.deps.store.get(source, messageId);
    if (!stored) return [];
    const out: MessageLinkState[] = [];
    for (const [index, link] of stored.links.entries()) {
      if (!link.workspaceId) {
        out.push({ index, live: link.unavailable ? 'missing' : 'unknown', ...(link.unavailable ? { error: link.unavailable } : {}), cannotOpen: [] });
        continue;
      }
      try {
        const live = await this.deps.readLinkedFile({ kind: 'user' }, link.link, MESSAGE_LINK_COPY_MAX_BYTES);
        out.push({ index, live: !live.bytes || !link.sha256 ? 'unknown' : sha256Hex(live.bytes) === link.sha256 ? 'same' : 'changed', cannotOpen: [] });
      } catch (error) {
        out.push({ index, live: 'missing', error: error instanceof Error ? error.message : String(error), cannotOpen: [] });
      }
    }
    return out;
  }

  async copy(source: string, messageId: string, index: number): Promise<{ name: string; mime: string; kind: string; bytes: Buffer }> {
    const link = this.deps.store.get(source, messageId)?.links[index];
    if (!link?.copy) throw new LinkReadError(404, 'no copy of that linked file was kept');
    const bytes = await this.deps.store.readCopy(link.copy);
    if (!bytes) throw new LinkReadError(404, 'the copy of that linked file is gone');
    return { name: link.copy.name, mime: link.copy.mime, kind: link.copy.kind, bytes };
  }

  /** One linked file of a message for a reader (read_message_file). */
  async read(reader: LinkReader, source: string, messageId: string, ref: string): Promise<LinkedFileForReader> {
    // `latest`: the newest message of the source that links the file (a chat's own prompts, by link).
    const stored = messageId === 'latest' ? this.deps.store.latestLinking(source, String(ref ?? '').trim()) : this.deps.store.get(source, messageId);
    if (!stored?.links.length) throw new LinkReadError(404, 'that message links no workspace files');
    const index = findLinkIndex(stored.links, String(ref ?? '').trim());
    if (index < 0) {
      throw new LinkReadError(404, `no file ${ref} in that message; it links: ${stored.links.map((link) => link.link).join(', ')}`);
    }
    const link = stored.links[index]!;
    return readLinkForReader({
      link,
      sentAt: stored.sentAt,
      reader,
      readLinked: this.deps.readLinkedFile,
      readableWorkspaces: this.deps.readableWorkspaces,
      readCopy: async () => {
        if (!link.copy) return null;
        const bytes = await this.deps.store.readCopy(link.copy);
        return bytes ? { bytes, mime: link.copy.mime, kind: link.copy.kind } : null;
      },
    });
  }
}
