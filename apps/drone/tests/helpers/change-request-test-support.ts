import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

import type {
  ChangeRequestInsert,
  ChangeRequestLandingRecord,
  ChangeRequestRepository,
  ChangeRequestRevisionInsert,
  ChangeRequestStoredPolicy,
  ChangeRequestUpdate,
} from '../../src/hub/change-requests/change-request-repository';
import type { ChangeRequestDomainEventType } from '../../src/hub/change-requests/change-request-events';
import type {
  ChangeRequestActivity,
  ChangeRequestRecord,
  ChangeRequestRevisionRecord,
} from '../../src/hub/change-requests/change-request-types';
import type { RunResult } from '../../src/host/dvm';

export class MemoryChangeRequestRepository implements ChangeRequestRepository {
  private sequence = 0;
  private readonly records = new Map<string, ChangeRequestRecord>();
  private readonly revisions = new Map<string, Map<number, ChangeRequestRevisionRecord>>();
  private readonly landings = new Map<string, ChangeRequestLandingRecord>();
  private readonly policies = new Map<string, ChangeRequestStoredPolicy>();
  private readonly trackingRows = new Map<string, { sha: string | null; fetchedAt: string }>();
  failNextUpdateMessage: string | null = null;
  private failNextMirrorUpdateMessage: string | null = null;

  failNextMirrorUpdate(message: string): void {
    this.failNextMirrorUpdateMessage = message;
  }

  knownRepositoryId(repoRoot: string): string | null {
    return `repo:${repoRoot}`;
  }

  async repositoryId(repoRoot: string): Promise<string> {
    return `repo:${repoRoot}`;
  }

  async insert(
    input: ChangeRequestInsert,
    revision?: ChangeRequestRevisionInsert,
  ): Promise<ChangeRequestRecord> {
    const record = { ...input, number: ++this.sequence, stateVersion: 1 };
    this.records.set(record.id, record);
    if (revision) this.storeRevision(record.id, revision);
    return structuredClone(record);
  }

  get(id: string): ChangeRequestRecord | null {
    const record = this.records.get(id);
    return record ? structuredClone(record) : null;
  }

  getByNumber(number: number): ChangeRequestRecord | null {
    const record = [...this.records.values()].find((candidate) => candidate.number === number);
    return record ? structuredClone(record) : null;
  }

  getByNumbers(numbers: number[]): Map<number, ChangeRequestRecord> {
    return new Map(
      numbers.flatMap((number) => {
        const record = this.getByNumber(number);
        return record ? [[number, record] as const] : [];
      }),
    );
  }

  list(): ChangeRequestRecord[] {
    return [...this.records.values()].map((record) => structuredClone(record));
  }

  async update(id: string, update: ChangeRequestUpdate): Promise<ChangeRequestRecord> {
    const current = this.records.get(id);
    if (!current) throw new Error(`unknown change request: ${id}`);
    const patch = typeof update === 'function' ? update(structuredClone(current)) : update;
    const failure =
      this.failNextUpdateMessage ?? (patch.githubMirror ? this.failNextMirrorUpdateMessage : null);
    if (failure) {
      if (this.failNextUpdateMessage) this.failNextUpdateMessage = null;
      else this.failNextMirrorUpdateMessage = null;
      throw new Error(failure);
    }
    const updated = { ...current, ...patch, stateVersion: current.stateVersion + 1 };
    this.records.set(id, updated);
    return structuredClone(updated);
  }

  async updateWithRevision(
    id: string,
    update: ChangeRequestUpdate,
    revision: ChangeRequestRevisionInsert,
  ): Promise<ChangeRequestRecord> {
    const updated = await this.update(id, update);
    if (updated.revision !== revision.number) throw new Error('change request revision mismatch');
    this.storeRevision(id, revision);
    return updated;
  }

  getRevision(id: string, revision: number): ChangeRequestRevisionRecord | null {
    const value = this.revisions.get(id)?.get(revision);
    return value ? structuredClone(value) : null;
  }

  listRevisions(id: string): ChangeRequestRevisionRecord[] {
    return [...(this.revisions.get(id)?.values() ?? [])]
      .sort((left, right) => right.number - left.number)
      .map((revision) => structuredClone(revision));
  }

  async insertLanding(landing: ChangeRequestLandingRecord): Promise<void> {
    this.landings.set(landing.id, structuredClone(landing));
  }

  async updateLanding(
    id: string,
    patch: Partial<ChangeRequestLandingRecord>,
    requestUpdate?: ChangeRequestUpdate,
  ): Promise<void> {
    const landing = this.landings.get(id);
    if (!landing) throw new Error(`unknown landing: ${id}`);
    this.landings.set(id, { ...landing, ...patch });
    if (requestUpdate) await this.update(landing.requestId, requestUpdate);
  }

  getLanding(id: string): ChangeRequestLandingRecord | null {
    const landing = this.landings.get(id);
    return landing ? structuredClone(landing) : null;
  }

  listLandings(requestId: string): ChangeRequestLandingRecord[] {
    return [...this.landings.values()].filter((landing) => landing.requestId === requestId);
  }

  listPreparedLandings(): ChangeRequestLandingRecord[] {
    return [...this.landings.values()].filter((landing) => landing.status === 'prepared');
  }

  async recordTracking(
    repositoryId: string,
    locationKey: string,
    branch: string,
    sha: string | null,
    fetchedAt: string,
  ): Promise<void> {
    this.trackingRows.set(`${repositoryId}\0${locationKey}\0${branch}`, { sha, fetchedAt });
  }

  tracking(repositoryId: string, locationKey: string, branch: string) {
    return this.trackingRows.get(`${repositoryId}\0${locationKey}\0${branch}`) ?? null;
  }

  getPolicy(repositoryId: string): ChangeRequestStoredPolicy {
    return (
      this.policies.get(repositoryId) ?? {
        protectedOriginBranches: null,
        acceptedRiskFingerprint: null,
        deployKey: null,
      }
    );
  }

  async updatePolicy(
    repositoryId: string,
    patch: Partial<ChangeRequestStoredPolicy>,
  ): Promise<ChangeRequestStoredPolicy> {
    const next = { ...this.getPolicy(repositoryId), ...patch };
    this.policies.set(repositoryId, next);
    return next;
  }

  async emitEvent(
    id: string,
    _eventType: Exclude<ChangeRequestDomainEventType, 'change_request.created'>,
    _occurredAt: string,
  ): Promise<ChangeRequestRecord> {
    const current = this.records.get(id);
    if (!current) throw new Error(`unknown change request: ${id}`);
    const updated = { ...current, stateVersion: current.stateVersion + 1 };
    this.records.set(id, updated);
    return structuredClone(updated);
  }

  async insertComment(): Promise<void> {}

  listThreads(): [] {
    return [];
  }

  listComments(): [] {
    return [];
  }

  getComment(): null {
    return null;
  }

  getThread(): null {
    return null;
  }

  async updateComment(): Promise<void> {}

  listCommentVersions(): [] {
    return [];
  }

  async setThreadResolved(): Promise<void> {}

  commentCounts() {
    return { openThreads: 0, comments: 0, updatedAt: null };
  }

  private readonly activity = new Map<string, ChangeRequestActivity[]>();
  private readonly follows = new Map<string, { enabled: boolean; pausedReason: string | null; pausedAtSha: string | null }>();

  followSource(requestId: string) {
    return this.follows.get(requestId) ?? { enabled: false, pausedReason: null, pausedAtSha: null };
  }

  listFollowedRequestIds(): string[] {
    return [...this.follows].filter(([id, state]) => state.enabled && this.records.get(id)?.status === 'open').map(([id]) => id);
  }

  async setFollowSource(requestId: string, state: { enabled: boolean; pausedReason: string | null; pausedAtSha: string | null }) {
    this.follows.set(requestId, { ...state });
  }

  async insertActivity(requestId: string, activity: ChangeRequestActivity): Promise<void> {
    this.activity.set(requestId, [...(this.activity.get(requestId) ?? []), structuredClone(activity)]);
  }

  listActivity(requestId: string): ChangeRequestActivity[] {
    return structuredClone(this.activity.get(requestId) ?? []);
  }

  private storeRevision(id: string, revision: ChangeRequestRevisionInsert): void {
    const revisions = this.revisions.get(id) ?? new Map<number, ChangeRequestRevisionRecord>();
    revisions.set(revision.number, { ...structuredClone(revision), requestId: id });
    this.revisions.set(id, revisions);
  }
}

/**
 * Mirror context for tests that keep the snapshot SHA on the record itself and
 * push from the host repository.
 */
export function mirrorContextFor(repository: MemoryChangeRequestRepository, gitRoot: string) {
  return async (record: ChangeRequestRecord) => ({
    gitRoot,
    snapshotSha: String((repository.get(record.id) as any)?.snapshotSha ?? ''),
    pushEnv: {},
    createFrom: record.destination?.createFrom ?? null,
  });
}

export async function runCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    input?: string | Buffer;
  } = {},
): Promise<RunResult> {
  return await new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: [options.input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => resolve({ code: 1, stdout, stderr: error.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin?.on('error', () => {
      // The process may reject input after exiting early.
    });
    if (options.input != null) child.stdin?.end(options.input);
  });
}

export async function git(cwd: string, args: string[]): Promise<string> {
  const result = await runCommand('git', ['-C', cwd, ...args]);
  if (result.code !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout.trim();
}

export async function snapshotCommit(
  repoRoot: string,
  baseSha: string,
  fileName: string,
  contents: string,
): Promise<string> {
  await git(repoRoot, ['reset', '--hard', baseSha]);
  await fs.writeFile(path.join(repoRoot, fileName), contents);
  await git(repoRoot, ['add', fileName]);
  const tree = await git(repoRoot, ['write-tree']);
  const commit = await git(repoRoot, [
    'commit-tree',
    tree,
    '-p',
    baseSha,
    '-m',
    `snapshot ${fileName}`,
  ]);
  await git(repoRoot, ['reset', '--hard', baseSha]);
  return commit;
}
