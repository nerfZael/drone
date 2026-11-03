import crypto from 'node:crypto';
import type {
  DiscussionComment,
  DiscussionCommentVersion,
  DiscussionSubject,
  DiscussionThread,
  IssueActor,
} from '@drone/hub-model';
import {
  applyHubDatabaseMigrations,
  type HubDatabase,
  type HubDatabaseMigration,
} from '../../host/hub-database';

/**
 * Comment threads on things that have them, kept by their subject (`issue` and its id for now). The rules are those of
 * change request comments: a thread starts with a comment and holds its replies, any participant resolves or reopens
 * it, only a comment's author edits or deletes it (a deleted comment keeps its place, empty), and every edit keeps the
 * text it replaced. Change requests keep their own threads, which are pinned to revisions and lines.
 */
export const DISCUSSION_MIGRATIONS: readonly HubDatabaseMigration[] = [
  {
    version: 1,
    name: 'discussions',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE discussion_threads (
          id TEXT PRIMARY KEY,
          subject_kind TEXT NOT NULL,
          subject_id TEXT NOT NULL,
          resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
          resolved_by_json TEXT,
          resolved_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX idx_discussion_threads_subject ON discussion_threads (subject_kind, subject_id, created_at);

        CREATE TABLE discussion_comments (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          reply_to TEXT,
          body TEXT NOT NULL,
          author_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          edited_at TEXT,
          deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
          FOREIGN KEY (thread_id) REFERENCES discussion_threads(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_discussion_comments_thread ON discussion_comments (thread_id, created_at);

        CREATE TABLE discussion_comment_edits (
          id TEXT PRIMARY KEY,
          comment_id TEXT NOT NULL,
          body TEXT NOT NULL,
          written_at TEXT NOT NULL,
          replaced_at TEXT NOT NULL,
          FOREIGN KEY (comment_id) REFERENCES discussion_comments(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_discussion_comment_edits_comment ON discussion_comment_edits (comment_id, replaced_at);
      `);
    },
  },
];

export class DiscussionError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

const MAX_BODY_LENGTH = 20_000;

type ThreadRow = {
  id: string;
  subject_kind: string;
  subject_id: string;
  resolved: number;
  resolved_by_json: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
};

type CommentRow = {
  id: string;
  thread_id: string;
  reply_to: string | null;
  body: string;
  author_json: string;
  created_at: string;
  edited_at: string | null;
  deleted: number;
};

function parseActor(json: string | null): IssueActor | null {
  if (!json) return null;
  try {
    const raw = JSON.parse(json);
    if (raw?.kind === 'chat' && typeof raw.id === 'string') return { kind: 'chat', id: raw.id, label: String(raw.label ?? '') };
    if (raw?.kind === 'user') return { kind: 'user', id: null, label: String(raw.label ?? 'You') };
  } catch {
    // Unreadable: no actor.
  }
  return null;
}

function sameActor(a: IssueActor, b: IssueActor): boolean {
  return a.kind === b.kind && (a.kind === 'user' || a.id === b.id);
}

function cleanBody(raw: unknown): string {
  const body = String(raw ?? '').trim();
  if (!body) throw new DiscussionError('Write the comment first.');
  if (body.length > MAX_BODY_LENGTH) throw new DiscussionError('That comment is too long.');
  return body;
}

export class DiscussionStore {
  constructor(private readonly database: HubDatabase, private readonly now: () => string = () => new Date().toISOString()) {
    this.database.read((connection) => applyHubDatabaseMigrations(connection, DISCUSSION_MIGRATIONS, 'discussions'));
  }

  /** The subject's threads, oldest first, each with its comments in order. */
  list(subject: DiscussionSubject): DiscussionThread[] {
    return this.database.read((connection) => {
      const threads = connection
        .prepare('SELECT * FROM discussion_threads WHERE subject_kind = ? AND subject_id = ? ORDER BY created_at, id')
        .all(subject.kind, subject.id) as ThreadRow[];
      if (threads.length === 0) return [];
      const comments = connection
        .prepare(
          `SELECT c.* FROM discussion_comments c JOIN discussion_threads t ON t.id = c.thread_id
           WHERE t.subject_kind = ? AND t.subject_id = ? ORDER BY c.created_at, c.rowid`,
        )
        .all(subject.kind, subject.id) as CommentRow[];
      const editCounts = new Map(
        (connection
          .prepare(
            `SELECT e.comment_id, COUNT(*) AS edits FROM discussion_comment_edits e
             JOIN discussion_comments c ON c.id = e.comment_id JOIN discussion_threads t ON t.id = c.thread_id
             WHERE t.subject_kind = ? AND t.subject_id = ? GROUP BY e.comment_id`,
          )
          .all(subject.kind, subject.id) as Array<{ comment_id: string; edits: number }>).map((row) => [row.comment_id, row.edits]),
      );
      const byThread = new Map<string, DiscussionComment[]>();
      for (const row of comments) {
        const list = byThread.get(row.thread_id) ?? [];
        list.push({ ...commentFromRow(row), editCount: editCounts.get(row.id) ?? 0 });
        byThread.set(row.thread_id, list);
      }
      return threads.map((row) => ({
        threadId: row.id,
        resolved: row.resolved === 1,
        resolvedBy: parseActor(row.resolved_by_json),
        resolvedAt: row.resolved_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        comments: byThread.get(row.id) ?? [],
      }));
    });
  }

  /** How many comments the subject's threads hold, and how many threads are open. */
  counts(subject: DiscussionSubject): { comments: number; openThreads: number } {
    return this.database.read((connection) => {
      const row = connection
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM discussion_comments c JOIN discussion_threads t ON t.id = c.thread_id
              WHERE t.subject_kind = ? AND t.subject_id = ? AND c.deleted = 0) AS comments,
             (SELECT COUNT(*) FROM discussion_threads WHERE subject_kind = ? AND subject_id = ? AND resolved = 0) AS open_threads`,
        )
        .get(subject.kind, subject.id, subject.kind, subject.id) as { comments: number; open_threads: number };
      return { comments: row.comments, openThreads: row.open_threads };
    });
  }

  /** A new thread, or (`replyTo`: a thread or comment id) a reply in one. */
  async add(subject: DiscussionSubject, input: { body: unknown; replyTo?: string | null }, author: IssueActor): Promise<{ threadId: string; commentId: string }> {
    const body = cleanBody(input.body);
    const now = this.now();
    const commentId = `dc_${crypto.randomUUID().replace(/-/g, '')}`;
    return await this.database.writeTransaction('add discussion comment', (connection) => {
      let threadId = commentId;
      let replyTo: string | null = null;
      if (input.replyTo) {
        const target = String(input.replyTo).trim();
        const thread = (connection.prepare('SELECT * FROM discussion_threads WHERE id = ?').get(target) as ThreadRow | undefined)
          ?? (connection
            .prepare('SELECT t.* FROM discussion_threads t JOIN discussion_comments c ON c.thread_id = t.id WHERE c.id = ?')
            .get(target) as ThreadRow | undefined);
        if (!thread || thread.subject_kind !== subject.kind || thread.subject_id !== subject.id) {
          throw new DiscussionError(`No thread or comment “${target}” here.`, 404);
        }
        threadId = thread.id;
        replyTo = target === thread.id ? thread.id : target;
        connection.prepare('UPDATE discussion_threads SET updated_at = ? WHERE id = ?').run(now, threadId);
      } else {
        connection
          .prepare('INSERT INTO discussion_threads (id, subject_kind, subject_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
          .run(threadId, subject.kind, subject.id, now, now);
      }
      connection
        .prepare('INSERT INTO discussion_comments (id, thread_id, reply_to, body, author_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(commentId, threadId, replyTo, body, JSON.stringify(author), now);
      return { threadId, commentId };
    });
  }

  /** The author changes a comment; the text before is kept. */
  async edit(subject: DiscussionSubject, commentId: string, bodyRaw: unknown, actor: IssueActor): Promise<void> {
    const body = cleanBody(bodyRaw);
    const now = this.now();
    await this.database.writeTransaction('edit discussion comment', (connection) => {
      const comment = this.ownComment(connection, subject, commentId, actor);
      if (comment.body === body) return;
      connection
        .prepare('INSERT INTO discussion_comment_edits (id, comment_id, body, written_at, replaced_at) VALUES (?, ?, ?, ?, ?)')
        .run(`dce_${crypto.randomUUID().replace(/-/g, '')}`, comment.id, comment.body, comment.edited_at ?? comment.created_at, now);
      connection.prepare('UPDATE discussion_comments SET body = ?, edited_at = ? WHERE id = ?').run(body, now, comment.id);
    });
  }

  /** The author deletes a comment: it keeps its place in the thread, empty. */
  async remove(subject: DiscussionSubject, commentId: string, actor: IssueActor): Promise<void> {
    const now = this.now();
    await this.database.writeTransaction('delete discussion comment', (connection) => {
      const comment = this.ownComment(connection, subject, commentId, actor);
      connection
        .prepare('INSERT INTO discussion_comment_edits (id, comment_id, body, written_at, replaced_at) VALUES (?, ?, ?, ?, ?)')
        .run(`dce_${crypto.randomUUID().replace(/-/g, '')}`, comment.id, comment.body, comment.edited_at ?? comment.created_at, now);
      connection.prepare("UPDATE discussion_comments SET body = '', deleted = 1, edited_at = ? WHERE id = ?").run(now, comment.id);
    });
  }

  async resolve(subject: DiscussionSubject, threadIdRaw: string, resolved: boolean, actor: IssueActor): Promise<void> {
    const threadId = String(threadIdRaw ?? '').trim();
    const now = this.now();
    await this.database.writeTransaction('resolve discussion thread', (connection) => {
      const thread = connection.prepare('SELECT * FROM discussion_threads WHERE id = ?').get(threadId) as ThreadRow | undefined;
      if (!thread || thread.subject_kind !== subject.kind || thread.subject_id !== subject.id) {
        throw new DiscussionError(`No thread “${threadId}” here.`, 404);
      }
      connection
        .prepare('UPDATE discussion_threads SET resolved = ?, resolved_by_json = ?, resolved_at = ?, updated_at = ? WHERE id = ?')
        .run(resolved ? 1 : 0, resolved ? JSON.stringify(actor) : null, resolved ? now : null, now, threadId);
    });
  }

  /** A comment's earlier texts, oldest first, then the current one. */
  versions(subject: DiscussionSubject, commentIdRaw: string): DiscussionCommentVersion[] {
    const commentId = String(commentIdRaw ?? '').trim();
    return this.database.read((connection) => {
      const comment = this.commentOf(connection, subject, commentId);
      const edits = connection
        .prepare('SELECT body, written_at, replaced_at FROM discussion_comment_edits WHERE comment_id = ? ORDER BY replaced_at')
        .all(comment.id) as Array<{ body: string; written_at: string; replaced_at: string }>;
      return [
        ...edits.map((edit) => ({ body: edit.body, writtenAt: edit.written_at, replacedAt: edit.replaced_at })),
        { body: comment.body, writtenAt: comment.edited_at ?? comment.created_at, replacedAt: null },
      ];
    });
  }

  /** Every thread of a subject goes (its subject is deleted for good). */
  async removeSubject(subject: DiscussionSubject): Promise<void> {
    await this.database.writeTransaction('delete discussion subject', (connection) => {
      connection.prepare('DELETE FROM discussion_threads WHERE subject_kind = ? AND subject_id = ?').run(subject.kind, subject.id);
    });
  }

  private commentOf(connection: any, subject: DiscussionSubject, commentId: string): CommentRow {
    const comment = connection
      .prepare(
        `SELECT c.* FROM discussion_comments c JOIN discussion_threads t ON t.id = c.thread_id
         WHERE c.id = ? AND t.subject_kind = ? AND t.subject_id = ?`,
      )
      .get(commentId, subject.kind, subject.id) as CommentRow | undefined;
    if (!comment) throw new DiscussionError(`No comment “${commentId}” here.`, 404);
    return comment;
  }

  private ownComment(connection: any, subject: DiscussionSubject, commentIdRaw: string, actor: IssueActor): CommentRow {
    const comment = this.commentOf(connection, subject, String(commentIdRaw ?? '').trim());
    if (comment.deleted === 1) throw new DiscussionError('This comment was deleted.', 409);
    const author = parseActor(comment.author_json);
    if (!author || !sameActor(author, actor)) throw new DiscussionError('Only the author can edit or delete a comment.', 403);
    return comment;
  }
}

function commentFromRow(row: CommentRow): DiscussionComment {
  return {
    id: row.id,
    threadId: row.thread_id,
    replyTo: row.reply_to,
    body: row.body,
    author: parseActor(row.author_json) ?? { kind: 'user', id: null, label: 'You' },
    createdAt: row.created_at,
    editedAt: row.edited_at,
    editCount: 0,
    deleted: row.deleted === 1,
  };
}
