import crypto from 'node:crypto';

import { ChangeRequestError } from './change-request-error';
import { normalizeChangeRequestActor } from './change-request-lifecycle';
import type {
  ChangeRequestCommentRecord,
  ChangeRequestRepository,
  ChangeRequestThreadRecord,
} from './change-request-repository';
import { ChangeRequestReviewStore, type ReviewStore } from './change-request-review-store';
import type {
  ChangeRequestActor,
  ChangeRequestCommentAnchor,
  ChangeRequestCommentVersion,
  ChangeRequestCommentInput,
  ChangeRequestRecord,
  ChangeRequestRevisionRecord,
  ChangeRequestThreadView,
} from './change-request-types';

export type ChangeRequestCommentDependencies = {
  repository: ChangeRequestRepository;
  reviewStore: ChangeRequestReviewStore;
  now: () => string;
};

const MAX_BODY_LENGTH = 20_000;
const MAX_EXCERPT_LINES = 50;
const POSITION_CACHE_LIMIT = 5_000;

type Position = ChangeRequestThreadView['position'];
type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number };

/**
 * Comment threads on change requests. A thread is pinned to the revision it
 * was started on; reading it against a later revision moves line threads with
 * unchanged lines and marks the rest outdated. Nothing here notifies chats:
 * comment events reach them only through subscriptions.
 */
export class ChangeRequestComments {
  private readonly positionCache = new Map<string, Position>();

  constructor(private readonly deps: ChangeRequestCommentDependencies) {}

  async list(
    store: ReviewStore,
    record: ChangeRequestRecord,
    viewedRevision: ChangeRequestRevisionRecord,
    options: { includeResolved?: boolean; includeOutdated?: boolean } = {},
  ): Promise<ChangeRequestThreadView[]> {
    const comments = this.deps.repository.listComments(record.id);
    const byThread = new Map<string, ChangeRequestCommentRecord[]>();
    for (const comment of comments) {
      const list = byThread.get(comment.threadId) ?? [];
      list.push(comment);
      byThread.set(comment.threadId, list);
    }
    const views: ChangeRequestThreadView[] = [];
    for (const thread of this.deps.repository.listThreads(record.id)) {
      if (thread.resolved && options.includeResolved === false) continue;
      const position = await this.position(store, record, thread, viewedRevision);
      if (position.status === 'outdated' && options.includeOutdated === false) continue;
      views.push({
        threadId: thread.threadId,
        requestNumber: record.number,
        revision: thread.revision,
        anchor: thread.anchor,
        position,
        resolved: thread.resolved,
        resolvedBy: thread.resolvedBy,
        resolvedAt: thread.resolvedAt,
        comments: (byThread.get(thread.threadId) ?? []).map(({ requestId: _requestId, ...comment }) => comment),
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      });
    }
    return views;
  }

  async add(
    store: ReviewStore,
    record: ChangeRequestRecord,
    revisionFor: (number: number) => ChangeRequestRevisionRecord,
    input: ChangeRequestCommentInput,
    actorRaw: ChangeRequestActor,
  ): Promise<{ threadId: string; commentId: string }> {
    const body = String(input.body ?? '').trim();
    if (!body) throw new ChangeRequestError('comment body is required');
    if (body.length > MAX_BODY_LENGTH) throw new ChangeRequestError('comment is too long');
    const author = normalizeChangeRequestActor(actorRaw);
    const now = this.deps.now();
    const commentId = `crc_${crypto.randomUUID().replace(/-/g, '')}`;
    if (input.replyTo) {
      const target = this.findThread(record, input.replyTo);
      await this.deps.repository.insertComment({
        thread: null,
        comment: {
          id: commentId,
          requestId: record.id,
          threadId: target.thread.threadId,
          replyTo: target.commentId,
          body,
          author,
          createdAt: now,
          editedAt: null,
          deleted: false,
        },
      });
      return { threadId: target.thread.threadId, commentId };
    }
    const revision = revisionFor(input.revision ?? record.revision);
    const anchor = await this.anchor(store, revision, input);
    await this.deps.repository.insertComment({
      thread: {
        threadId: commentId,
        requestId: record.id,
        revision: revision.number,
        anchor,
        createdAt: now,
      },
      comment: {
        id: commentId,
        requestId: record.id,
        threadId: commentId,
        replyTo: null,
        body,
        author,
        createdAt: now,
        editedAt: null,
        deleted: false,
      },
    });
    return { threadId: commentId, commentId };
  }

  async edit(
    record: ChangeRequestRecord,
    commentId: string,
    bodyRaw: string,
    actor: ChangeRequestActor,
    options: { refuseAfterReplies?: boolean } = {},
  ): Promise<void> {
    const comment = this.ownComment(record, commentId, actor);
    const body = String(bodyRaw ?? '').trim();
    if (!body) throw new ChangeRequestError('comment body is required');
    if (body.length > MAX_BODY_LENGTH) throw new ChangeRequestError('comment is too long');
    if (options.refuseAfterReplies) {
      const answered = this.deps.repository
        .listComments(record.id)
        .some(
          (other) =>
            other.threadId === comment.threadId &&
            !other.deleted &&
            other.id !== comment.id &&
            other.createdAt >= comment.createdAt &&
            !sameAuthor(other.author, comment.author),
        );
      if (answered) {
        throw new ChangeRequestError(
          `Someone has replied since this comment was written, so it can't be edited: reply in its thread instead (comment_on_change_request with replyTo "${comment.threadId}").`,
          409,
          'comment_has_replies',
        );
      }
    }
    await this.deps.repository.updateComment(comment.id, { body, at: this.deps.now() });
  }

  versions(record: ChangeRequestRecord, idRaw: string): ChangeRequestCommentVersion[] {
    const comment = this.deps.repository.getComment(String(idRaw ?? '').trim());
    if (!comment || comment.requestId !== record.id) {
      throw new ChangeRequestError(`unknown comment on CR #${record.number}`, 404, 'comment_not_found');
    }
    return this.deps.repository.listCommentVersions(comment.id);
  }

  async remove(record: ChangeRequestRecord, commentId: string, actor: ChangeRequestActor): Promise<void> {
    const comment = this.ownComment(record, commentId, actor);
    await this.deps.repository.updateComment(comment.id, { body: '', at: this.deps.now(), deleted: true });
  }

  async resolve(
    record: ChangeRequestRecord,
    threadIdRaw: string,
    resolved: boolean,
    actor: ChangeRequestActor,
  ): Promise<void> {
    const { thread } = this.findThread(record, threadIdRaw);
    await this.deps.repository.setThreadResolved(thread.threadId, {
      resolved,
      actor: normalizeChangeRequestActor(actor),
      at: this.deps.now(),
    });
  }

  /** Where a thread's anchor is on the viewed revision. */
  private async position(
    store: ReviewStore,
    record: ChangeRequestRecord,
    thread: ChangeRequestThreadRecord,
    viewed: ChangeRequestRevisionRecord,
  ): Promise<Position> {
    const anchor = thread.anchor;
    if (anchor.kind === 'request') return { status: 'current' };
    const key = `${thread.threadId}:${viewed.number}`;
    const cached = this.positionCache.get(key);
    if (cached) return cached;
    const origin = this.deps.repository.getRevision(record.id, thread.revision);
    let position: Position;
    if (!origin) {
      position = { status: 'outdated', reason: 'file_removed' };
    } else if (anchor.kind === 'file') {
      const present =
        (await this.fileExists(store, viewed.snapshotSha, anchor.path)) ||
        (await this.fileExists(store, viewed.baseSha, anchor.path));
      position = present ? { status: 'current' } : { status: 'outdated', reason: 'file_removed' };
    } else {
      const from = anchor.side === 'new' ? origin.snapshotSha : origin.baseSha;
      const to = anchor.side === 'new' ? viewed.snapshotSha : viewed.baseSha;
      position = await this.mapLines(store, from, to, anchor.path, anchor.startLine, anchor.endLine);
    }
    if (this.positionCache.size >= POSITION_CACHE_LIMIT) this.positionCache.clear();
    this.positionCache.set(key, position);
    return position;
  }

  /** Moves a line range from one commit's version of a file to another's, or reports it outdated. */
  private async mapLines(
    store: ReviewStore,
    from: string,
    to: string,
    path: string,
    startLine: number,
    endLine: number,
  ): Promise<Position> {
    if (from === to) return { status: 'current', startLine, endLine };
    if (!(await this.fileExists(store, to, path))) return { status: 'outdated', reason: 'file_removed' };
    const diff = await this.deps.reviewStore.raw(store, [
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-renames',
      '-U0',
      from,
      to,
      '--',
      path,
    ]);
    if (diff.code !== 0) return { status: 'outdated', reason: 'lines_changed' };
    const mapped = mapLineRange(parseHunks(diff.stdout), startLine, endLine);
    return mapped ? { status: 'current', ...mapped } : { status: 'outdated', reason: 'lines_changed' };
  }

  /** Validates where a new thread goes on its revision, and captures the commented lines. */
  private async anchor(
    store: ReviewStore,
    revision: ChangeRequestRevisionRecord,
    input: ChangeRequestCommentInput,
  ): Promise<ChangeRequestCommentAnchor> {
    const path = String(input.path ?? '').trim().replace(/^\/+/, '');
    if (!path) {
      if (input.startLine !== undefined || input.endLine !== undefined) {
        throw new ChangeRequestError('path is required for a line comment');
      }
      return { kind: 'request' };
    }
    if (path.split('/').includes('..')) throw new ChangeRequestError('A valid repository-relative path is required.');
    const changed = await this.deps.reviewStore.raw(store, [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      revision.baseSha,
      revision.snapshotSha,
    ]);
    if (!changed.stdout.split('\0').includes(path)) {
      throw new ChangeRequestError(
        `${path} isn't changed in revision ${revision.number}. Comment on a file from get_change_request_changes.`,
        400,
        'comment_path_unchanged',
      );
    }
    if (input.startLine === undefined && input.endLine === undefined) return { kind: 'file', path };
    const side = input.side === 'old' ? 'old' : 'new';
    const startLine = Number(input.startLine ?? input.endLine);
    const endLine = Number(input.endLine ?? input.startLine);
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) {
      throw new ChangeRequestError('startLine and endLine must be line numbers with startLine <= endLine');
    }
    const commit = side === 'new' ? revision.snapshotSha : revision.baseSha;
    const content = await this.deps.reviewStore.raw(store, ['show', `${commit}:${path}`]);
    if (content.code !== 0) {
      throw new ChangeRequestError(
        side === 'new' ? `${path} doesn't exist after the change; comment on the old side.` : `${path} is new; comment on the new side.`,
        400,
        'comment_side_missing',
      );
    }
    const lines = content.stdout.split('\n');
    if (lines.at(-1) === '') lines.pop();
    if (endLine > lines.length) {
      throw new ChangeRequestError(
        `${path} has ${lines.length} lines on the ${side} side; line ${endLine} doesn't exist.`,
        400,
        'comment_line_out_of_range',
      );
    }
    return {
      kind: 'lines',
      path,
      side,
      startLine,
      endLine,
      excerpt: lines.slice(startLine - 1, Math.min(endLine, startLine - 1 + MAX_EXCERPT_LINES)).join('\n'),
    };
  }

  private findThread(
    record: ChangeRequestRecord,
    idRaw: string,
  ): { thread: ChangeRequestThreadRecord; commentId: string | null } {
    const id = String(idRaw ?? '').trim();
    const thread = this.deps.repository.getThread(id);
    if (thread && thread.requestId === record.id) return { thread, commentId: null };
    const comment = this.deps.repository.getComment(id);
    const owner = comment && comment.requestId === record.id ? this.deps.repository.getThread(comment.threadId) : null;
    if (!comment || !owner) {
      throw new ChangeRequestError(`unknown comment or thread on CR #${record.number}: ${id}`, 404, 'comment_not_found');
    }
    return { thread: owner, commentId: comment.id };
  }

  private ownComment(record: ChangeRequestRecord, idRaw: string, actorRaw: ChangeRequestActor): ChangeRequestCommentRecord {
    const comment = this.deps.repository.getComment(String(idRaw ?? '').trim());
    if (!comment || comment.requestId !== record.id) {
      throw new ChangeRequestError(`unknown comment on CR #${record.number}`, 404, 'comment_not_found');
    }
    if (comment.deleted) throw new ChangeRequestError('This comment was deleted.', 409, 'comment_deleted');
    const actor = normalizeChangeRequestActor(actorRaw);
    if (!sameAuthor(comment.author, actor)) {
      throw new ChangeRequestError('Only the author can edit or delete a comment.', 403, 'comment_not_author');
    }
    return comment;
  }

  private async fileExists(store: ReviewStore, commit: string, path: string): Promise<boolean> {
    return (await this.deps.reviewStore.raw(store, ['cat-file', '-e', `${commit}:${path}`])).code === 0;
  }
}

function sameAuthor(left: ChangeRequestActor, right: ChangeRequestActor): boolean {
  if (left.kind !== right.kind) return false;
  // Users without an id (the Hub UI) are one author; chats are told apart by chat id.
  return left.kind === 'user' ? (left.id ?? null) === (right.id ?? null) : Boolean(left.id) && left.id === right.id;
}

export function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  for (const match of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    hunks.push({
      oldStart: Number(match[1]),
      oldLines: match[2] === undefined ? 1 : Number(match[2]),
      newStart: Number(match[3]),
      newLines: match[4] === undefined ? 1 : Number(match[4]),
    });
  }
  return hunks;
}

/**
 * Maps lines [start, end] of the old file through zero-context hunks. Returns
 * null when a hunk replaces, removes or inserts lines inside the range.
 */
export function mapLineRange(
  hunks: Hunk[],
  start: number,
  end: number,
): { startLine: number; endLine: number } | null {
  let offset = 0;
  for (const hunk of hunks) {
    if (hunk.oldLines === 0) {
      // Pure insertion after old line oldStart.
      if (hunk.oldStart >= start && hunk.oldStart < end) return null;
      if (hunk.oldStart < start) offset += hunk.newLines;
      continue;
    }
    const hunkEnd = hunk.oldStart + hunk.oldLines - 1;
    if (hunkEnd < start) {
      offset += hunk.newLines - hunk.oldLines;
      continue;
    }
    if (hunk.oldStart > end) break;
    return null;
  }
  return { startLine: start + offset, endLine: end + offset };
}
