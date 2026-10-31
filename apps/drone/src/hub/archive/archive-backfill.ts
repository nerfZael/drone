import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { droneRootPath } from '../../host/paths';
import { hubDatabasePath } from '../../host/hub-database';
import type { ArchiveStore } from './archive-store';

/**
 * Fills the archive with chats deleted before it existed, from what the Hub still has on disk: its SQLite backups
 * (current and older layouts) and old registry JSON snapshots. A chat counts as deleted when it is in a backup but not
 * live (active or trashed) anymore. Backups are read newest first and a chat keeps its most complete copy. Each backup
 * is read once; running it again only reads backups made since.
 *
 * Reading a backup means synchronous SQLite work on files of a gigabyte or more, so the Hub runs it in a worker thread.
 *
 * Chat homes cannot be backfilled: they were deleted with their chats and backups never held them.
 */

type ReadDatabase = {
  prepare(sql: string): { all(...params: unknown[]): any[]; get(...params: unknown[]): any };
  close(): void;
};

export type ArchiveBackfillStatus = {
  state: 'idle' | 'running' | 'done' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  sourcesTotal: number;
  sourcesDone: number;
  chatsAdded: number;
  dronesAdded: number;
  skippedSources: number;
  error: string | null;
};

type Source = { kind: 'sqlite' | 'registry-json'; file: string; at: string };

type LiveState = {
  chatIds: Set<string>;
  chatKeys: Set<string>;
  renamedKeys: Set<string>;
  droneIds: Set<string>;
  droneTurnTimes: Set<string>;
  chatDeletedAt: Map<string, string>;
  droneDeletedAt: Map<string, string>;
};

type Candidate = {
  chatId: string | null;
  droneId: string;
  chatName: string;
  createdAt: string | null;
  metadata: Record<string, unknown>;
  turnCount: number;
  turns: () => any[];
};

type DroneInfo = { name: string | null; repoPath: string | null; group: string | null; runtime: string | null; createdAt: string | null };

const STATUS_KEY = 'backfill';
/** Backups already read, by path, with the size and time they had then. */
const READ_SOURCES_KEY = 'backfill-sources';

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function key(droneId: string, chatName: string): string {
  return `${droneId}\u0000${chatName}`;
}

function parseJson(raw: unknown): any {
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function openReadOnly(file: string): ReadDatabase {
  const require = createRequire(__filename);
  if ((globalThis as any).Bun) return new (require('bun:sqlite').Database)(file, { readonly: true });
  return new (require('better-sqlite3'))(file, { readonly: true, fileMustExist: true });
}

function tableNames(db: ReadDatabase): Set<string> {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row: any) => String(row.name)));
}

const yieldToHub = () => new Promise((resolve) => setImmediate(resolve));

/** Every backup this Hub keeps, newest first. */
export function listArchiveBackfillSources(root = droneRootPath()): Source[] {
  const sources: Source[] = [];
  const add = (kind: Source['kind'], file: string) => {
    try {
      const stat = fs.statSync(file);
      if (stat.isFile() && stat.size > 0) sources.push({ kind, file, at: stat.mtime.toISOString() });
    } catch {
      // Rotated away meanwhile.
    }
  };
  const list = (dir: string) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  const backups = path.join(root, 'backups');
  for (const dir of list(backups)) {
    const full = path.join(backups, dir);
    for (const name of list(full)) {
      if (name.endsWith('.sqlite')) add('sqlite', path.join(full, name));
    }
  }
  for (const name of list(root)) {
    const full = path.join(root, name);
    if (/^hub\.sqlite\..+\.bak$/.test(name)) add('sqlite', full);
    else if (/^registry[.-].*/.test(name) && !name.endsWith('.lock')) add('registry-json', full);
    else if (name.startsWith('forensic-')) add('sqlite', path.join(full, 'hub.sqlite'));
  }
  return sources.sort((left, right) => right.at.localeCompare(left.at) || left.file.localeCompare(right.file));
}

function readLiveState(hubPath: string): LiveState {
  const connection = openReadOnly(hubPath);
  try {
    const tables = tableNames(connection);
    const rows = (sql: string, table: string) => (tables.has(table) ? (connection.prepare(sql).all() as any[]) : []);
    const state: LiveState = {
      chatIds: new Set(),
      chatKeys: new Set(),
      renamedKeys: new Set(),
      droneIds: new Set(),
      droneTurnTimes: new Set(),
      chatDeletedAt: new Map(),
      droneDeletedAt: new Map(),
    };
    for (const row of rows("SELECT drone_id, chat_name, json_extract(metadata_json, '$.id') AS chat_id FROM canonical_chats", 'canonical_chats')) {
      state.chatKeys.add(key(row.drone_id, row.chat_name));
      if (row.chat_id) state.chatIds.add(String(row.chat_id).trim());
    }
    for (const row of rows('SELECT drone_id, chat_name, chat_id FROM canonical_trashed_chat_ids', 'canonical_trashed_chat_ids')) {
      state.chatKeys.add(key(row.drone_id, row.chat_name));
      if (row.chat_id) state.chatIds.add(String(row.chat_id).trim());
    }
    for (const row of rows('SELECT DISTINCT drone_id, at FROM canonical_chat_turns', 'canonical_chat_turns')) {
      state.droneTurnTimes.add(key(row.drone_id, row.at));
    }
    for (const row of rows('SELECT drone_id, chat_name, reason, deleted_at FROM canonical_chat_tombstones', 'canonical_chat_tombstones')) {
      if (row.reason === 'renamed') state.renamedKeys.add(key(row.drone_id, row.chat_name));
      else state.chatDeletedAt.set(key(row.drone_id, row.chat_name), row.deleted_at);
    }
    for (const row of rows("SELECT drone_id, chat_name, deleted_at FROM canonical_trashed_chat_tombstones WHERE reason = 'deleted'", 'canonical_trashed_chat_tombstones')) {
      state.chatDeletedAt.set(key(row.drone_id, row.chat_name), row.deleted_at);
    }
    for (const table of ['hub_canonical_drones', 'hub_canonical_trashed_drones', 'hub_canonical_pending_drones']) {
      for (const row of rows(`SELECT drone_id FROM ${table}`, table)) state.droneIds.add(row.drone_id);
    }
    for (const row of rows('SELECT drone_id, deleted_at FROM canonical_drone_chat_tombstones', 'canonical_drone_chat_tombstones')) {
      state.droneDeletedAt.set(row.drone_id, row.deleted_at);
    }
    for (const row of rows('SELECT drone_id, deleted_at FROM hub_drone_lifecycle_tombstones', 'hub_drone_lifecycle_tombstones')) {
      state.droneDeletedAt.set(row.drone_id, row.deleted_at);
    }
    return state;
  } finally {
    connection.close();
  }
}

function sourceSignature(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return null;
  }
}

function droneFromLifecycle(lifecycle: any): DroneInfo {
  return {
    name: text(lifecycle?.name),
    repoPath: text(lifecycle?.repoPath),
    group: text(lifecycle?.group),
    runtime: text(lifecycle?.runtime),
    createdAt: text(lifecycle?.createdAt),
  };
}

/** Chats in a backup in today's layout: canonical chats with their turns, plus trashed chats. */
function* currentLayoutCandidates(db: ReadDatabase, tables: Set<string>): Generator<Candidate> {
  const turnCounts = new Map<string, number>();
  for (const row of db.prepare('SELECT drone_id, chat_name, COUNT(*) AS count FROM canonical_chat_turns GROUP BY drone_id, chat_name').all()) {
    turnCounts.set(key(row.drone_id, row.chat_name), Number(row.count));
  }
  for (const row of db.prepare('SELECT drone_id, chat_name, created_at, metadata_json FROM canonical_chats').all()) {
    const metadata = parseJson(row.metadata_json) ?? {};
    yield {
      chatId: text(metadata.id),
      droneId: row.drone_id,
      chatName: row.chat_name,
      createdAt: text(row.created_at) ?? text(metadata.createdAt),
      metadata,
      turnCount: turnCounts.get(key(row.drone_id, row.chat_name)) ?? 0,
      turns: () => db.prepare('SELECT turn_json FROM canonical_chat_turns WHERE drone_id = ? AND chat_name = ? ORDER BY ordinal')
        .all(row.drone_id, row.chat_name).map((turn: any) => parseJson(turn.turn_json)).filter(Boolean),
    };
  }
  for (const table of ['canonical_trashed_chats', 'canonical_archived_chats']) {
    if (!tables.has(table)) continue;
    for (const row of db.prepare(`SELECT drone_id, chat_name, chat_json FROM ${table}`).all()) {
      const chat = parseJson(row.chat_json) ?? {};
      const turns = Array.isArray(chat.turns) ? chat.turns : [];
      yield {
        chatId: text(chat.id),
        droneId: row.drone_id,
        chatName: row.chat_name,
        createdAt: text(chat.createdAt),
        metadata: chat,
        turnCount: turns.length,
        turns: () => turns,
      };
    }
  }
}

/** The June–July layout: turns in chat_turns, chat metadata inside each drone's JSON. */
function* olderLayoutCandidates(db: ReadDatabase): Generator<Candidate> {
  const chatsByKey = new Map<string, any>();
  for (const row of db.prepare('SELECT drone_id, drone_json FROM hub_drones').all()) {
    const drone = parseJson(row.drone_json) ?? {};
    for (const [chatName, chat] of Object.entries(drone.chats ?? {})) chatsByKey.set(key(row.drone_id, chatName), chat);
  }
  for (const row of db.prepare('SELECT drone_id, chat_name, COUNT(*) AS count FROM chat_turns GROUP BY drone_id, chat_name').all()) {
    const metadata = chatsByKey.get(key(row.drone_id, row.chat_name)) ?? {};
    yield {
      chatId: text(metadata.id),
      droneId: row.drone_id,
      chatName: row.chat_name,
      createdAt: text(metadata.createdAt),
      metadata,
      turnCount: Number(row.count),
      turns: () => db.prepare('SELECT turn_json FROM chat_turns WHERE drone_id = ? AND chat_name = ? ORDER BY at, prompt_id')
        .all(row.drone_id, row.chat_name).map((turn: any) => parseJson(turn.turn_json)).filter(Boolean),
    };
  }
}

function dronesInSqlite(db: ReadDatabase, tables: Set<string>): Map<string, DroneInfo> {
  const drones = new Map<string, DroneInfo>();
  for (const table of ['hub_canonical_drones', 'hub_canonical_trashed_drones', 'hub_canonical_archived_drones', 'hub_canonical_pending_drones']) {
    if (!tables.has(table)) continue;
    for (const row of db.prepare(`SELECT drone_id, lifecycle_json FROM ${table}`).all()) {
      if (!drones.has(row.drone_id)) drones.set(row.drone_id, droneFromLifecycle(parseJson(row.lifecycle_json)));
    }
  }
  if (tables.has('hub_drones')) {
    for (const row of db.prepare('SELECT drone_id, name, repo_path, group_name, runtime_kind, created_at FROM hub_drones').all()) {
      if (!drones.has(row.drone_id)) {
        drones.set(row.drone_id, {
          name: text(row.name),
          repoPath: text(row.repo_path),
          group: text(row.group_name),
          runtime: text(row.runtime_kind),
          createdAt: text(row.created_at),
        });
      }
    }
  }
  return drones;
}

/** Old registry snapshots: drones (live, pending and archived) with their chats and turns inline. */
function registryCandidates(registry: any): { candidates: Candidate[]; drones: Map<string, DroneInfo> } {
  const candidates: Candidate[] = [];
  const drones = new Map<string, DroneInfo>();
  for (const bucket of ['drones', 'pending', 'archived', 'trashed']) {
    for (const [droneKey, drone] of Object.entries<any>(registry?.[bucket] ?? {})) {
      if (!drone || typeof drone !== 'object') continue;
      const droneId = text(drone.id) ?? droneKey;
      if (!drones.has(droneId)) drones.set(droneId, droneFromLifecycle(drone));
      for (const chatsKey of ['chats', 'archivedChats', 'trashedChats']) {
        for (const [chatName, raw] of Object.entries<any>(drone[chatsKey] ?? {})) {
          const chat = raw?.chat && typeof raw.chat === 'object' ? raw.chat : raw;
          if (!chat || typeof chat !== 'object') continue;
          const turns = Array.isArray(chat.turns) ? chat.turns : [];
          candidates.push({
            chatId: text(chat.id),
            droneId,
            chatName,
            createdAt: text(chat.createdAt),
            metadata: chat,
            turnCount: turns.length,
            turns: () => turns,
          });
        }
      }
    }
  }
  return { candidates, drones };
}

export type ArchiveBackfillOptions = {
  /** The Hub's data folder: where backups are found. */
  droneRoot?: string;
  hubPath?: string;
  sources?: () => Source[];
  /** Runs in a worker thread, so the Hub stays responsive. */
  inWorker?: boolean;
};

export class ArchiveBackfill {
  private running: Promise<ArchiveBackfillStatus> | null = null;

  constructor(
    private readonly archive: () => ArchiveStore,
    private readonly options: ArchiveBackfillOptions = {},
  ) {}

  status(): ArchiveBackfillStatus {
    const stored = this.archive().readState<ArchiveBackfillStatus>(STATUS_KEY);
    const status: ArchiveBackfillStatus = stored ?? {
      state: 'idle', startedAt: null, finishedAt: null, sourcesTotal: 0, sourcesDone: 0,
      chatsAdded: 0, dronesAdded: 0, skippedSources: 0, error: null,
    };
    // A run the Hub stopped in the middle of is not running anymore.
    return status.state === 'running' && !this.running ? { ...status, state: 'failed', error: status.error ?? 'Stopped when the Hub stopped.' } : status;
  }

  /** Starts a run unless one is going; resolves when it ends. */
  start(): Promise<ArchiveBackfillStatus> {
    this.running ??= (this.options.inWorker ? this.runInWorker() : this.run()).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private runInWorker(): Promise<ArchiveBackfillStatus> {
    const archive = this.archive();
    return new Promise((resolve) => {
      const worker = new Worker(path.join(__dirname, `archive-backfill-worker${path.extname(__filename)}`), {
        workerData: {
          archiveRoot: archive.root,
          droneRoot: this.options.droneRoot ?? droneRootPath(),
          hubPath: this.options.hubPath ?? hubDatabasePath(),
        },
      });
      worker.once('error', (error) => console.warn('[archive] backfill worker failed', error));
      worker.once('exit', () => {
        const status = this.status();
        resolve(status.state === 'running' ? { ...status, state: 'failed', error: status.error ?? 'The backfill worker stopped.' } : status);
      });
    });
  }

  get isRunning(): boolean {
    return Boolean(this.running);
  }

  /** Reads every backup not read before, in this thread. */
  async run(): Promise<ArchiveBackfillStatus> {
    const archive = this.archive();
    const sources = this.options.sources?.() ?? listArchiveBackfillSources(this.options.droneRoot);
    const read = archive.readState<Record<string, string>>(READ_SOURCES_KEY) ?? {};
    const status: ArchiveBackfillStatus = {
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      sourcesTotal: sources.length,
      sourcesDone: 0,
      chatsAdded: 0,
      dronesAdded: 0,
      skippedSources: 0,
      error: null,
    };
    archive.writeState(STATUS_KEY, status);
    try {
      const live = readLiveState(this.options.hubPath ?? hubDatabasePath());
      const archivedDrones = new Set<string>();
      for (const source of sources) {
        await yieldToHub();
        const signature = sourceSignature(source.file);
        if (signature && read[source.file] === signature) {
          status.sourcesDone += 1;
          continue;
        }
        try {
          const added = source.kind === 'sqlite'
            ? await this.fromSqlite(archive, live, source, archivedDrones)
            : await this.fromRegistryJson(archive, live, source, archivedDrones);
          status.chatsAdded += added.chats;
          status.dronesAdded += added.drones;
          if (signature) {
            read[source.file] = signature;
            archive.writeState(READ_SOURCES_KEY, read);
          }
        } catch (error) {
          status.skippedSources += 1;
          console.warn('[archive] backfill skipped a backup it could not read', source.file, error);
        }
        status.sourcesDone += 1;
        archive.writeState(STATUS_KEY, status);
      }
      status.state = 'done';
    } catch (error) {
      status.state = 'failed';
      status.error = error instanceof Error ? error.message : String(error);
    }
    status.finishedAt = new Date().toISOString();
    archive.writeState(STATUS_KEY, status);
    return status;
  }

  private async fromSqlite(archive: ArchiveStore, live: LiveState, source: Source, archivedDrones: Set<string>) {
    const db = openReadOnly(source.file);
    try {
      const tables = tableNames(db);
      const drones = dronesInSqlite(db, tables);
      const candidates = tables.has('canonical_chats') && tables.has('canonical_chat_turns')
        ? currentLayoutCandidates(db, tables)
        : tables.has('chat_turns') && tables.has('hub_drones')
          ? olderLayoutCandidates(db)
          : null;
      if (!candidates) {
        if (tables.has('hub_registry_state')) {
          const row = db.prepare("SELECT registry_json FROM hub_registry_state WHERE id = 'current'").get();
          const registry = parseJson(row?.registry_json);
          if (registry) return await this.addCandidates(archive, live, source, registryCandidates(registry), archivedDrones);
        }
        return { chats: 0, drones: 0 };
      }
      return await this.addCandidates(archive, live, source, { candidates, drones }, archivedDrones);
    } finally {
      db.close();
    }
  }

  private async fromRegistryJson(archive: ArchiveStore, live: LiveState, source: Source, archivedDrones: Set<string>) {
    const registry = parseJson(fs.readFileSync(source.file, 'utf8'));
    if (!registry || typeof registry !== 'object') return { chats: 0, drones: 0 };
    return await this.addCandidates(archive, live, source, registryCandidates(registry), archivedDrones);
  }

  private async addCandidates(
    archive: ArchiveStore,
    live: LiveState,
    source: Source,
    found: { candidates: Iterable<Candidate>; drones: Map<string, DroneInfo> },
    archivedDrones: Set<string>,
  ): Promise<{ chats: number; drones: number }> {
    let chats = 0;
    let drones = 0;
    let sinceYield = 0;
    for (const candidate of found.candidates) {
      if (!candidate.turnCount || !this.isDeleted(live, candidate)) continue;
      const known = candidate.chatId ? archive.chatTurnCount(`chat:${candidate.chatId}`) : null;
      if (known !== null && known >= candidate.turnCount) continue;
      const turns = candidate.turns();
      if (!turns.length) continue;
      if (!candidate.chatId) {
        const at = text(turns[0]?.at);
        const legacyCount = archive.chatTurnCount(`legacy:${key(key(candidate.droneId, candidate.chatName), at ?? candidate.createdAt ?? '')}`);
        // Otherwise it may be archived already from a newer backup, where it had gained an id.
        if (legacyCount !== null ? legacyCount >= turns.length : at && archive.hasChat({ firstTurnKey: key(key(candidate.droneId, candidate.chatName), at) })) {
          continue;
        }
      }
      const drone = found.drones.get(candidate.droneId) ?? null;
      const chatKey = key(candidate.droneId, candidate.chatName);
      const result = archive.addChat({
        chatId: candidate.chatId,
        droneId: candidate.droneId,
        chatName: candidate.chatName,
        droneName: drone?.name ?? null,
        repoPath: drone?.repoPath ?? null,
        createdAt: candidate.createdAt,
        deletedAt: live.chatDeletedAt.get(chatKey) ?? live.droneDeletedAt.get(candidate.droneId) ?? null,
        lastSeenAt: source.at,
        source: 'backup',
        metadata: candidate.metadata,
        turns,
      });
      if (result.changed) chats += 1;
      if (drone && !live.droneIds.has(candidate.droneId) && !archivedDrones.has(candidate.droneId)) {
        archivedDrones.add(candidate.droneId);
        archive.addDrone({
          droneId: candidate.droneId,
          ...drone,
          deletedAt: live.droneDeletedAt.get(candidate.droneId) ?? null,
          lastSeenAt: source.at,
          source: 'backup',
        });
        drones += 1;
      }
      if (++sinceYield >= 10) {
        sinceYield = 0;
        await yieldToHub();
      }
    }
    return { chats, drones };
  }

  /** Whether a chat found in a backup is gone from the Hub now. */
  private isDeleted(live: LiveState, candidate: Candidate): boolean {
    if (candidate.chatId) return !live.chatIds.has(candidate.chatId);
    const chatKey = key(candidate.droneId, candidate.chatName);
    if (live.chatKeys.has(chatKey) || live.renamedKeys.has(chatKey)) return false;
    // Older chats had no id; one renamed or given an id since still shares its first turn with a live chat.
    const turns = candidate.turnCount ? candidate.turns() : [];
    const at = text(turns[0]?.at);
    return !(at && live.droneTurnTimes.has(key(candidate.droneId, at)));
  }
}
