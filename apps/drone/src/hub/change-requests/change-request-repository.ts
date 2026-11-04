import { chatMentionIds } from '../mentions/chat-mentions';
import crypto from 'node:crypto';

import {
  applyHubDatabaseMigrations,
  getHubDatabase,
  type HubDatabase,
  type HubDatabaseConnection,
  type HubDatabaseMigration,
} from '../../host/hub-database';
import { initializeHubOutbox } from '../../host/hub-outbox';
import {
  changeRequestEventTypeForStatus,
  createChangeRequestDomainEvent,
  type ChangeRequestDomainEventType,
} from './change-request-events';
import { appendChangeRequestOutboxEvent, CHANGE_REQUEST_OUTBOX_TOPIC } from './change-request-outbox';
import type { ChangeRequestCommentEventDetail, ChangeRequestStackEventDetail } from './change-request-events';
import type {
  ChangeRequestActivity,
  ChangeRequestActor,
  ChangeRequestComment,
  ChangeRequestCommentAnchor,
  ChangeRequestCommentVersion,
  ChangeRequestDestination,
  ChangeRequestFollowSource,
  ChangeRequestGithubMirrorRecord,
  ChangeRequestLanding,
  ChangeRequestLocation,
  ChangeRequestRecord,
  ChangeRequestRevisionOrigin,
  ChangeRequestRevisionRecord,
  ChangeRequestSource,
  ChangeRequestStatus,
} from './change-request-types';

type ChangeRequestRow = {
  sequence: number;
  id: string;
  state_version: number;
  status: ChangeRequestStatus;
  repository_id: string;
  repo_root: string;
  drone_id: string | null;
  drone_name: string;
  chat_id: string | null;
  chat_name: string;
  source_json: string | null;
  destination_json: string;
  revision: number;
  title: string;
  description: string;
  created_by_json: string;
  merged_by_json: string | null;
  merge_commit_sha: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  closed_at: string | null;
};

type ChangeRequestRevisionRow = {
  request_id: string;
  revision: number;
  origin_json: string;
  source_head_sha: string;
  destination_branch: string;
  destination_sha: string;
  base_sha: string;
  snapshot_sha: string;
  snapshot_ref: string;
  source_ref: string;
  created_by_json: string;
  created_at: string;
};

type ChangeRequestPublicationRow = {
  request_id: string;
  provider: string;
  external_id: string;
  state: string;
  url: string;
  head_ref: string;
  head_sha: string;
  target_ref: string;
  auto_sync: number;
  branch_owned: number;
  synced_revision: number;
  synced_request_updated_at: string;
  merge_commit_sha: string | null;
  last_error: string | null;
  metadata_json: string;
  created_at: string;
  updated_at: string;
};

type ChangeRequestLandingRow = {
  id: string;
  request_id: string;
  request_number: number;
  revision: number;
  method: ChangeRequestLanding['method'];
  location_json: string;
  branch: string;
  before_sha: string | null;
  after_sha: string | null;
  candidate_tree_sha: string | null;
  status: ChangeRequestLanding['status'];
  completes_request: number;
  actor_json: string;
  message: string | null;
  error: string | null;
  detail_json: string;
  created_at: string;
  updated_at: string;
};

type ChangeRequestPolicyRow = {
  repository_id: string;
  protected_branches_json: string | null;
  accepted_risk_fingerprint: string | null;
  deploy_key_json: string | null;
  updated_at: string;
};

export type ChangeRequestStoredPolicy = {
  /** Null until first read; then defaults to the origin's default branch. */
  protectedOriginBranches: string[] | null;
  acceptedRiskFingerprint: string | null;
  deployKey: { privateKeyPath: string; publicKey: string; createdAt: string } | null;
};

export type ChangeRequestThreadRecord = {
  threadId: string;
  requestId: string;
  revision: number;
  anchor: ChangeRequestCommentAnchor;
  resolved: boolean;
  resolvedBy: ChangeRequestActor | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChangeRequestCommentRecord = ChangeRequestComment & { requestId: string };

export type ChangeRequestInsert = Omit<ChangeRequestRecord, 'number' | 'stateVersion'>;
export type ChangeRequestRevisionInsert = Omit<ChangeRequestRevisionRecord, 'requestId'>;
export type ChangeRequestLandingRecord = ChangeRequestLanding & { requestId: string };

export type ChangeRequestPatch = Partial<
  Pick<
    ChangeRequestRecord,
    | 'status'
    | 'destination'
    | 'revision'
    | 'title'
    | 'description'
    | 'mergedBy'
    | 'mergeCommitSha'
    | 'lastError'
    | 'updatedAt'
    | 'mergedAt'
    | 'closedAt'
    | 'githubMirror'
  >
>;

export type ChangeRequestUpdate =
  | ChangeRequestPatch
  | ((current: ChangeRequestRecord) => ChangeRequestPatch);

export interface ChangeRequestRepository {
  /** The repository's id if it was ever registered; never registers it. */
  knownRepositoryId(repoRoot: string): string | null;
  /** The stable id of a repository, created on first use. */
  repositoryId(repoRoot: string): Promise<string>;
  insert(input: ChangeRequestInsert, revision: ChangeRequestRevisionInsert): Promise<ChangeRequestRecord>;
  get(id: string): ChangeRequestRecord | null;
  getByNumber(number: number): ChangeRequestRecord | null;
  getByNumbers(numbers: number[]): Map<number, ChangeRequestRecord>;
  list(filters?: {
    repositoryId?: string;
    chatName?: string;
    status?: ChangeRequestStatus;
  }): ChangeRequestRecord[];
  /** Atomically reads and updates a change request when given an updater function. */
  update(id: string, update: ChangeRequestUpdate): Promise<ChangeRequestRecord>;
  /** With `stack`, also queues change_request.stack_updated for the new revision. */
  updateWithRevision(
    id: string,
    update: ChangeRequestUpdate,
    revision: ChangeRequestRevisionInsert,
    options?: { stack?: Omit<ChangeRequestStackEventDetail, 'revision'> },
  ): Promise<ChangeRequestRecord>;
  getRevision(id: string, revision: number): ChangeRequestRevisionRecord | null;
  listRevisions(id: string): ChangeRequestRevisionRecord[];
  insertLanding(landing: ChangeRequestLandingRecord): Promise<void>;
  /** Updates a landing, and optionally the request in the same transaction. */
  updateLanding(
    id: string,
    patch: Partial<Pick<ChangeRequestLanding, 'status' | 'afterSha' | 'error' | 'detail' | 'updatedAt'>>,
    requestUpdate?: ChangeRequestUpdate,
  ): Promise<void>;
  getLanding(id: string): ChangeRequestLandingRecord | null;
  listLandings(requestId: string): ChangeRequestLandingRecord[];
  listPreparedLandings(): ChangeRequestLandingRecord[];
  recordTracking(repositoryId: string, locationKey: string, branch: string, sha: string | null, fetchedAt: string): Promise<void>;
  tracking(repositoryId: string, locationKey: string, branch: string): { sha: string | null; fetchedAt: string } | null;
  getPolicy(repositoryId: string): ChangeRequestStoredPolicy;
  updatePolicy(repositoryId: string, patch: Partial<ChangeRequestStoredPolicy>, updatedAt: string): Promise<ChangeRequestStoredPolicy>;
  emitEvent(
    id: string,
    eventType: Exclude<ChangeRequestDomainEventType, 'change_request.created'>,
    occurredAt: string,
  ): Promise<ChangeRequestRecord>;
  /**
   * Adds a comment, and its thread when it starts one, and queues its
   * change_request.comment.created event. Comments don't bump the request's state version.
   */
  insertComment(input: {
    thread: Omit<ChangeRequestThreadRecord, 'resolved' | 'resolvedBy' | 'resolvedAt' | 'updatedAt'> | null;
    comment: ChangeRequestCommentRecord;
  }): Promise<void>;
  listThreads(requestId: string): ChangeRequestThreadRecord[];
  listComments(requestId: string): ChangeRequestCommentRecord[];
  getComment(id: string): ChangeRequestCommentRecord | null;
  getThread(threadId: string): ChangeRequestThreadRecord | null;
  /**
   * Edits or deletes a comment (deleting keeps editedAt) and queues change_request.comments.changed.
   * An edit that changes the text keeps the old text as a version and queues change_request.comment.edited;
   * a delete drops the versions with the text.
   */
  updateComment(id: string, patch: { body: string; at: string; deleted?: boolean }): Promise<void>;
  /** Every version of a comment, oldest first, ending with the current text. */
  listCommentVersions(id: string): ChangeRequestCommentVersion[];
  /** Resolves or reopens a thread and queues change_request.comments.changed. */
  setThreadResolved(
    threadId: string,
    input: { resolved: boolean; actor: ChangeRequestActor; at: string },
  ): Promise<void>;
  /** Open threads, live comments, and when any thread last changed. */
  commentCounts(requestId: string): { openThreads: number; comments: number; updatedAt: string | null };
  followSource(requestId: string): ChangeRequestFollowSource & { pausedAtSha: string | null };
  /** Open requests with Follow branch on. */
  listFollowedRequestIds(): string[];
  setFollowSource(
    requestId: string,
    state: { enabled: boolean; pausedReason: string | null; pausedAtSha: string | null },
    at: string,
  ): Promise<void>;
  /** Records an edit or a close, for the request's timeline. */
  insertActivity(requestId: string, activity: ChangeRequestActivity): Promise<void>;
  listActivity(requestId: string): ChangeRequestActivity[];
}

/**
 * Versions 1–7 built the experimental v1 schema. Version 8 drops it, so the
 * earlier bodies no longer need to do anything; their names stay because the
 * migration history is verified by name.
 */
const RETIRED_V1_MIGRATIONS: readonly HubDatabaseMigration[] = [
  'native change requests',
  'github pull request mirrors',
  'change request state versions and event outbox',
  'move change request events to shared outbox',
  'immutable change request revisions',
  'provider neutral change request publications',
  'recoverable direct merge attempts',
].map((name, index) => ({ version: index + 1, name, migrate() {} }));

const CHANGE_REQUEST_MIGRATIONS: readonly HubDatabaseMigration[] = [
  ...RETIRED_V1_MIGRATIONS,
  {
    version: 8,
    name: 'change requests v3 reset',
    migrate(connection) {
      connection.exec(`
        DROP TABLE IF EXISTS change_request_merge_attempts;
        DROP TABLE IF EXISTS change_request_publications;
        DROP TABLE IF EXISTS change_request_revisions;
        DROP TABLE IF EXISTS change_request_event_outbox;
        DROP TABLE IF EXISTS change_requests;
      `);
      deleteIfTableExists(connection, 'hub_outbox', 'topic = ?', CHANGE_REQUEST_OUTBOX_TOPIC);
      for (const table of ['resource_subscriptions', 'resource_events', 'resource_poll_cursors']) {
        deleteIfTableExists(connection, table, "resource_type = 'change_request'");
      }
      connection.exec(`
        CREATE TABLE change_request_repositories (
          id TEXT PRIMARY KEY,
          path TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL
        );

        CREATE TABLE change_requests (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          state_version INTEGER NOT NULL DEFAULT 1 CHECK (state_version > 0),
          status TEXT NOT NULL CHECK (status IN ('open', 'merged', 'closed')),
          repository_id TEXT NOT NULL,
          repo_root TEXT NOT NULL,
          drone_id TEXT,
          drone_name TEXT NOT NULL,
          chat_id TEXT,
          chat_name TEXT NOT NULL,
          source_json TEXT,
          destination_json TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK (revision > 0),
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          created_by_json TEXT NOT NULL,
          merged_by_json TEXT,
          merge_commit_sha TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          merged_at TEXT,
          closed_at TEXT
        );
        CREATE INDEX idx_change_requests_repository
          ON change_requests (repository_id, status, updated_at DESC);

        CREATE TABLE change_request_revisions (
          request_id TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK (revision > 0),
          origin_json TEXT NOT NULL,
          source_head_sha TEXT NOT NULL,
          destination_branch TEXT NOT NULL,
          destination_sha TEXT NOT NULL,
          base_sha TEXT NOT NULL,
          snapshot_sha TEXT NOT NULL,
          snapshot_ref TEXT NOT NULL,
          source_ref TEXT NOT NULL,
          created_by_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (request_id, revision),
          FOREIGN KEY (request_id) REFERENCES change_requests(id) ON DELETE CASCADE
        );

        CREATE TABLE change_request_publications (
          request_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          external_id TEXT NOT NULL,
          state TEXT NOT NULL,
          url TEXT NOT NULL,
          head_ref TEXT NOT NULL,
          head_sha TEXT NOT NULL,
          target_ref TEXT NOT NULL,
          auto_sync INTEGER NOT NULL CHECK (auto_sync IN (0, 1)),
          branch_owned INTEGER NOT NULL CHECK (branch_owned IN (0, 1)),
          synced_revision INTEGER NOT NULL CHECK (synced_revision >= 0),
          synced_request_updated_at TEXT NOT NULL,
          merge_commit_sha TEXT,
          last_error TEXT,
          metadata_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (request_id, provider),
          UNIQUE (provider, external_id),
          FOREIGN KEY (request_id) REFERENCES change_requests(id) ON DELETE CASCADE
        );

        CREATE TABLE change_request_landings (
          id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL,
          request_number INTEGER NOT NULL,
          revision INTEGER NOT NULL CHECK (revision > 0),
          method TEXT NOT NULL CHECK (method IN ('merge', 'commit', 'stage', 'publish')),
          location_json TEXT NOT NULL,
          branch TEXT NOT NULL,
          before_sha TEXT,
          after_sha TEXT,
          candidate_tree_sha TEXT,
          status TEXT NOT NULL CHECK (status IN ('prepared', 'done', 'failed')),
          completes_request INTEGER NOT NULL CHECK (completes_request IN (0, 1)),
          actor_json TEXT NOT NULL,
          message TEXT,
          error TEXT,
          detail_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (request_id) REFERENCES change_requests(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_change_request_landings_request
          ON change_request_landings (request_id, created_at);
        CREATE INDEX idx_change_request_landings_status
          ON change_request_landings (status, created_at);

        CREATE TABLE change_request_tracking (
          repository_id TEXT NOT NULL,
          location_key TEXT NOT NULL,
          branch TEXT NOT NULL,
          sha TEXT,
          fetched_at TEXT NOT NULL,
          PRIMARY KEY (repository_id, location_key, branch)
        );

        CREATE TABLE change_request_policies (
          repository_id TEXT PRIMARY KEY,
          protected_branches_json TEXT,
          accepted_risk_fingerprint TEXT,
          deploy_key_json TEXT,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 9,
    name: 'change request comments',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE change_request_threads (
          id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK (revision > 0),
          anchor_json TEXT NOT NULL,
          resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
          resolved_by_json TEXT,
          resolved_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (request_id) REFERENCES change_requests(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_change_request_threads_request
          ON change_request_threads (request_id, created_at);

        CREATE TABLE change_request_comments (
          id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          reply_to TEXT,
          body TEXT NOT NULL,
          author_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          edited_at TEXT,
          deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
          FOREIGN KEY (request_id) REFERENCES change_requests(id) ON DELETE CASCADE,
          FOREIGN KEY (thread_id) REFERENCES change_request_threads(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_change_request_comments_thread
          ON change_request_comments (thread_id, created_at);
      `);
    },
  },
  {
    version: 10,
    name: 'change request activity',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE change_request_activity (
          id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL,
          request_number INTEGER NOT NULL,
          kind TEXT NOT NULL,
          actor_json TEXT,
          changes_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (request_id) REFERENCES change_requests(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_change_request_activity_request
          ON change_request_activity (request_id, created_at);
      `);
    },
  },
  {
    version: 11,
    name: 'change request follow source',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE change_request_follow_source (
          request_id TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
          paused_reason TEXT,
          paused_at_sha TEXT,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (request_id) REFERENCES change_requests(id) ON DELETE CASCADE
        );
      `);
    },
  },
  {
    version: 12,
    name: 'change request comment edit history',
    migrate(connection) {
      connection.exec(`
        CREATE TABLE change_request_comment_edits (
          id TEXT PRIMARY KEY,
          comment_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          body TEXT NOT NULL,
          written_at TEXT NOT NULL,
          replaced_at TEXT NOT NULL,
          FOREIGN KEY (comment_id) REFERENCES change_request_comments(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_change_request_comment_edits_comment
          ON change_request_comment_edits (comment_id, replaced_at);
      `);
    },
  },
];

type ChangeRequestThreadRow = {
  id: string;
  request_id: string;
  revision: number;
  anchor_json: string;
  resolved: number;
  resolved_by_json: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
};

type ChangeRequestCommentRow = {
  id: string;
  request_id: string;
  thread_id: string;
  reply_to: string | null;
  body: string;
  author_json: string;
  created_at: string;
  edited_at: string | null;
  deleted: number;
  edit_count?: number;
};

/** Chats with a live comment in the thread. */
function threadChatIds(connection: HubDatabaseConnection, threadId: string): string[] {
  const ids = new Set<string>();
  const rows = connection
    .prepare('SELECT author_json FROM change_request_comments WHERE thread_id = ? AND deleted = 0')
    .all(threadId) as Array<{ author_json: string }>;
  for (const row of rows) {
    const author = parseActor(row.author_json);
    if (author?.kind === 'chat' && author.id) ids.add(author.id);
  }
  return [...ids];
}

function threadRecord(row: ChangeRequestThreadRow): ChangeRequestThreadRecord {
  return {
    threadId: row.id,
    requestId: row.request_id,
    revision: row.revision,
    anchor: parseJson<ChangeRequestCommentAnchor>(row.anchor_json, { kind: 'request' }),
    resolved: row.resolved === 1,
    resolvedBy: parseActor(row.resolved_by_json),
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function commentRecord(row: ChangeRequestCommentRow): ChangeRequestCommentRecord {
  return {
    id: row.id,
    requestId: row.request_id,
    threadId: row.thread_id,
    replyTo: row.reply_to,
    body: row.deleted === 1 ? '' : row.body,
    author: parseActor(row.author_json) ?? UNKNOWN_ACTOR,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    deleted: row.deleted === 1,
    ...(row.edit_count ? { editCount: row.edit_count } : {}),
  };
}

function deleteIfTableExists(
  connection: HubDatabaseConnection,
  table: string,
  where: string,
  ...values: string[]
): void {
  const exists = connection
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  if (exists) connection.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...values);
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseActor(raw: string | null): ChangeRequestActor | null {
  if (!raw) return null;
  const parsed = parseJson<Partial<ChangeRequestActor>>(raw, {});
  return {
    kind: parsed.kind === 'chat' || parsed.kind === 'system' ? parsed.kind : 'user',
    id: typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : null,
    label: String(parsed.label ?? '').trim() || 'Unknown actor',
  };
}

const UNKNOWN_ACTOR: ChangeRequestActor = { kind: 'system', id: null, label: 'Unknown actor' };

function githubPublication(
  connection: HubDatabaseConnection,
  requestId: string,
): ChangeRequestGithubMirrorRecord | null {
  const row = connection
    .prepare(
      `SELECT * FROM change_request_publications
       WHERE request_id = ? AND provider = 'github'`,
    )
    .get(requestId) as ChangeRequestPublicationRow | undefined;
  if (!row) return null;
  const metadata = parseJson<{ owner?: unknown; repo?: unknown; pullNumber?: unknown }>(
    row.metadata_json,
    {},
  );
  const pullNumber = Number(metadata.pullNumber ?? row.external_id);
  if (!metadata.owner || !metadata.repo || !Number.isSafeInteger(pullNumber) || pullNumber <= 0) {
    return null;
  }
  return {
    owner: String(metadata.owner),
    repo: String(metadata.repo),
    pullNumber,
    htmlUrl: row.url,
    headBranch: row.head_ref,
    headSha: row.head_sha,
    baseBranch: row.target_ref,
    state: row.state === 'merged' ? 'merged' : row.state === 'closed' ? 'closed' : 'open',
    autoUpdate: row.auto_sync === 1,
    branchOwnedByDroneHub: row.branch_owned === 1,
    syncedRevision: row.synced_revision,
    syncedNativeUpdatedAt: row.synced_request_updated_at,
    mergeCommitSha: row.merge_commit_sha,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function upsertGithubPublication(
  connection: HubDatabaseConnection,
  requestId: string,
  mirror: ChangeRequestGithubMirrorRecord,
): void {
  connection
    .prepare(
      `INSERT INTO change_request_publications (
        request_id, provider, external_id, state, url, head_ref, head_sha, target_ref,
        auto_sync, branch_owned, synced_revision, synced_request_updated_at,
        merge_commit_sha, last_error, metadata_json, created_at, updated_at
      ) VALUES (?, 'github', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (request_id, provider) DO UPDATE SET
        external_id = excluded.external_id,
        state = excluded.state,
        url = excluded.url,
        head_ref = excluded.head_ref,
        head_sha = excluded.head_sha,
        target_ref = excluded.target_ref,
        auto_sync = excluded.auto_sync,
        branch_owned = excluded.branch_owned,
        synced_revision = excluded.synced_revision,
        synced_request_updated_at = excluded.synced_request_updated_at,
        merge_commit_sha = excluded.merge_commit_sha,
        last_error = excluded.last_error,
        metadata_json = excluded.metadata_json,
        updated_at = excluded.updated_at`,
    )
    .run(
      requestId,
      `${mirror.owner}/${mirror.repo}#${mirror.pullNumber}`,
      mirror.state,
      mirror.htmlUrl,
      mirror.headBranch,
      mirror.headSha,
      mirror.baseBranch,
      mirror.autoUpdate ? 1 : 0,
      mirror.branchOwnedByDroneHub ? 1 : 0,
      mirror.syncedRevision,
      mirror.syncedNativeUpdatedAt,
      mirror.mergeCommitSha,
      mirror.lastError,
      JSON.stringify({ owner: mirror.owner, repo: mirror.repo, pullNumber: mirror.pullNumber }),
      mirror.createdAt,
      mirror.updatedAt,
    );
}

function record(connection: HubDatabaseConnection, row: ChangeRequestRow): ChangeRequestRecord {
  const destination = parseJson<ChangeRequestDestination>(row.destination_json, {
    location: { kind: 'origin' },
    branch: '',
    createFrom: null,
  });
  return {
    id: row.id,
    number: row.sequence,
    stateVersion: row.state_version,
    status: row.status,
    repositoryId: row.repository_id,
    repoRoot: row.repo_root,
    droneId: row.drone_id,
    droneName: row.drone_name,
    chatId: row.chat_id,
    chatName: row.chat_name,
    source: parseJson<ChangeRequestSource | null>(row.source_json, null),
    destination,
    destinationBranch: destination.branch,
    revision: row.revision,
    title: row.title,
    description: row.description,
    createdBy: parseActor(row.created_by_json) ?? UNKNOWN_ACTOR,
    mergedBy: parseActor(row.merged_by_json),
    mergeCommitSha: row.merge_commit_sha,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    mergedAt: row.merged_at,
    closedAt: row.closed_at,
    githubMirror: githubPublication(connection, row.id),
  };
}

function revisionRecord(row: ChangeRequestRevisionRow): ChangeRequestRevisionRecord {
  return {
    requestId: row.request_id,
    number: row.revision,
    origin: parseJson<ChangeRequestRevisionOrigin>(row.origin_json, {
      kind: 'retarget',
      fromRevision: row.revision,
    }),
    sourceHeadSha: row.source_head_sha,
    destinationBranch: row.destination_branch,
    destinationSha: row.destination_sha,
    baseSha: row.base_sha,
    snapshotSha: row.snapshot_sha,
    snapshotRef: row.snapshot_ref,
    sourceRef: row.source_ref,
    createdBy: parseActor(row.created_by_json) ?? UNKNOWN_ACTOR,
    createdAt: row.created_at,
  };
}

function landingRecord(row: ChangeRequestLandingRow): ChangeRequestLandingRecord {
  return {
    id: row.id,
    requestId: row.request_id,
    requestNumber: row.request_number,
    revision: row.revision,
    method: row.method,
    location: parseJson<ChangeRequestLocation>(row.location_json, { kind: 'origin' }),
    branch: row.branch,
    beforeSha: row.before_sha,
    afterSha: row.after_sha,
    candidateTreeSha: row.candidate_tree_sha,
    status: row.status,
    completesRequest: row.completes_request === 1,
    actor: parseActor(row.actor_json) ?? UNKNOWN_ACTOR,
    message: row.message,
    error: row.error,
    detail: parseJson<ChangeRequestLanding['detail']>(row.detail_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function insertRevision(
  connection: HubDatabaseConnection,
  requestId: string,
  revision: ChangeRequestRevisionInsert,
): void {
  connection
    .prepare(
      `INSERT INTO change_request_revisions (
        request_id, revision, origin_json, source_head_sha, destination_branch, destination_sha,
        base_sha, snapshot_sha, snapshot_ref, source_ref, created_by_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      requestId,
      revision.number,
      JSON.stringify(revision.origin),
      revision.sourceHeadSha,
      revision.destinationBranch,
      revision.destinationSha,
      revision.baseSha,
      revision.snapshotSha,
      revision.snapshotRef,
      revision.sourceRef,
      JSON.stringify(revision.createdBy),
      revision.createdAt,
    );
}

export class SqliteChangeRequestRepository implements ChangeRequestRepository {
  constructor(private readonly database: HubDatabase) {
    initializeHubOutbox(database);
    database.read((connection) =>
      applyHubDatabaseMigrations(connection, CHANGE_REQUEST_MIGRATIONS, 'change-requests'),
    );
  }

  /** The repository's id if it was ever registered; never registers it. */
  knownRepositoryId(repoRoot: string): string | null {
    const row = this.database.read(
      (connection) =>
        connection.prepare('SELECT id FROM change_request_repositories WHERE path = ?').get(repoRoot) as
          | { id: string }
          | undefined,
    );
    return row?.id ?? null;
  }

  async repositoryId(repoRoot: string): Promise<string> {
    const existing = this.database.read(
      (connection) =>
        connection.prepare('SELECT id FROM change_request_repositories WHERE path = ?').get(repoRoot) as
          | { id: string }
          | undefined,
    );
    if (existing) return existing.id;
    return await this.database.writeTransaction('register change request repository', (connection) => {
      connection
        .prepare('INSERT OR IGNORE INTO change_request_repositories (id, path, created_at) VALUES (?, ?, ?)')
        .run(`repo_${crypto.randomUUID().replace(/-/g, '')}`, repoRoot, new Date().toISOString());
      return (
        connection.prepare('SELECT id FROM change_request_repositories WHERE path = ?').get(repoRoot) as {
          id: string;
        }
      ).id;
    });
  }

  async insert(
    input: ChangeRequestInsert,
    revision: ChangeRequestRevisionInsert,
  ): Promise<ChangeRequestRecord> {
    return await this.database.writeTransaction('insert change request', (connection) => {
      connection
        .prepare(
          `INSERT INTO change_requests (
            id, status, repository_id, repo_root, drone_id, drone_name, chat_id, chat_name,
            source_json, destination_json, revision, title, description, created_by_json,
            merged_by_json, merge_commit_sha, last_error, created_at, updated_at, merged_at, closed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.status,
          input.repositoryId,
          input.repoRoot,
          input.droneId,
          input.droneName,
          input.chatId,
          input.chatName,
          input.source ? JSON.stringify(input.source) : null,
          JSON.stringify(input.destination),
          input.revision,
          input.title,
          input.description,
          JSON.stringify(input.createdBy),
          input.mergedBy ? JSON.stringify(input.mergedBy) : null,
          input.mergeCommitSha,
          input.lastError,
          input.createdAt,
          input.updatedAt,
          input.mergedAt,
          input.closedAt,
        );
      if (input.githubMirror) upsertGithubPublication(connection, input.id, input.githubMirror);
      insertRevision(connection, input.id, revision);
      const created = this.readRow(connection, input.id)!;
      appendChangeRequestOutboxEvent(
        connection,
        createChangeRequestDomainEvent(created, 'change_request.created', input.createdAt),
      );
      return created;
    });
  }

  get(id: string): ChangeRequestRecord | null {
    return this.database.read((connection) => this.readRow(connection, id));
  }

  getByNumber(number: number): ChangeRequestRecord | null {
    return this.database.read((connection) => {
      const row = connection
        .prepare('SELECT * FROM change_requests WHERE sequence = ?')
        .get(number) as ChangeRequestRow | undefined;
      return row ? record(connection, row) : null;
    });
  }

  getByNumbers(numbersRaw: number[]): Map<number, ChangeRequestRecord> {
    const numbers = [
      ...new Set(numbersRaw.filter((number) => Number.isSafeInteger(number) && number > 0)),
    ];
    if (numbers.length === 0) return new Map();
    return this.database.read((connection) => {
      const rows = connection
        .prepare(
          `SELECT * FROM change_requests
           WHERE sequence IN (${numbers.map(() => '?').join(', ')})`,
        )
        .all(...numbers) as ChangeRequestRow[];
      return new Map(rows.map((row) => [row.sequence, record(connection, row)]));
    });
  }

  list(
    filters: { repositoryId?: string; chatName?: string; status?: ChangeRequestStatus } = {},
  ): ChangeRequestRecord[] {
    return this.database.read((connection) => {
      const clauses: string[] = [];
      const values: string[] = [];
      if (filters.repositoryId) {
        clauses.push('repository_id = ?');
        values.push(filters.repositoryId);
      }
      if (filters.chatName) {
        clauses.push('chat_name = ?');
        values.push(filters.chatName);
      }
      if (filters.status) {
        clauses.push('status = ?');
        values.push(filters.status);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      return (
        connection
          .prepare(`SELECT * FROM change_requests ${where} ORDER BY updated_at DESC, sequence DESC`)
          .all(...values) as ChangeRequestRow[]
      ).map((row) => record(connection, row));
    });
  }

  getRevision(id: string, revision: number): ChangeRequestRevisionRecord | null {
    return this.database.read((connection) => {
      const row = connection
        .prepare('SELECT * FROM change_request_revisions WHERE request_id = ? AND revision = ?')
        .get(id, revision) as ChangeRequestRevisionRow | undefined;
      return row ? revisionRecord(row) : null;
    });
  }

  listRevisions(id: string): ChangeRequestRevisionRecord[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare(
            'SELECT * FROM change_request_revisions WHERE request_id = ? ORDER BY revision DESC',
          )
          .all(id) as ChangeRequestRevisionRow[]
      ).map(revisionRecord),
    );
  }

  followSource(requestId: string): ChangeRequestFollowSource & { pausedAtSha: string | null } {
    const row = this.database.read(
      (connection) =>
        connection
          .prepare('SELECT enabled, paused_reason, paused_at_sha FROM change_request_follow_source WHERE request_id = ?')
          .get(requestId) as { enabled: number; paused_reason: string | null; paused_at_sha: string | null } | undefined,
    );
    return { enabled: row?.enabled === 1, pausedReason: row?.paused_reason ?? null, pausedAtSha: row?.paused_at_sha ?? null };
  }

  listFollowedRequestIds(): string[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare(
            `SELECT f.request_id FROM change_request_follow_source f
             JOIN change_requests r ON r.id = f.request_id
             WHERE f.enabled = 1 AND r.status = 'open'`,
          )
          .all() as Array<{ request_id: string }>
      ).map((row) => row.request_id),
    );
  }

  async setFollowSource(
    requestId: string,
    state: { enabled: boolean; pausedReason: string | null; pausedAtSha: string | null },
    at: string,
  ): Promise<void> {
    await this.database.writeTransaction('set change request follow source', (connection) => {
      connection
        .prepare(
          `INSERT INTO change_request_follow_source (request_id, enabled, paused_reason, paused_at_sha, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(request_id) DO UPDATE SET
             enabled = excluded.enabled, paused_reason = excluded.paused_reason,
             paused_at_sha = excluded.paused_at_sha, updated_at = excluded.updated_at`,
        )
        .run(requestId, state.enabled ? 1 : 0, state.pausedReason, state.pausedAtSha, at);
    });
  }

  async insertActivity(requestId: string, activity: ChangeRequestActivity): Promise<void> {
    await this.database.writeTransaction('insert change request activity', (connection) => {
      connection
        .prepare(
          `INSERT INTO change_request_activity (id, request_id, request_number, kind, actor_json, changes_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          activity.id,
          requestId,
          activity.requestNumber,
          activity.kind,
          activity.actor ? JSON.stringify(activity.actor) : null,
          JSON.stringify(activity.changes),
          activity.createdAt,
        );
    });
  }

  listActivity(requestId: string): ChangeRequestActivity[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare('SELECT * FROM change_request_activity WHERE request_id = ? ORDER BY created_at, id')
          .all(requestId) as Array<{
          id: string;
          request_number: number;
          kind: ChangeRequestActivity['kind'];
          actor_json: string | null;
          changes_json: string;
          created_at: string;
        }>
      ).map((row) => ({
        id: row.id,
        requestNumber: Number(row.request_number),
        kind: row.kind,
        actor: row.actor_json ? (JSON.parse(row.actor_json) as ChangeRequestActor) : null,
        changes: JSON.parse(row.changes_json) as ChangeRequestActivity['changes'],
        createdAt: row.created_at,
      })),
    );
  }

  async insertLanding(landing: ChangeRequestLandingRecord): Promise<void> {
    await this.database.writeTransaction('insert change request landing', (connection) => {
      connection
        .prepare(
          `INSERT INTO change_request_landings (
            id, request_id, request_number, revision, method, location_json, branch, before_sha,
            after_sha, candidate_tree_sha, status, completes_request, actor_json, message, error,
            detail_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          landing.id,
          landing.requestId,
          landing.requestNumber,
          landing.revision,
          landing.method,
          JSON.stringify(landing.location),
          landing.branch,
          landing.beforeSha,
          landing.afterSha,
          landing.candidateTreeSha,
          landing.status,
          landing.completesRequest ? 1 : 0,
          JSON.stringify(landing.actor),
          landing.message,
          landing.error,
          JSON.stringify(landing.detail),
          landing.createdAt,
          landing.updatedAt,
        );
    });
  }

  async updateLanding(
    id: string,
    patch: Partial<Pick<ChangeRequestLanding, 'status' | 'afterSha' | 'error' | 'detail' | 'updatedAt'>>,
    requestUpdate?: ChangeRequestUpdate,
  ): Promise<void> {
    await this.database.writeTransaction('update change request landing', (connection) => {
      const row = connection
        .prepare('SELECT * FROM change_request_landings WHERE id = ?')
        .get(id) as ChangeRequestLandingRow | undefined;
      if (!row) throw new Error(`unknown change request landing: ${id}`);
      const current = landingRecord(row);
      const next = { ...current, ...patch };
      connection
        .prepare(
          `UPDATE change_request_landings
           SET status = ?, after_sha = ?, error = ?, detail_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(next.status, next.afterSha, next.error, JSON.stringify(next.detail), next.updatedAt, id);
      if (requestUpdate) this.applyUpdate(connection, current.requestId, requestUpdate);
    });
  }

  getLanding(id: string): ChangeRequestLandingRecord | null {
    return this.database.read((connection) => {
      const row = connection
        .prepare('SELECT * FROM change_request_landings WHERE id = ?')
        .get(id) as ChangeRequestLandingRow | undefined;
      return row ? landingRecord(row) : null;
    });
  }

  listLandings(requestId: string): ChangeRequestLandingRecord[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare('SELECT * FROM change_request_landings WHERE request_id = ? ORDER BY created_at, id')
          .all(requestId) as ChangeRequestLandingRow[]
      ).map(landingRecord),
    );
  }

  listPreparedLandings(): ChangeRequestLandingRecord[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare("SELECT * FROM change_request_landings WHERE status = 'prepared' ORDER BY created_at")
          .all() as ChangeRequestLandingRow[]
      ).map(landingRecord),
    );
  }

  async recordTracking(
    repositoryId: string,
    locationKey: string,
    branch: string,
    sha: string | null,
    fetchedAt: string,
  ): Promise<void> {
    await this.database.writeTransaction('record change request tracking', (connection) => {
      connection
        .prepare(
          `INSERT INTO change_request_tracking (repository_id, location_key, branch, sha, fetched_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (repository_id, location_key, branch)
           DO UPDATE SET sha = excluded.sha, fetched_at = excluded.fetched_at`,
        )
        .run(repositoryId, locationKey, branch, sha, fetchedAt);
    });
  }

  tracking(
    repositoryId: string,
    locationKey: string,
    branch: string,
  ): { sha: string | null; fetchedAt: string } | null {
    return this.database.read((connection) => {
      const row = connection
        .prepare(
          `SELECT sha, fetched_at FROM change_request_tracking
           WHERE repository_id = ? AND location_key = ? AND branch = ?`,
        )
        .get(repositoryId, locationKey, branch) as { sha: string | null; fetched_at: string } | undefined;
      return row ? { sha: row.sha, fetchedAt: row.fetched_at } : null;
    });
  }

  getPolicy(repositoryId: string): ChangeRequestStoredPolicy {
    return this.database.read((connection) => {
      const row = connection
        .prepare('SELECT * FROM change_request_policies WHERE repository_id = ?')
        .get(repositoryId) as ChangeRequestPolicyRow | undefined;
      return {
        protectedOriginBranches: row
          ? parseJson<string[] | null>(row.protected_branches_json, null)
          : null,
        acceptedRiskFingerprint: row?.accepted_risk_fingerprint ?? null,
        deployKey: row ? parseJson<ChangeRequestStoredPolicy['deployKey']>(row.deploy_key_json, null) : null,
      };
    });
  }

  async updatePolicy(
    repositoryId: string,
    patch: Partial<ChangeRequestStoredPolicy>,
    updatedAt: string,
  ): Promise<ChangeRequestStoredPolicy> {
    return await this.database.writeTransaction('update change request policy', (connection) => {
      const row = connection
        .prepare('SELECT * FROM change_request_policies WHERE repository_id = ?')
        .get(repositoryId) as ChangeRequestPolicyRow | undefined;
      const current: ChangeRequestStoredPolicy = {
        protectedOriginBranches: row ? parseJson<string[] | null>(row.protected_branches_json, null) : null,
        acceptedRiskFingerprint: row?.accepted_risk_fingerprint ?? null,
        deployKey: row ? parseJson<ChangeRequestStoredPolicy['deployKey']>(row.deploy_key_json, null) : null,
      };
      const next = { ...current, ...patch };
      connection
        .prepare(
          `INSERT INTO change_request_policies (
             repository_id, protected_branches_json, accepted_risk_fingerprint, deploy_key_json, updated_at
           ) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (repository_id) DO UPDATE SET
             protected_branches_json = excluded.protected_branches_json,
             accepted_risk_fingerprint = excluded.accepted_risk_fingerprint,
             deploy_key_json = excluded.deploy_key_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          repositoryId,
          next.protectedOriginBranches ? JSON.stringify(next.protectedOriginBranches) : null,
          next.acceptedRiskFingerprint,
          next.deployKey ? JSON.stringify(next.deployKey) : null,
          updatedAt,
        );
      return next;
    });
  }

  async update(id: string, update: ChangeRequestUpdate): Promise<ChangeRequestRecord> {
    return await this.database.writeTransaction('update change request', (connection) =>
      this.applyUpdate(connection, id, update),
    );
  }

  async updateWithRevision(
    id: string,
    update: ChangeRequestUpdate,
    revision: ChangeRequestRevisionInsert,
    options: { stack?: Omit<ChangeRequestStackEventDetail, 'revision'> } = {},
  ): Promise<ChangeRequestRecord> {
    return await this.database.writeTransaction('update change request', (connection) => {
      const changed = this.applyUpdate(connection, id, update, revision);
      if (options.stack) {
        appendChangeRequestOutboxEvent(connection, {
          ...createChangeRequestDomainEvent(changed, 'change_request.stack_updated', changed.updatedAt),
          stack: { ...options.stack, revision: revision.number },
        });
      }
      return changed;
    });
  }

  async emitEvent(
    id: string,
    eventType: Exclude<ChangeRequestDomainEventType, 'change_request.created'>,
    occurredAt: string,
  ): Promise<ChangeRequestRecord> {
    return await this.database.writeTransaction('emit change request event', (connection) => {
      if (!this.readRow(connection, id)) throw new Error(`unknown change request: ${id}`);
      connection
        .prepare('UPDATE change_requests SET state_version = state_version + 1 WHERE id = ?')
        .run(id);
      const next = this.readRow(connection, id)!;
      appendChangeRequestOutboxEvent(connection, createChangeRequestDomainEvent(next, eventType, occurredAt));
      return next;
    });
  }

  async insertComment(input: {
    thread: Omit<ChangeRequestThreadRecord, 'resolved' | 'resolvedBy' | 'resolvedAt' | 'updatedAt'> | null;
    comment: ChangeRequestCommentRecord;
  }): Promise<void> {
    await this.database.writeTransaction('insert change request comment', (connection) => {
      const { comment } = input;
      if (input.thread) {
        connection
          .prepare(
            `INSERT INTO change_request_threads (id, request_id, revision, anchor_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.thread.threadId,
            input.thread.requestId,
            input.thread.revision,
            JSON.stringify(input.thread.anchor),
            input.thread.createdAt,
            input.thread.createdAt,
          );
      } else {
        connection
          .prepare('UPDATE change_request_threads SET updated_at = ? WHERE id = ?')
          .run(comment.createdAt, comment.threadId);
      }
      connection
        .prepare(
          `INSERT INTO change_request_comments (
             id, request_id, thread_id, reply_to, body, author_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          comment.id,
          comment.requestId,
          comment.threadId,
          comment.replyTo,
          comment.body,
          JSON.stringify(comment.author),
          comment.createdAt,
        );
      const request = this.readRow(connection, comment.requestId);
      const thread = connection
        .prepare('SELECT * FROM change_request_threads WHERE id = ?')
        .get(comment.threadId) as ChangeRequestThreadRow | undefined;
      if (!request || !thread) throw new Error('unknown change request comment thread');
      const detail: ChangeRequestCommentEventDetail = {
        commentId: comment.id,
        threadId: comment.threadId,
        replyTo: comment.replyTo,
        revision: thread.revision,
        anchor: threadRecord(thread).anchor,
        body: comment.body,
        author: comment.author,
        threadChatIds: threadChatIds(connection, comment.threadId),
        mentionedChatIds: chatMentionIds(comment.body),
      };
      appendChangeRequestOutboxEvent(connection, {
        ...createChangeRequestDomainEvent(request, 'change_request.comment.created', comment.createdAt),
        comment: detail,
      });
    });
  }

  listThreads(requestId: string): ChangeRequestThreadRecord[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare('SELECT * FROM change_request_threads WHERE request_id = ? ORDER BY created_at, id')
          .all(requestId) as ChangeRequestThreadRow[]
      ).map(threadRecord),
    );
  }

  listComments(requestId: string): ChangeRequestCommentRecord[] {
    return this.database.read((connection) =>
      (
        connection
          .prepare(
            `SELECT c.*, (SELECT COUNT(*) FROM change_request_comment_edits e WHERE e.comment_id = c.id) AS edit_count
             FROM change_request_comments c WHERE c.request_id = ? ORDER BY c.created_at, c.id`,
          )
          .all(requestId) as ChangeRequestCommentRow[]
      ).map(commentRecord),
    );
  }

  getComment(id: string): ChangeRequestCommentRecord | null {
    return this.database.read((connection) => {
      const row = connection.prepare('SELECT * FROM change_request_comments WHERE id = ?').get(id) as
        | ChangeRequestCommentRow
        | undefined;
      return row ? commentRecord(row) : null;
    });
  }

  getThread(threadId: string): ChangeRequestThreadRecord | null {
    return this.database.read((connection) => {
      const row = connection.prepare('SELECT * FROM change_request_threads WHERE id = ?').get(threadId) as
        | ChangeRequestThreadRow
        | undefined;
      return row ? threadRecord(row) : null;
    });
  }

  async updateComment(id: string, patch: { body: string; at: string; deleted?: boolean }): Promise<void> {
    await this.database.writeTransaction('update change request comment', (connection) => {
      const before = connection.prepare('SELECT * FROM change_request_comments WHERE id = ?').get(id) as
        | ChangeRequestCommentRow
        | undefined;
      if (!before) return;
      const edited = !patch.deleted && before.deleted !== 1 && before.body !== patch.body;
      if (!patch.deleted && !edited) return;
      if (patch.deleted) {
        connection.prepare('DELETE FROM change_request_comment_edits WHERE comment_id = ?').run(id);
      } else {
        connection
          .prepare(
            `INSERT INTO change_request_comment_edits (id, comment_id, request_id, body, written_at, replaced_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(crypto.randomUUID(), id, before.request_id, before.body, before.edited_at ?? before.created_at, patch.at);
      }
      connection
        .prepare(
          `UPDATE change_request_comments
           SET body = ?, edited_at = CASE WHEN ? THEN edited_at ELSE ? END, deleted = CASE WHEN ? THEN 1 ELSE deleted END
           WHERE id = ?`,
        )
        .run(patch.body, patch.deleted ? 1 : 0, patch.at, patch.deleted ? 1 : 0, id);
      this.touchThread(connection, before.request_id, before.thread_id, patch.at);
      if (!edited) return;
      const request = this.readRow(connection, before.request_id);
      const thread = connection
        .prepare('SELECT * FROM change_request_threads WHERE id = ?')
        .get(before.thread_id) as ChangeRequestThreadRow | undefined;
      if (!request || !thread) return;
      const comment = commentRecord(before);
      appendChangeRequestOutboxEvent(connection, {
        ...createChangeRequestDomainEvent(request, 'change_request.comment.edited', patch.at),
        comment: {
          commentId: comment.id,
          threadId: comment.threadId,
          replyTo: comment.replyTo,
          revision: thread.revision,
          anchor: threadRecord(thread).anchor,
          body: patch.body,
          previousBody: before.body,
          author: comment.author,
          threadChatIds: threadChatIds(connection, before.thread_id),
          // Only chats the edit newly mentions: one mentioned before heard about it then.
          mentionedChatIds: chatMentionIds(patch.body).filter((id) => !chatMentionIds(before.body).includes(id)),
        },
      });
    });
  }

  listCommentVersions(id: string): ChangeRequestCommentVersion[] {
    return this.database.read((connection) => {
      const current = connection.prepare('SELECT * FROM change_request_comments WHERE id = ?').get(id) as
        | ChangeRequestCommentRow
        | undefined;
      if (!current || current.deleted === 1) return [];
      const earlier = connection
        .prepare('SELECT body, written_at, replaced_at FROM change_request_comment_edits WHERE comment_id = ? ORDER BY replaced_at, rowid')
        .all(id) as Array<{ body: string; written_at: string; replaced_at: string }>;
      return [
        ...earlier.map((row) => ({ body: row.body, writtenAt: row.written_at, replacedAt: row.replaced_at })),
        { body: current.body, writtenAt: current.edited_at ?? current.created_at, replacedAt: null },
      ];
    });
  }

  async setThreadResolved(
    threadId: string,
    input: { resolved: boolean; actor: ChangeRequestActor; at: string },
  ): Promise<void> {
    await this.database.writeTransaction('resolve change request thread', (connection) => {
      connection
        .prepare(
          `UPDATE change_request_threads
           SET resolved = ?, resolved_by_json = ?, resolved_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.resolved ? 1 : 0,
          input.resolved ? JSON.stringify(input.actor) : null,
          input.resolved ? input.at : null,
          input.at,
          threadId,
        );
      const row = connection.prepare('SELECT request_id FROM change_request_threads WHERE id = ?').get(threadId) as
        | { request_id: string }
        | undefined;
      if (row) this.touchThread(connection, row.request_id, threadId, input.at);
    });
  }

  /** Marks a thread changed and tells open views to reload; subscriptions never see this event. */
  private touchThread(connection: HubDatabaseConnection, requestId: string, threadId: string, at: string): void {
    connection.prepare('UPDATE change_request_threads SET updated_at = ? WHERE id = ?').run(at, threadId);
    const request = this.readRow(connection, requestId);
    if (request) {
      appendChangeRequestOutboxEvent(
        connection,
        createChangeRequestDomainEvent(request, 'change_request.comments.changed', at),
      );
    }
  }

  commentCounts(requestId: string): { openThreads: number; comments: number; updatedAt: string | null } {
    return this.database.read((connection) => {
      const threads = connection
        .prepare(
          `SELECT COALESCE(SUM(resolved = 0), 0) AS open, MAX(updated_at) AS updatedAt
           FROM change_request_threads WHERE request_id = ?`,
        )
        .get(requestId) as { open: number; updatedAt: string | null };
      const comments = connection
        .prepare('SELECT COUNT(*) AS count FROM change_request_comments WHERE request_id = ? AND deleted = 0')
        .get(requestId) as { count: number };
      return { openThreads: threads.open, comments: comments.count, updatedAt: threads.updatedAt };
    });
  }

  private readRow(connection: HubDatabaseConnection, id: string): ChangeRequestRecord | null {
    const row = connection.prepare('SELECT * FROM change_requests WHERE id = ?').get(id) as
      | ChangeRequestRow
      | undefined;
    return row ? record(connection, row) : null;
  }

  private applyUpdate(
    connection: HubDatabaseConnection,
    id: string,
    update: ChangeRequestUpdate,
    revision?: ChangeRequestRevisionInsert,
  ): ChangeRequestRecord {
    const current = this.readRow(connection, id);
    if (!current) throw new Error(`unknown change request: ${id}`);
    const patch = typeof update === 'function' ? update(current) : update;
    const next = { ...current, ...patch, stateVersion: current.stateVersion + 1 };
    connection
      .prepare(
        `UPDATE change_requests SET
          state_version = ?, status = ?, destination_json = ?, revision = ?, title = ?,
          description = ?, merged_by_json = ?, merge_commit_sha = ?, last_error = ?,
          updated_at = ?, merged_at = ?, closed_at = ?
        WHERE id = ?`,
      )
      .run(
        next.stateVersion,
        next.status,
        JSON.stringify(next.destination),
        next.revision,
        next.title,
        next.description,
        next.mergedBy ? JSON.stringify(next.mergedBy) : null,
        next.mergeCommitSha,
        next.lastError,
        next.updatedAt,
        next.mergedAt,
        next.closedAt,
        id,
      );
    if (Object.prototype.hasOwnProperty.call(patch, 'githubMirror')) {
      if (patch.githubMirror) upsertGithubPublication(connection, id, patch.githubMirror);
      else {
        connection
          .prepare(
            "DELETE FROM change_request_publications WHERE request_id = ? AND provider = 'github'",
          )
          .run(id);
      }
    }
    const changed = this.readRow(connection, id)!;
    if (revision) {
      if (revision.number !== changed.revision) {
        throw new Error(
          `change request revision mismatch: expected ${changed.revision}, received ${revision.number}`,
        );
      }
      insertRevision(connection, id, revision);
    }
    const occurredAt = patch.updatedAt ?? patch.githubMirror?.updatedAt ?? new Date().toISOString();
    appendChangeRequestOutboxEvent(
      connection,
      createChangeRequestDomainEvent(changed, changeRequestEventTypeForStatus(changed.status), occurredAt),
    );
    return changed;
  }
}

let cached: { path: string; repository: SqliteChangeRequestRepository } | null = null;

export function getChangeRequestRepository(): ChangeRequestRepository {
  const database = getHubDatabase();
  if (!database) throw new Error('Hub database is unavailable');
  if (cached?.path === database.path) return cached.repository;
  const repository = new SqliteChangeRequestRepository(database);
  cached = { path: database.path, repository };
  return repository;
}
