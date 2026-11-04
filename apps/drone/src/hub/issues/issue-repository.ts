import crypto from 'node:crypto';
import {
  issueScopeKey,
  type IssueActor,
  type IssueEvent,
  type IssueEventKind,
  type IssueRecord,
  type IssueScope,
  type IssueStatus,
} from '@drone/hub-model';
import {
  applyHubDatabaseMigrations,
  type HubDatabase,
  type HubDatabaseMigration,
} from '../../host/hub-database';

export const ISSUE_MIGRATIONS: readonly HubDatabaseMigration[] = [
  {
    version: 1,
    name: 'issues',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE issues (
          id TEXT PRIMARY KEY,
          number INTEGER NOT NULL UNIQUE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL,
          scope_kind TEXT NOT NULL,
          scope_key TEXT NOT NULL,
          scope_json TEXT NOT NULL,
          created_by_json TEXT NOT NULL,
          created_by_key TEXT NOT NULL,
          assignee_json TEXT NOT NULL,
          assignee_key TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          closed_at TEXT,
          deleted_at TEXT
        );
        CREATE INDEX idx_issues_updated ON issues (deleted_at, updated_at);
        CREATE INDEX idx_issues_scope ON issues (scope_key, status);

        CREATE TABLE issue_events (
          id TEXT PRIMARY KEY,
          issue_number INTEGER NOT NULL,
          kind TEXT NOT NULL,
          actor_json TEXT NOT NULL,
          before_text TEXT,
          after_text TEXT,
          at TEXT NOT NULL
        );
        CREATE INDEX idx_issue_events_issue ON issue_events (issue_number, at);

        CREATE TABLE issue_mentions (
          issue_number INTEGER NOT NULL,
          source_kind TEXT NOT NULL,
          source_id TEXT NOT NULL,
          source_label TEXT NOT NULL,
          source_json TEXT NOT NULL DEFAULT '{}',
          at TEXT NOT NULL,
          PRIMARY KEY (issue_number, source_kind, source_id)
        );
      `);
    },
  },
];

/** Who, as stored for filtering: 'user', or the chat's id. */
export function actorKey(actor: IssueActor): string {
  return actor.kind === 'user' ? 'user' : `chat:${actor.id}`;
}

export type IssueListFilters = {
  statuses?: IssueStatus[];
  /** Scope keys (issueScopeKey); any of them. */
  scopes?: string[];
  createdBy?: string;
  assignee?: string;
  query?: string;
  /** Scope keys left out (Topics in trash), unless asked for by name in `scopes`. */
  hiddenScopes?: string[];
  limit?: number;
  offset?: number;
};

/** Where an issue was mentioned: a channel message, change request comment, chat message or another issue. */
export type IssueMention = {
  issueNumber: number;
  sourceKind: 'issue' | 'issue-comment' | 'channel' | 'change-request' | 'chat';
  sourceId: string;
  sourceLabel: string;
  /** What opens it: ids the app needs (channel id, request number, drone and chat). */
  source: Record<string, unknown>;
  at: string;
};

type IssueRow = {
  id: string;
  number: number;
  title: string;
  description: string;
  status: IssueStatus;
  scope_json: string;
  created_by_json: string;
  assignee_json: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  deleted_at: string | null;
};

function parseActor(json: string): IssueActor {
  try {
    const raw = JSON.parse(json);
    if (raw?.kind === 'chat' && typeof raw.id === 'string') return { kind: 'chat', id: raw.id, label: String(raw.label ?? '') };
  } catch {
    // The user, when unreadable.
  }
  return { kind: 'user', id: null, label: 'You' };
}

function issueFromRow(row: IssueRow): IssueRecord {
  let scope: IssueScope = { kind: 'profile' };
  try {
    scope = JSON.parse(row.scope_json) as IssueScope;
  } catch {
    // Profile, when unreadable.
  }
  return {
    id: row.id,
    number: row.number,
    title: row.title,
    description: row.description,
    status: row.status,
    scope,
    createdBy: parseActor(row.created_by_json),
    assignee: parseActor(row.assignee_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  };
}

export class IssueRepository {
  constructor(private readonly database: HubDatabase) {
    this.database.read((connection) => applyHubDatabaseMigrations(connection, ISSUE_MIGRATIONS, 'issues'));
  }

  async create(input: { title: string; description: string; scope: IssueScope; createdBy: IssueActor; assignee: IssueActor; at: string }): Promise<IssueRecord> {
    return await this.database.writeTransaction('create issue', (connection) => {
      const next = (connection.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM issues').get() as { next: number }).next;
      const id = `iss_${crypto.randomUUID().replace(/-/g, '')}`;
      connection
        .prepare(
          `INSERT INTO issues (id, number, title, description, status, scope_kind, scope_key, scope_json, created_by_json, created_by_key,
             assignee_json, assignee_key, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id, next, input.title, input.description, input.scope.kind, issueScopeKey(input.scope), JSON.stringify(input.scope),
          JSON.stringify(input.createdBy), actorKey(input.createdBy), JSON.stringify(input.assignee), actorKey(input.assignee),
          input.at, input.at,
        );
      insertEvent(connection, next, 'created', input.createdBy, null, input.title, input.at);
      return issueFromRow(connection.prepare('SELECT * FROM issues WHERE id = ?').get(id) as IssueRow);
    });
  }

  get(number: number, options: { includeDeleted?: boolean } = {}): IssueRecord | null {
    return this.database.read((connection) => {
      const row = connection.prepare('SELECT * FROM issues WHERE number = ?').get(number) as IssueRow | undefined;
      if (!row || (row.deleted_at && !options.includeDeleted)) return null;
      return issueFromRow(row);
    });
  }

  list(filters: IssueListFilters): { issues: IssueRecord[]; total: number } {
    const where: string[] = ['deleted_at IS NULL'];
    const params: unknown[] = [];
    if (filters.statuses?.length) {
      where.push(`status IN (${filters.statuses.map(() => '?').join(', ')})`);
      params.push(...filters.statuses);
    }
    if (filters.scopes?.length) {
      where.push(`scope_key IN (${filters.scopes.map(() => '?').join(', ')})`);
      params.push(...filters.scopes);
    } else if (filters.hiddenScopes?.length) {
      where.push(`scope_key NOT IN (${filters.hiddenScopes.map(() => '?').join(', ')})`);
      params.push(...filters.hiddenScopes);
    }
    if (filters.createdBy) {
      where.push('created_by_key = ?');
      params.push(filters.createdBy);
    }
    if (filters.assignee) {
      where.push('assignee_key = ?');
      params.push(filters.assignee);
    }
    const query = String(filters.query ?? '').trim();
    if (query) {
      const number = /^(?:I-|i-|#)?(\d+)$/.exec(query);
      const like = `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
      where.push(`(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\'${number ? ' OR number = ?' : ''})`);
      params.push(like, like, ...(number ? [Number(number[1])] : []));
    }
    const limit = Math.max(1, Math.min(500, filters.limit ?? 100));
    const offset = Math.max(0, filters.offset ?? 0);
    return this.database.read((connection) => {
      const clause = where.join(' AND ');
      const total = (connection.prepare(`SELECT COUNT(*) AS total FROM issues WHERE ${clause}`).get(...params) as { total: number }).total;
      const rows = connection
        .prepare(`SELECT * FROM issues WHERE ${clause} ORDER BY updated_at DESC, number DESC LIMIT ? OFFSET ?`)
        .all(...params, limit, offset) as IssueRow[];
      return { issues: rows.map(issueFromRow), total };
    });
  }

  /** Applies changes to one issue, recording each in its history; answers the issue after, and what changed. */
  async update(
    number: number,
    patch: { title?: string; description?: string; status?: IssueStatus; scope?: IssueScope; assignee?: IssueActor },
    actor: IssueActor,
    at: string,
    labels: { scope: (scope: IssueScope) => string; actor: (actor: IssueActor) => string },
  ): Promise<{ issue: IssueRecord; changed: IssueEventKind[] }> {
    return await this.database.writeTransaction('update issue', (connection) => {
      const row = connection.prepare('SELECT * FROM issues WHERE number = ? AND deleted_at IS NULL').get(number) as IssueRow | undefined;
      if (!row) throw Object.assign(new Error(`No issue I-${number}.`), { status: 404 });
      const current = issueFromRow(row);
      const changed: IssueEventKind[] = [];
      const sets: string[] = [];
      const params: unknown[] = [];
      if (patch.title !== undefined && patch.title !== current.title) {
        sets.push('title = ?');
        params.push(patch.title);
        insertEvent(connection, number, 'title', actor, current.title, patch.title, at);
        changed.push('title');
      }
      if (patch.description !== undefined && patch.description !== current.description) {
        sets.push('description = ?');
        params.push(patch.description);
        insertEvent(connection, number, 'description', actor, current.description, patch.description, at);
        changed.push('description');
      }
      if (patch.status !== undefined && patch.status !== current.status) {
        sets.push('status = ?', 'closed_at = ?');
        params.push(patch.status, patch.status === 'done' || patch.status === 'dropped' ? at : null);
        insertEvent(connection, number, 'status', actor, current.status, patch.status, at);
        changed.push('status');
      }
      if (patch.scope !== undefined && issueScopeKey(patch.scope) !== issueScopeKey(current.scope)) {
        sets.push('scope_kind = ?', 'scope_key = ?', 'scope_json = ?');
        params.push(patch.scope.kind, issueScopeKey(patch.scope), JSON.stringify(patch.scope));
        insertEvent(connection, number, 'scope', actor, labels.scope(current.scope), labels.scope(patch.scope), at);
        changed.push('scope');
      }
      if (patch.assignee !== undefined && actorKey(patch.assignee) !== actorKey(current.assignee)) {
        sets.push('assignee_json = ?', 'assignee_key = ?');
        params.push(JSON.stringify(patch.assignee), actorKey(patch.assignee));
        insertEvent(connection, number, 'assignee', actor, labels.actor(current.assignee), labels.actor(patch.assignee), at);
        changed.push('assignee');
      }
      if (sets.length) {
        sets.push('updated_at = ?');
        params.push(at);
        connection.prepare(`UPDATE issues SET ${sets.join(', ')} WHERE number = ?`).run(...params, number);
      }
      return { issue: issueFromRow(connection.prepare('SELECT * FROM issues WHERE number = ?').get(number) as IssueRow), changed };
    });
  }

  /** Marks the issue updated (a comment was added), without a history entry. */
  async touch(number: number, at: string): Promise<void> {
    await this.database.writeTransaction('touch issue', (connection) => {
      connection.prepare('UPDATE issues SET updated_at = ? WHERE number = ? AND deleted_at IS NULL').run(at, number);
    });
  }

  async remove(number: number, actor: IssueActor, at: string): Promise<boolean> {
    return await this.database.writeTransaction('delete issue', (connection) => {
      const result = connection.prepare('UPDATE issues SET deleted_at = ?, updated_at = ? WHERE number = ? AND deleted_at IS NULL').run(at, at, number);
      if (result.changes === 0) return false;
      insertEvent(connection, number, 'deleted', actor, null, null, at);
      return true;
    });
  }

  events(number: number): IssueEvent[] {
    return this.database.read((connection) =>
      (connection.prepare('SELECT * FROM issue_events WHERE issue_number = ? ORDER BY at, rowid').all(number) as any[]).map((row) => ({
        id: row.id,
        issueNumber: row.issue_number,
        kind: row.kind,
        actor: parseActor(row.actor_json),
        before: row.before_text,
        after: row.after_text,
        at: row.at,
      })));
  }

  /** The scope keys issues (not deleted) have, of one kind. */
  scopeKeys(kind: IssueScope['kind']): string[] {
    return this.database.read((connection) =>
      (connection
        .prepare('SELECT DISTINCT scope_key FROM issues WHERE deleted_at IS NULL AND scope_kind = ?')
        .all(kind) as Array<{ scope_key: string }>).map((row) => row.scope_key));
  }

  /** Issues that exist (not deleted), of the numbers given. */
  existing(numbers: number[]): Set<number> {
    if (numbers.length === 0) return new Set();
    return this.database.read((connection) => new Set(
      (connection
        .prepare(`SELECT number FROM issues WHERE deleted_at IS NULL AND number IN (${numbers.map(() => '?').join(', ')})`)
        .all(...numbers) as Array<{ number: number }>).map((row) => row.number),
    ));
  }

  async recordMentions(numbers: number[], mention: Omit<IssueMention, 'issueNumber'>): Promise<void> {
    if (numbers.length === 0) return;
    await this.database.writeTransaction('record issue mentions', (connection) => {
      const insert = connection.prepare(
        `INSERT INTO issue_mentions (issue_number, source_kind, source_id, source_label, source_json, at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (issue_number, source_kind, source_id) DO UPDATE SET source_label = excluded.source_label, at = excluded.at`,
      );
      for (const number of numbers) {
        insert.run(number, mention.sourceKind, mention.sourceId, mention.sourceLabel, JSON.stringify(mention.source), mention.at);
      }
    });
  }

  /** Mentions from a source that is gone; answers whether any were. */
  async forgetMentions(sourceKind: string, sourceId: string): Promise<boolean> {
    return await this.database.writeTransaction('forget issue mentions', (connection) =>
      connection.prepare('DELETE FROM issue_mentions WHERE source_kind = ? AND source_id = ?').run(sourceKind, sourceId).changes > 0);
  }

  mentions(number: number): IssueMention[] {
    return this.database.read((connection) =>
      (connection.prepare('SELECT * FROM issue_mentions WHERE issue_number = ? ORDER BY at DESC').all(number) as any[]).map((row) => {
        let source: Record<string, unknown> = {};
        try {
          source = JSON.parse(row.source_json);
        } catch {
          // Nothing to open it with.
        }
        return { issueNumber: row.issue_number, sourceKind: row.source_kind, sourceId: row.source_id, sourceLabel: row.source_label, source, at: row.at };
      }));
  }
}

function insertEvent(connection: any, number: number, kind: IssueEventKind, actor: IssueActor, before: string | null, after: string | null, at: string) {
  connection
    .prepare('INSERT INTO issue_events (id, issue_number, kind, actor_json, before_text, after_text, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(`ise_${crypto.randomUUID().replace(/-/g, '')}`, number, kind, JSON.stringify(actor), before, after, at);
}
