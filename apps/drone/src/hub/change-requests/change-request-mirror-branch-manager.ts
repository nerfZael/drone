import crypto from 'node:crypto';

import { ChangeRequestError } from './change-request-error';
import type { RunHostCommand } from './change-request-git';
import type { ChangeRequestGithubMirrorRecord, ChangeRequestRecord } from './change-request-types';

export type ChangeRequestMirrorBranchManagerDependencies = {
  runHostCommand: RunHostCommand;
};

/** Where mirror pushes run from (the review store) and the identity they push as. */
export type ChangeRequestMirrorContext = {
  gitRoot: string;
  snapshotSha: string;
  pushEnv: Record<string, string>;
  createFrom: string | null;
};

const GIT_TIMEOUT_MS = 120_000;
const MANAGED_BRANCH_SUFFIX_PATTERN = /^[0-9a-f]{6}$/;
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/i;

export class ChangeRequestMirrorBranchManager {
  constructor(private readonly deps: ChangeRequestMirrorBranchManagerDependencies) {}

  /** Creates a missing destination branch from createFrom; a ref creation can't overwrite anything. */
  async ensureDestination(record: ChangeRequestRecord, context: ChangeRequestMirrorContext): Promise<void> {
    if (await this.remoteBranchSha(context, record.destinationBranch)) return;
    if (!context.createFrom) {
      throw new ChangeRequestError(
        `Origin has no branch ${record.destinationBranch}.`,
        409,
        'destination_missing',
      );
    }
    const baseSha = await this.remoteBranchSha(context, context.createFrom);
    if (!baseSha) {
      throw new ChangeRequestError(
        `Origin has neither ${record.destinationBranch} nor ${context.createFrom}.`,
        409,
        'destination_missing',
      );
    }
    await this.git(context, ['fetch', '--no-tags', 'origin', `refs/heads/${context.createFrom}`]);
    await this.git(context, ['push', 'origin', `${baseSha}:refs/heads/${record.destinationBranch}`]);
  }

  newHeadBranch(record: ChangeRequestRecord): string {
    return `drone/change-requests/${record.number}-${recordIdHash(record)}-${crypto.randomBytes(3).toString('hex')}`;
  }

  async pushNew(
    record: ChangeRequestRecord,
    branch: string,
    context: ChangeRequestMirrorContext,
  ): Promise<void> {
    if (await this.remoteBranchSha(context, branch)) {
      throw new ChangeRequestError(`Remote branch already exists: ${branch}`, 409);
    }
    await this.git(context, ['push', 'origin', `${context.snapshotSha}:refs/heads/${branch}`]);
  }

  /** The only force push DroneHub makes: onto its own mirror branch, leased on the last known head. */
  async pushUpdated(
    record: ChangeRequestRecord,
    mirror: ChangeRequestGithubMirrorRecord,
    context: ChangeRequestMirrorContext,
  ): Promise<void> {
    if (!mirror.branchOwnedByDroneHub || !isManagedBranch(record, mirror.headBranch)) {
      throw new ChangeRequestError('DroneHub does not own the linked pull request branch.', 409);
    }
    if (!FULL_SHA_PATTERN.test(mirror.headSha)) {
      throw new ChangeRequestError('The linked pull request branch has no safe lease SHA.', 409);
    }
    await this.git(context, [
      'push',
      `--force-with-lease=refs/heads/${mirror.headBranch}:${mirror.headSha}`,
      'origin',
      `${context.snapshotSha}:refs/heads/${mirror.headBranch}`,
    ]);
  }

  async deleteOwned(
    record: ChangeRequestRecord,
    mirror: ChangeRequestGithubMirrorRecord,
    context: ChangeRequestMirrorContext,
  ): Promise<string | null> {
    if (!mirror.branchOwnedByDroneHub) return null;
    if (!isManagedBranch(record, mirror.headBranch)) {
      return `Mirror branch ${mirror.headBranch || '(missing)'} was not deleted because it is not a DroneHub-managed mirror branch.`;
    }
    if (!FULL_SHA_PATTERN.test(mirror.headSha)) {
      return `Mirror branch ${mirror.headBranch} was not deleted because its expected remote head is unavailable.`;
    }
    try {
      const remoteSha = await this.remoteBranchSha(context, mirror.headBranch);
      if (!remoteSha) return null;
      if (remoteSha !== mirror.headSha) {
        return `Mirror branch ${mirror.headBranch} was not deleted because its remote head changed outside DroneHub.`;
      }
      await this.deleteRemote(context, record, mirror.headBranch, mirror.headSha);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  async deleteRemote(
    context: ChangeRequestMirrorContext,
    record: ChangeRequestRecord,
    branch: string,
    expectedSha: string,
  ): Promise<void> {
    if (!isManagedBranch(record, branch)) {
      throw new ChangeRequestError(`Refusing to delete ${branch}: it is not a DroneHub mirror branch.`, 409);
    }
    if (!FULL_SHA_PATTERN.test(expectedSha)) {
      throw new ChangeRequestError('The mirror branch has no safe lease SHA.', 409);
    }
    if (!(await this.remoteBranchSha(context, branch))) return;
    await this.git(context, [
      'push',
      `--force-with-lease=refs/heads/${branch}:${expectedSha}`,
      'origin',
      '--delete',
      branch,
    ]);
  }

  private async remoteBranchSha(context: ChangeRequestMirrorContext, branch: string): Promise<string | null> {
    const result = await this.deps.runHostCommand(
      'git',
      ['-C', context.gitRoot, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`],
      { timeoutMs: GIT_TIMEOUT_MS },
    );
    if (result.code !== 0) {
      throw new ChangeRequestError(result.stderr || 'Unable to read remote branches.');
    }
    const sha = result.stdout.trim().split(/\s+/)[0] ?? '';
    return FULL_SHA_PATTERN.test(sha) ? sha.toLowerCase() : null;
  }

  private async git(context: ChangeRequestMirrorContext, args: string[]): Promise<void> {
    const result = await this.deps.runHostCommand('git', ['-C', context.gitRoot, ...args], {
      timeoutMs: GIT_TIMEOUT_MS,
      env: { ...process.env, ...context.pushEnv },
    });
    if (result.code !== 0) {
      throw new ChangeRequestError(
        String(result.stderr || result.stdout || `git ${args[0]} failed`).trim(),
        409,
        'git_failed',
      );
    }
  }
}

function isManagedBranch(record: ChangeRequestRecord, branch: string): boolean {
  const prefix = `drone/change-requests/${record.number}-${recordIdHash(record)}-`;
  return (
    branch.startsWith(prefix) &&
    MANAGED_BRANCH_SUFFIX_PATTERN.test(branch.slice(prefix.length)) &&
    branch !== record.destinationBranch
  );
}

function recordIdHash(record: ChangeRequestRecord): string {
  return crypto.createHash('sha256').update(record.id).digest('hex').slice(0, 8);
}
