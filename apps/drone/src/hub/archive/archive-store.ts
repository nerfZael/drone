import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { droneRootPath } from '../../host/paths';
import { applyHubDatabaseMigrations, type HubDatabaseMigration } from '../../host/hub-database';
import { archivedTurnText, archivedTurnTime } from './archive-turns';

/**
 * The archive: what is left of chats and drones after they are deleted for good, directly or from the trash. Chats
 * keep their transcript and metadata (and, if the user wants, their home folder), so people and agents can still read
 * and search them. Nothing here can be restored as a live chat or drone.
 *
 * It lives in its own database, not hub.sqlite, so the Hub's working set and backups stay the size of what is live.
 * Transcripts are stored gzipped; a per-turn full-text index makes them searchable without unpacking.
 */

type ArchiveConnection = import('better-sqlite3').Database;

export type ArchiveSource = 'deleted' | 'trash' | 'drone-deleted' | 'backup';

export type ArchiveChatInput = {
  chatId: string | null;
  droneId: string;
  chatName: string;
  droneName: string | null;
  repoPath: string | null;
  createdAt: string | null;
  /** When it was deleted, if known. Chats recovered from backups often only have `lastSeenAt`. */
  deletedAt: string | null;
  /** For chats recovered from backups: when the newest backup that still had it was taken. */
  lastSeenAt: string | null;
  source: ArchiveSource;
  metadata: Record<string, unknown>;
  turns: any[];
};

export type ArchiveDroneInput = {
  droneId: string;
  name: string | null;
  repoPath: string | null;
  group: string | null;
  runtime: string | null;
  createdAt: string | null;
  deletedAt: string | null;
  lastSeenAt: string | null;
  source: ArchiveSource;
};

export type ArchivedChatSummary = {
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
  archivedAt: string;
  source: ArchiveSource;
  turnCount: number;
  transcriptBytes: number;
  home: { bytes: number; files: number } | null;
};

/** `snippet` marks each match with \u0002 before and \u0003 after it; transcripts are full of brackets. */
export type ArchiveSearchHit = { turn: number; snippet: string };

export type ArchiveStorage = {
  transcripts: { chats: number; drones: number; turns: number; originalBytes: number; storedBytes: number; fileBytes: number };
  homes: { count: number; bytes: number; files: number };
  /** Deleted channels: their messages stay; their files can be purged. */
  channels: { count: number; messages: number; fileBytes: number; files: number };
};

export type ArchiveHomeEntry = { name: string; path: string; kind: 'file' | 'directory'; bytes: number | null };

const ARCHIVE_MIGRATIONS: readonly HubDatabaseMigration[] = [
  {
    version: 1,
    name: 'create the archive',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE archived_drones (
          drone_id TEXT NOT NULL PRIMARY KEY,
          name TEXT,
          repo_path TEXT,
          group_name TEXT,
          runtime TEXT,
          created_at TEXT,
          deleted_at TEXT,
          last_seen_at TEXT,
          source TEXT NOT NULL,
          archived_at TEXT NOT NULL
        );
        CREATE TABLE archived_chats (
          id INTEGER PRIMARY KEY,
          identity TEXT NOT NULL UNIQUE,
          first_turn_key TEXT,
          chat_id TEXT,
          drone_id TEXT NOT NULL,
          drone_name TEXT,
          repo_path TEXT,
          chat_name TEXT NOT NULL,
          agent_kind TEXT,
          model TEXT,
          created_at TEXT,
          last_activity_at TEXT,
          deleted_at TEXT,
          last_seen_at TEXT,
          sort_at TEXT NOT NULL,
          archived_at TEXT NOT NULL,
          source TEXT NOT NULL,
          turn_count INTEGER NOT NULL,
          original_bytes INTEGER NOT NULL,
          stored_bytes INTEGER NOT NULL,
          metadata_json TEXT NOT NULL,
          transcript BLOB NOT NULL
        );
        CREATE INDEX idx_archived_chats_first_turn ON archived_chats (first_turn_key);
        CREATE INDEX idx_archived_chats_chat_id ON archived_chats (chat_id);
        CREATE INDEX idx_archived_chats_drone ON archived_chats (drone_id, sort_at);
        CREATE INDEX idx_archived_chats_sort ON archived_chats (sort_at);
        CREATE VIRTUAL TABLE archived_turn_search USING fts5(
          text,
          chat UNINDEXED,
          turn UNINDEXED,
          tokenize = 'unicode61'
        );
        CREATE TABLE archived_chat_homes (
          chat_id TEXT NOT NULL PRIMARY KEY,
          bytes INTEGER NOT NULL,
          files INTEGER NOT NULL,
          archived_at TEXT NOT NULL
        );
        CREATE TABLE archive_state (
          key TEXT NOT NULL PRIMARY KEY,
          value_json TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 2,
    name: 'archived channels',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE archived_channels (
          channel_id TEXT NOT NULL PRIMARY KEY,
          kind TEXT NOT NULL,
          name TEXT NOT NULL,
          created_at TEXT,
          deleted_at TEXT NOT NULL,
          message_count INTEGER NOT NULL,
          members_json TEXT NOT NULL,
          messages BLOB NOT NULL,
          file_bytes INTEGER NOT NULL,
          files INTEGER NOT NULL,
          archived_at TEXT NOT NULL
        );
      `);
    },
  },
];

/** A deleted channel as the archive keeps it: its messages, members, and the files they sent and linked. */
export type ArchiveChannelInput = {
  channelId: string;
  kind: string;
  name: string;
  createdAt: string | null;
  deletedAt: string;
  members: unknown[];
  messages: unknown[];
};

export type ArchivedChannelSummary = {
  channelId: string;
  kind: string;
  name: string;
  createdAt: string | null;
  deletedAt: string;
  messageCount: number;
  fileBytes: number;
  files: number;
};

const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const HOME_FILE_READ_LIMIT = 512 * 1024;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function firstTurnKey(droneId: string, chatName: string, turns: any[]): string | null {
  const at = text(turns[0]?.at) ?? text(turns[0]?.promptAt);
  return at ? `${droneId}\u0000${chatName}\u0000${at}` : null;
}

/** Without a stable chat id, a chat is known by its drone, name and when it started. */
function chatIdentity(input: Pick<ArchiveChatInput, 'chatId' | 'droneId' | 'chatName' | 'createdAt' | 'turns'>): string {
  if (input.chatId) return `chat:${input.chatId}`;
  const started = text(input.turns[0]?.at) ?? input.createdAt ?? '';
  return `legacy:${input.droneId}\u0000${input.chatName}\u0000${started}`;
}

function openArchiveDatabase(file: string): ArchiveConnection {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const require = createRequire(__filename);
  const Database = typeof (globalThis as any).Bun !== 'undefined'
    ? require('bun:sqlite').Database : require('better-sqlite3');
  const db = new Database(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;');
  return db;
}

async function directorySize(root: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const stack = [root];
  while (stack.length) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else {
        try {
          bytes += (await fs.promises.lstat(full)).size;
          files += 1;
        } catch {
          // Gone meanwhile.
        }
      }
    }
  }
  return { bytes, files };
}

export class ArchiveStore {
  private connection: ArchiveConnection | null = null;

  constructor(readonly root: string = droneRootPath('archive')) {}

  get databasePath(): string {
    return path.join(this.root, 'archive.sqlite');
  }

  get homesDirectory(): string {
    return path.join(this.root, 'chat-homes');
  }

  private db(): ArchiveConnection {
    if (!this.connection) {
      const connection = openArchiveDatabase(this.databasePath);
      try {
        applyHubDatabaseMigrations(connection as any, ARCHIVE_MIGRATIONS, 'archive');
      } catch (error) {
        connection.close();
        throw error;
      }
      this.connection = connection;
    }
    return this.connection;
  }

  close(): void {
    this.connection?.close();
    this.connection = null;
  }

  /**
   * Adds a chat, or improves the copy already here: a copy with more turns replaces it, and a deletion time fills in
   * one that was unknown. Returns the archive id, and whether anything changed.
   */
  addChat(input: ArchiveChatInput): { id: number; changed: boolean } {
    const db = this.db();
    const turns = Array.isArray(input.turns) ? input.turns : [];
    const identity = chatIdentity({ ...input, turns });
    const json = JSON.stringify(turns);
    const transcript = zlib.gzipSync(json);
    const lastActivityAt = turns.reduce<string | null>((latest, turn) => {
      const at = archivedTurnTime(turn);
      return at && (!latest || at > latest) ? at : latest;
    }, null);
    const metadata = { ...input.metadata };
    delete (metadata as any).turns;
    delete (metadata as any).pendingPrompts;
    const agent = (metadata as any).agent;
    const agentKind = text(agent?.kind) ?? text(agent?.id) ?? text(typeof agent === 'string' ? agent : null);
    const model = text((metadata as any).model) ?? text(turns.at(-1)?.model);
    const sortAt = input.deletedAt ?? input.lastSeenAt ?? lastActivityAt ?? input.createdAt ?? new Date().toISOString();
    return db.transaction(() => {
      const existing = db.prepare('SELECT id, turn_count, source, deleted_at FROM archived_chats WHERE identity = ?').get(identity) as
        | { id: number; turn_count: number; source: ArchiveSource; deleted_at: string | null }
        | undefined;
      if (existing) {
        const better = turns.length > existing.turn_count || (turns.length === existing.turn_count && input.source !== 'backup' && existing.source === 'backup');
        if (!better) {
          if (!existing.deleted_at && input.deletedAt) {
            db.prepare('UPDATE archived_chats SET deleted_at = ?, sort_at = ? WHERE id = ?').run(input.deletedAt, input.deletedAt, existing.id);
            return { id: existing.id, changed: true };
          }
          return { id: existing.id, changed: false };
        }
        db.prepare('DELETE FROM archived_turn_search WHERE chat = ?').run(existing.id);
        db.prepare(`UPDATE archived_chats SET
            first_turn_key = ?, chat_id = ?, drone_id = ?, drone_name = COALESCE(?, drone_name), repo_path = COALESCE(?, repo_path),
            chat_name = ?, agent_kind = ?, model = ?, created_at = COALESCE(?, created_at), last_activity_at = ?,
            deleted_at = COALESCE(?, deleted_at), last_seen_at = ?, sort_at = ?, source = ?, turn_count = ?,
            original_bytes = ?, stored_bytes = ?, metadata_json = ?, transcript = ?
          WHERE id = ?`).run(
          firstTurnKey(input.droneId, input.chatName, turns), input.chatId, input.droneId, input.droneName, input.repoPath,
          input.chatName, agentKind, model, input.createdAt, lastActivityAt,
          input.deletedAt, input.lastSeenAt, existing.deleted_at ?? sortAt, input.source, turns.length,
          Buffer.byteLength(json), transcript.length, JSON.stringify(metadata), transcript,
          existing.id,
        );
        this.indexTurns(existing.id, turns);
        return { id: existing.id, changed: true };
      }
      const info = db.prepare(`INSERT INTO archived_chats (
          identity, first_turn_key, chat_id, drone_id, drone_name, repo_path, chat_name, agent_kind, model,
          created_at, last_activity_at, deleted_at, last_seen_at, sort_at, archived_at, source,
          turn_count, original_bytes, stored_bytes, metadata_json, transcript
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        identity, firstTurnKey(input.droneId, input.chatName, turns), input.chatId, input.droneId, input.droneName,
        input.repoPath, input.chatName, agentKind, model,
        input.createdAt, lastActivityAt, input.deletedAt, input.lastSeenAt, sortAt, new Date().toISOString(), input.source,
        turns.length, Buffer.byteLength(json), transcript.length, JSON.stringify(metadata), transcript,
      );
      const id = Number(info.lastInsertRowid);
      this.indexTurns(id, turns);
      return { id, changed: true };
    })();
  }

  private indexTurns(id: number, turns: any[]): void {
    const insert = this.db().prepare('INSERT INTO archived_turn_search (text, chat, turn) VALUES (?, ?, ?)');
    turns.forEach((turn, index) => {
      const value = archivedTurnText(turn);
      if (value) insert.run(value, id, index);
    });
  }

  addDrone(input: ArchiveDroneInput): void {
    this.db().prepare(`INSERT INTO archived_drones (
        drone_id, name, repo_path, group_name, runtime, created_at, deleted_at, last_seen_at, source, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(drone_id) DO UPDATE SET
        name = COALESCE(archived_drones.name, excluded.name),
        repo_path = COALESCE(archived_drones.repo_path, excluded.repo_path),
        group_name = COALESCE(archived_drones.group_name, excluded.group_name),
        runtime = COALESCE(archived_drones.runtime, excluded.runtime),
        created_at = COALESCE(archived_drones.created_at, excluded.created_at),
        deleted_at = COALESCE(archived_drones.deleted_at, excluded.deleted_at),
        last_seen_at = COALESCE(excluded.last_seen_at, archived_drones.last_seen_at)`).run(
      input.droneId, input.name, input.repoPath, input.group, input.runtime, input.createdAt,
      input.deletedAt, input.lastSeenAt, input.source, new Date().toISOString(),
    );
    // Chats archived before their drone learn its name.
    if (input.name || input.repoPath) {
      this.db().prepare(`UPDATE archived_chats SET drone_name = COALESCE(drone_name, ?), repo_path = COALESCE(repo_path, ?)
        WHERE drone_id = ?`).run(input.name, input.repoPath, input.droneId);
    }
  }

  hasChat(opts: { chatId?: string | null; identity?: string; firstTurnKey?: string | null }): boolean {
    const db = this.db();
    if (opts.chatId && db.prepare('SELECT 1 FROM archived_chats WHERE chat_id = ?').get(opts.chatId)) return true;
    if (opts.identity && db.prepare('SELECT 1 FROM archived_chats WHERE identity = ?').get(opts.identity)) return true;
    return Boolean(opts.firstTurnKey && db.prepare('SELECT 1 FROM archived_chats WHERE first_turn_key = ?').get(opts.firstTurnKey));
  }

  chatTurnCount(identity: string): number | null {
    const row = this.db().prepare('SELECT turn_count FROM archived_chats WHERE identity = ?').get(identity) as { turn_count: number } | undefined;
    return row ? row.turn_count : null;
  }

  /**
   * Newest first. With a query, chats whose name, drone or repository matches come first, then chats whose
   * transcript matches, each with the best matching turns.
   */
  listChats(opts: { query?: string; droneId?: string; droneIds?: readonly string[] | null; limit?: number; offset?: number } = {}): {
    chats: Array<ArchivedChatSummary & { matches?: ArchiveSearchHit[] }>;
    total: number;
    limit: number;
    offset: number;
  } {
    const db = this.db();
    const limit = Math.max(1, Math.min(200, Math.floor(Number(opts.limit) || 50)));
    const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));
    const filters: string[] = [];
    const params: unknown[] = [];
    if (opts.droneId) {
      filters.push('(c.drone_id = ? OR c.drone_name = ?)');
      params.push(opts.droneId, opts.droneId);
    }
    if (opts.droneIds) {
      if (!opts.droneIds.length) return { chats: [], total: 0, limit, offset };
      filters.push(`c.drone_id IN (${opts.droneIds.map(() => '?').join(', ')})`);
      params.push(...opts.droneIds);
    }
    const query = String(opts.query ?? '').trim();
    const where = (extra: string[] = []) => {
      const all = [...filters, ...extra];
      return all.length ? `WHERE ${all.join(' AND ')}` : '';
    };
    const select = `SELECT c.id, c.chat_id, c.drone_id, c.drone_name, c.repo_path, c.chat_name, c.agent_kind, c.model,
        c.created_at, c.last_activity_at, c.deleted_at, c.last_seen_at, c.archived_at, c.source, c.turn_count,
        c.original_bytes, h.bytes AS home_bytes, h.files AS home_files
      FROM archived_chats c LEFT JOIN archived_chat_homes h ON h.chat_id = c.chat_id`;
    if (!query) {
      const total = Number((db.prepare(`SELECT COUNT(*) AS count FROM archived_chats c ${where()}`).get(...params) as any).count);
      const rows = db.prepare(`${select} ${where()} ORDER BY c.sort_at DESC, c.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
      return { chats: rows.map(summary), total, limit, offset };
    }

    const like = `%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    const named = db.prepare(`${select} ${where([
      "(c.chat_name LIKE ? ESCAPE '\\' OR c.drone_name LIKE ? ESCAPE '\\' OR c.repo_path LIKE ? ESCAPE '\\' OR c.chat_id = ?)",
    ])} ORDER BY c.sort_at DESC, c.id DESC LIMIT 500`).all(...params, like, like, like, query) as any[];
    const hitsByChat = new Map<number, ArchiveSearchHit[]>();
    const terms = query.match(/[\p{L}\p{N}_-]+/gu) ?? [];
    if (terms.length) {
      const ftsQuery = terms.slice(0, 20).map((term) => `"${term.replace(/"/g, '""')}"`).join(' AND ');
      const hits = db.prepare(`SELECT chat, turn, snippet(archived_turn_search, 0, char(2), char(3), '…', 24) AS snippet
        FROM archived_turn_search WHERE archived_turn_search MATCH ? ORDER BY bm25(archived_turn_search) LIMIT 2000`)
        .all(ftsQuery) as Array<{ chat: number; turn: number; snippet: string }>;
      for (const hit of hits) {
        const list = hitsByChat.get(Number(hit.chat)) ?? [];
        if (list.length < 3) list.push({ turn: Number(hit.turn), snippet: hit.snippet });
        hitsByChat.set(Number(hit.chat), list);
      }
    }
    const namedIds = new Set(named.map((row) => Number(row.id)));
    const transcriptIds = [...hitsByChat.keys()].filter((id) => !namedIds.has(id));
    const transcriptRows: any[] = [];
    for (let index = 0; index < transcriptIds.length; index += 500) {
      const chunk = transcriptIds.slice(index, index + 500);
      transcriptRows.push(...db.prepare(`${select} ${where([`c.id IN (${chunk.map(() => '?').join(', ')})`])}`).all(...params, ...chunk) as any[]);
    }
    const order = new Map(transcriptIds.map((id, index) => [id, index]));
    transcriptRows.sort((left, right) => order.get(Number(left.id))! - order.get(Number(right.id))!);
    const all = [...named, ...transcriptRows];
    return {
      chats: all.slice(offset, offset + limit).map((row) => {
        const matches = hitsByChat.get(Number(row.id));
        return { ...summary(row), ...(matches ? { matches } : {}) };
      }),
      total: all.length,
      limit,
      offset,
    };
  }

  readChatSummary(id: number): ArchivedChatSummary | null {
    const row = this.db().prepare(`SELECT c.id, c.chat_id, c.drone_id, c.drone_name, c.repo_path, c.chat_name, c.agent_kind,
        c.model, c.created_at, c.last_activity_at, c.deleted_at, c.last_seen_at, c.archived_at, c.source, c.turn_count,
        c.original_bytes, h.bytes AS home_bytes, h.files AS home_files
      FROM archived_chats c LEFT JOIN archived_chat_homes h ON h.chat_id = c.chat_id WHERE c.id = ?`).get(id);
    return row ? summary(row) : null;
  }

  /** One archived chat with a window of its turns; `offset` counts from the first turn. */
  readChat(id: number, opts: { offset?: number; limit?: number } = {}): {
    chat: ArchivedChatSummary & { metadata: Record<string, unknown> };
    turns: any[];
    offset: number;
  } | null {
    const row = this.db().prepare(`SELECT c.*, h.bytes AS home_bytes, h.files AS home_files
      FROM archived_chats c LEFT JOIN archived_chat_homes h ON h.chat_id = c.chat_id WHERE c.id = ?`).get(id) as any;
    if (!row) return null;
    const turns = JSON.parse(zlib.gunzipSync(row.transcript).toString('utf8')) as any[];
    const limit = Math.max(1, Math.floor(Number(opts.limit) || turns.length || 1));
    const offset = Math.max(0, Math.min(turns.length, Math.floor(Number(opts.offset) || 0)));
    return {
      chat: { ...summary(row), metadata: JSON.parse(row.metadata_json || '{}') },
      turns: turns.slice(offset, offset + limit),
      offset,
    };
  }

  listDrones(): Array<{ droneId: string; name: string | null; repoPath: string | null; group: string | null; createdAt: string | null; deletedAt: string | null; chats: number }> {
    const rows = this.db().prepare(`SELECT d.drone_id, d.name, d.repo_path, d.group_name, d.created_at, d.deleted_at,
        (SELECT COUNT(*) FROM archived_chats c WHERE c.drone_id = d.drone_id) AS chats
      FROM archived_drones d ORDER BY COALESCE(d.deleted_at, d.last_seen_at, d.archived_at) DESC`).all() as any[];
    return rows.map((row) => ({
      droneId: row.drone_id,
      name: row.name,
      repoPath: row.repo_path,
      group: row.group_name,
      createdAt: row.created_at,
      deletedAt: row.deleted_at,
      chats: Number(row.chats),
    }));
  }

  storage(): ArchiveStorage {
    const db = this.db();
    const chats = db.prepare(`SELECT COUNT(*) AS chats, COALESCE(SUM(turn_count), 0) AS turns,
      COALESCE(SUM(original_bytes), 0) AS original, COALESCE(SUM(stored_bytes), 0) AS stored FROM archived_chats`).get() as any;
    const drones = db.prepare('SELECT COUNT(*) AS count FROM archived_drones').get() as any;
    const homes = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(files), 0) AS files
      FROM archived_chat_homes`).get() as any;
    const channels = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(message_count), 0) AS messages,
      COALESCE(SUM(file_bytes), 0) AS bytes, COALESCE(SUM(files), 0) AS files FROM archived_channels`).get() as any;
    const fileBytes = ['', '-wal', '-shm'].reduce((total, suffix) => {
      try {
        return total + fs.statSync(`${this.databasePath}${suffix}`).size;
      } catch {
        return total;
      }
    }, 0);
    return {
      transcripts: {
        chats: Number(chats.chats),
        drones: Number(drones.count),
        turns: Number(chats.turns),
        originalBytes: Number(chats.original),
        storedBytes: Number(chats.stored),
        fileBytes,
      },
      homes: { count: Number(homes.count), bytes: Number(homes.bytes), files: Number(homes.files) },
      channels: { count: Number(channels.count), messages: Number(channels.messages), fileBytes: Number(channels.bytes), files: Number(channels.files) },
    };
  }

  get channelFilesDirectory(): string {
    return path.join(this.root, 'channel-files');
  }

  /**
   * Keeps a deleted channel: its messages (gzipped) and members here, and its files folder moved beside them, so what
   * was said and sent there can still be read. Returns the bytes of files taken.
   */
  async archiveChannel(input: ArchiveChannelInput, folder: string | null): Promise<{ fileBytes: number; files: number }> {
    if (!CHAT_ID.test(input.channelId)) throw new Error(`Invalid channel id: ${input.channelId}`);
    let size = { bytes: 0, files: 0 };
    if (folder) {
      size = await directorySize(folder);
      const target = path.join(this.channelFilesDirectory, input.channelId);
      await fs.promises.mkdir(this.channelFilesDirectory, { recursive: true });
      await fs.promises.rm(target, { recursive: true, force: true });
      try {
        await fs.promises.rename(folder, target);
      } catch (error: any) {
        if (error?.code !== 'EXDEV') throw error;
        await fs.promises.cp(folder, target, { recursive: true, verbatimSymlinks: true });
        await fs.promises.rm(folder, { recursive: true, force: true });
      }
    }
    this.db().prepare(`INSERT OR REPLACE INTO archived_channels
      (channel_id, kind, name, created_at, deleted_at, message_count, members_json, messages, file_bytes, files, archived_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      input.channelId,
      input.kind,
      input.name,
      input.createdAt,
      input.deletedAt,
      input.messages.length,
      JSON.stringify(input.members),
      zlib.gzipSync(JSON.stringify(input.messages)),
      size.bytes,
      size.files,
      new Date().toISOString(),
    );
    return { fileBytes: size.bytes, files: size.files };
  }

  listChannels(): ArchivedChannelSummary[] {
    return (this.db().prepare(`SELECT channel_id, kind, name, created_at, deleted_at, message_count, file_bytes, files
      FROM archived_channels ORDER BY deleted_at DESC`).all() as any[]).map((row) => ({
      channelId: row.channel_id,
      kind: row.kind,
      name: row.name,
      createdAt: row.created_at,
      deletedAt: row.deleted_at,
      messageCount: Number(row.message_count),
      fileBytes: Number(row.file_bytes),
      files: Number(row.files),
    }));
  }

  readChannel(channelId: string): (ArchivedChannelSummary & { members: unknown[]; messages: unknown[] }) | null {
    const row = this.db().prepare('SELECT * FROM archived_channels WHERE channel_id = ?').get(channelId) as any;
    if (!row) return null;
    return {
      channelId: row.channel_id,
      kind: row.kind,
      name: row.name,
      createdAt: row.created_at,
      deletedAt: row.deleted_at,
      messageCount: Number(row.message_count),
      fileBytes: Number(row.file_bytes),
      files: Number(row.files),
      members: JSON.parse(row.members_json),
      messages: JSON.parse(zlib.gunzipSync(row.messages).toString('utf8')),
    };
  }

  /** Deletes archived channels' files; their messages stay. Returns what was freed. */
  async purgeChannelFiles(): Promise<{ count: number; bytes: number; files: number }> {
    const { count, fileBytes, files } = this.storage().channels;
    this.db().prepare('UPDATE archived_channels SET file_bytes = 0, files = 0').run();
    const doomed = `${this.channelFilesDirectory}.purging-${process.pid}-${Date.now()}`;
    try {
      await fs.promises.rename(this.channelFilesDirectory, doomed);
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
      return { count, bytes: fileBytes, files };
    }
    await fs.promises.rm(doomed, { recursive: true, force: true });
    return { count, bytes: fileBytes, files };
  }

  /**
   * Moves a deleted chat's home folder into the archive. Empty folders are not worth keeping and are left for the
   * caller to delete. Returns whether the folder was taken.
   */
  async archiveHome(chatId: string, folder: string): Promise<boolean> {
    if (!CHAT_ID.test(chatId)) return false;
    const size = await directorySize(folder);
    if (!size.files) return false;
    const target = this.homeRoot(chatId);
    await fs.promises.mkdir(this.homesDirectory, { recursive: true });
    await fs.promises.rm(target, { recursive: true, force: true });
    try {
      await fs.promises.rename(folder, target);
    } catch (error: any) {
      if (error?.code !== 'EXDEV') throw error;
      await fs.promises.cp(folder, target, { recursive: true, verbatimSymlinks: true });
      await fs.promises.rm(folder, { recursive: true, force: true });
    }
    this.db().prepare(`INSERT OR REPLACE INTO archived_chat_homes (chat_id, bytes, files, archived_at) VALUES (?, ?, ?, ?)`)
      .run(chatId, size.bytes, size.files, new Date().toISOString());
    return true;
  }

  /**
   * Deletes every archived home folder; transcripts stay. The folder is moved aside first, so homes archived while it
   * is being deleted are not lost with it. Returns what was freed.
   */
  async purgeHomes(): Promise<{ count: number; bytes: number; files: number }> {
    const freed = this.storage().homes;
    const doomed = `${this.homesDirectory}.purging-${process.pid}-${Date.now()}`;
    this.db().prepare('DELETE FROM archived_chat_homes').run();
    try {
      await fs.promises.rename(this.homesDirectory, doomed);
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
      return freed;
    }
    await fs.promises.rm(doomed, { recursive: true, force: true });
    return freed;
  }

  homeRoot(chatId: string): string {
    if (!CHAT_ID.test(chatId)) throw new Error(`Invalid chat id: ${chatId}`);
    return path.join(this.homesDirectory, chatId);
  }

  hasHome(chatId: string | null): boolean {
    return Boolean(chatId && CHAT_ID.test(chatId) && this.db().prepare('SELECT 1 FROM archived_chat_homes WHERE chat_id = ?').get(chatId));
  }

  /** A folder listing, or a file's text, inside an archived chat home. Never leaves the home. */
  readHome(chatId: string, relativePath = ''): { kind: 'directory'; path: string; entries: ArchiveHomeEntry[] }
    | { kind: 'file'; path: string; bytes: number; text: string | null; truncated: boolean }
    | null {
    if (!this.hasHome(chatId)) return null;
    let root: string;
    try {
      root = fs.realpathSync(this.homeRoot(chatId));
    } catch {
      // Recorded, but the folder was removed by hand.
      return null;
    }
    const clean = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const target = path.resolve(root, clean);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) throw new Error('path is outside the chat home');
    let real: string;
    try {
      real = fs.realpathSync(target);
    } catch {
      return null;
    }
    if (real !== root && !real.startsWith(`${root}${path.sep}`)) throw new Error('path is outside the chat home');
    const stat = fs.statSync(real);
    const shown = path.relative(root, real).split(path.sep).join('/');
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(real, { withFileTypes: true }).map((entry): ArchiveHomeEntry => {
        const full = path.join(real, entry.name);
        let bytes: number | null = null;
        if (!entry.isDirectory()) {
          try {
            bytes = fs.statSync(full).size;
          } catch {
            bytes = null;
          }
        }
        return {
          name: entry.name,
          path: shown ? `${shown}/${entry.name}` : entry.name,
          kind: entry.isDirectory() ? 'directory' : 'file',
          bytes,
        };
      });
      entries.sort((left, right) => (left.kind === right.kind ? left.name.localeCompare(right.name) : left.kind === 'directory' ? -1 : 1));
      return { kind: 'directory', path: shown, entries };
    }
    const handle = fs.openSync(real, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(stat.size, HOME_FILE_READ_LIMIT));
      fs.readSync(handle, buffer, 0, buffer.length, 0);
      const binary = buffer.includes(0);
      return {
        kind: 'file',
        path: shown,
        bytes: stat.size,
        text: binary ? null : buffer.toString('utf8'),
        truncated: stat.size > buffer.length,
      };
    } finally {
      fs.closeSync(handle);
    }
  }

  readState<T>(key: string): T | null {
    const row = this.db().prepare('SELECT value_json FROM archive_state WHERE key = ?').get(key) as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as T) : null;
  }

  writeState(key: string, value: unknown): void {
    this.db().prepare('INSERT OR REPLACE INTO archive_state (key, value_json) VALUES (?, ?)').run(key, JSON.stringify(value));
  }

  transaction<T>(run: () => T): T {
    return this.db().transaction(run)();
  }
}

function summary(row: any): ArchivedChatSummary {
  return {
    id: Number(row.id),
    chatId: row.chat_id ?? null,
    droneId: row.drone_id,
    droneName: row.drone_name ?? null,
    repoPath: row.repo_path ?? null,
    chatName: row.chat_name,
    agentKind: row.agent_kind ?? null,
    model: row.model ?? null,
    createdAt: row.created_at ?? null,
    lastActivityAt: row.last_activity_at ?? null,
    deletedAt: row.deleted_at ?? null,
    lastSeenAt: row.last_seen_at ?? null,
    archivedAt: row.archived_at,
    source: row.source,
    turnCount: Number(row.turn_count),
    transcriptBytes: Number(row.original_bytes),
    home: row.home_bytes != null ? { bytes: Number(row.home_bytes), files: Number(row.home_files) } : null,
  };
}

let store: ArchiveStore | null = null;

export function getArchiveStore(): ArchiveStore {
  store ??= new ArchiveStore();
  return store;
}

export function resetArchiveStoreForTests(): void {
  store?.close();
  store = null;
}
