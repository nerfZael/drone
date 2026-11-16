import crypto from 'node:crypto';
import path from 'node:path';

import type { RunResult } from '../../host/dvm';
import {
  ChangeRequestCheckouts,
  containerRepoPath,
  droneRuntime,
  locationId,
  parseWorktreeList,
  type CheckoutRuntime,
  type ResolvedChangeRequestDrone,
} from './change-request-checkouts';
import { ChangeRequestDestinations } from './change-request-destinations';
import { ChangeRequestError } from './change-request-error';
import type { RunHostCommand } from './change-request-git';
import type { ChangeRequestRevisionInsert } from './change-request-repository';
import {
  ChangeRequestReviewStore,
  reviewRefs,
  type ReviewStore,
} from './change-request-review-store';
import type {
  ChangeRequestActor,
  ChangeRequestDestination,
  ChangeRequestRecord,
  ChangeRequestRevisionOrigin,
  ChangeRequestRevisionRecord,
} from './change-request-types';
import { prepareChangeRequestCandidate } from './prepare-change-request-candidate';

const REVIEW_TIMEOUT_MS = 120_000;
const REVIEW_DIRECTORY = '.dronehub-change-request-reviews';

export type ChangeRequestReviewWorkspaceDependencies = {
  runHostCommand: RunHostCommand;
  resolveDrone: (ref: string) => Promise<ResolvedChangeRequestDrone>;
  checkouts: ChangeRequestCheckouts;
  reviewStore: ChangeRequestReviewStore;
  destinations: ChangeRequestDestinations;
  storeFor: (record: ChangeRequestRecord) => Promise<ReviewStore>;
  buildRevision: (
    store: ReviewStore,
    input: {
      requestId: string;
      revisionNumber: number;
      sourceHeadSha: string;
      destination: ChangeRequestDestination;
      origin: ChangeRequestRevisionOrigin;
      actor: ChangeRequestActor;
    },
  ) => Promise<ChangeRequestRevisionInsert>;
  runCommandInDrone?: (input: {
    containerName: string;
    command: string;
    args: string[];
    timeoutMs?: number;
  }) => Promise<RunResult>;
};

export type ChangeRequestReviewWorkspace = {
  workspaceId: string;
  requestNumber: number;
  revision: number;
  currentRevision: number;
  isCurrentRevision: boolean;
  snapshotSha: string;
  sourceHeadSha: string;
  destinationBranch: string;
  destinationSha: string;
  candidateSha: string;
  candidateTreeSha: string;
  reviewerDroneId: string;
  reviewerDroneName: string;
  path: string;
  reused: boolean;
};

const REVIEW_IDENTITY = {
  GIT_AUTHOR_NAME: 'DroneHub Review',
  GIT_AUTHOR_EMAIL: 'review@dronehub.local',
  GIT_COMMITTER_NAME: 'DroneHub Review',
  GIT_COMMITTER_EMAIL: 'review@dronehub.local',
};

/**
 * Materializes the exact current destination + retained CR snapshot in an
 * isolated, reusable worktree inside a reviewer drone. It never mutates the CR or its
 * destination and never copies host Git credentials into the container.
 */
export class ChangeRequestReviewWorkspaceService {
  constructor(private readonly deps: ChangeRequestReviewWorkspaceDependencies) {}

  async prepare(input: {
    record: ChangeRequestRecord;
    revision: ChangeRequestRevisionRecord;
    reviewerDroneRef: string;
  }): Promise<ChangeRequestReviewWorkspace> {
    const { record, revision } = input;
    const reviewer = await this.requireReviewerDrone(input.reviewerDroneRef);
    const store = await this.deps.storeFor(record);
    const tip = await this.deps.destinations.tip(store, record.destination, { refresh: true });
    if (!tip.sha) {
      throw new ChangeRequestError('Unable to resolve the review destination.', 409, 'destination_missing');
    }
    const destinationSha = tip.sha;
    const candidate = await prepareChangeRequestCandidate(this.deps.runHostCommand, {
      gitRoot: store.path,
      baseSha: destinationSha,
      revisionBaseSha: revision.baseSha,
      snapshotRef: revision.snapshotRef,
      timeoutMs: REVIEW_TIMEOUT_MS,
    });
    if (candidate.status === 'conflicted') {
      throw new ChangeRequestError('The change request conflicts with its destination.', 409, 'merge_conflict', {
        conflictFiles: candidate.conflictFiles,
      });
    }
    const candidateSha = candidate.changed
      ? (
          await this.deps.reviewStore.git(
            store,
            [
              'commit-tree',
              candidate.candidateTreeSha,
              '-p',
              destinationSha,
              '-m',
              `chore(drone): review change request #${record.number} revision ${revision.number}`,
            ],
            {
              timeoutMs: REVIEW_TIMEOUT_MS,
              env: { ...REVIEW_IDENTITY, GIT_AUTHOR_DATE: revision.createdAt, GIT_COMMITTER_DATE: revision.createdAt },
            },
          )
        ).stdout
          .trim()
          .toLowerCase()
      : destinationSha;
    const prepared = {
      requestNumber: record.number,
      revision: revision.number,
      currentRevision: record.revision,
      isCurrentRevision: revision.number === record.revision,
      snapshotSha: revision.snapshotSha,
      sourceHeadSha: revision.sourceHeadSha,
      destinationBranch: record.destination.branch,
      destinationSha,
      candidateSha,
      candidateTreeSha: candidate.candidateTreeSha,
    };
    const workspaceId = `cr-${record.number}-r${revision.number}-${destinationHash(record.destination)}-${destinationSha}-${revision.snapshotSha}-${candidateSha}`;
    const repoPath = containerRepoPath(reviewer.drone);
    const runtime = await this.deps.checkouts.runtime({
      runtime: 'container',
      droneId: reviewer.id,
      path: repoPath,
    });
    const reviewPath = path.posix.join(repoPath, REVIEW_DIRECTORY, workspaceId);
    const reviewRef = reviewCandidateRef(record.number, workspaceId);
    const reviewerDroneName = String(reviewer.drone?.name ?? reviewer.id);
    const existing = await this.required(runtime, ['worktree', 'list', '--porcelain']);
    const registered = parseWorktreeList(existing.stdout).find((worktree) => worktree.path === reviewPath);
    if (registered) {
      if (registered.head !== candidateSha) {
        throw new ChangeRequestError(
          `The existing review workspace has an unexpected HEAD: ${reviewPath}`,
          409,
          'review_workspace_changed',
        );
      }
      await this.assertClean(reviewPath, reviewer);
      return { ...prepared, workspaceId, reviewerDroneId: reviewer.id, reviewerDroneName, path: reviewPath, reused: true };
    }
    await this.deps.reviewStore.sendCommitToCheckout(store, runtime, candidateSha, [destinationSha]);
    await this.required(runtime, ['update-ref', reviewRef, candidateSha]);
    await this.excludeReviewDirectory(runtime, repoPath);
    const occupied = await runtime.git(['-C', reviewPath, 'rev-parse', '--git-dir']);
    if (occupied.code === 0) {
      throw new ChangeRequestError(
        `The review workspace path already exists: ${reviewPath}`,
        409,
        'review_workspace_exists',
      );
    }
    await this.required(runtime, ['worktree', 'add', '--detach', reviewPath, reviewRef], REVIEW_TIMEOUT_MS);
    return { ...prepared, workspaceId, reviewerDroneId: reviewer.id, reviewerDroneName, path: reviewPath, reused: false };
  }

  /** Builds the next revision from commits made in a review workspace. */
  async capturePromotion(input: {
    record: ChangeRequestRecord;
    revision: ChangeRequestRevisionRecord;
    workspaceId: string;
    reviewerDroneRef: string;
    actor: ChangeRequestActor;
  }): Promise<ChangeRequestRevisionInsert> {
    const { record, revision } = input;
    const identity = parseWorkspaceId(input.workspaceId);
    if (
      identity.requestNumber !== record.number ||
      identity.revision !== revision.number ||
      identity.snapshotSha !== revision.snapshotSha ||
      identity.destinationHash !== destinationHash(record.destination)
    ) {
      throw new ChangeRequestError(
        'The review workspace does not belong to the current change-request revision.',
        409,
        'review_workspace_outdated',
      );
    }
    const reviewer = await this.requireReviewerDrone(input.reviewerDroneRef);
    const repoPath = containerRepoPath(reviewer.drone);
    const reviewPath = path.posix.join(repoPath, REVIEW_DIRECTORY, input.workspaceId);
    const repoRuntime = await this.deps.checkouts.runtime({ runtime: 'container', droneId: reviewer.id, path: repoPath });
    const listed = await this.required(repoRuntime, ['worktree', 'list', '--porcelain']);
    const head = parseWorktreeList(listed.stdout).find((worktree) => worktree.path === reviewPath)?.head;
    if (!head) {
      throw new ChangeRequestError(
        'The review workspace is unavailable in this reviewer drone.',
        404,
        'review_workspace_not_found',
      );
    }
    await this.assertClean(reviewPath, reviewer);
    const candidateSha = (
      await this.required(repoRuntime, [
        'rev-parse',
        '--verify',
        `${reviewCandidateRef(record.number, input.workspaceId)}^{commit}`,
      ])
    ).stdout
      .trim()
      .toLowerCase();
    if (candidateSha !== identity.candidateSha) {
      throw new ChangeRequestError(
        'The review workspace no longer matches its prepared change-request candidate.',
        409,
        'review_workspace_changed',
      );
    }
    if (head === candidateSha) {
      throw new ChangeRequestError(
        'The review workspace has no committed changes to publish.',
        409,
        'review_workspace_unchanged',
      );
    }
    const reviewRuntime = await this.deps.checkouts.runtime({ runtime: 'container', droneId: reviewer.id, path: reviewPath });
    const ancestry = await reviewRuntime.git(['merge-base', '--is-ancestor', candidateSha, head]);
    if (ancestry.code !== 0) {
      throw new ChangeRequestError(
        'The review workspace history no longer descends from its prepared candidate.',
        409,
        'review_workspace_history_changed',
      );
    }
    const store = await this.deps.storeFor(record);
    const tempRef = reviewRefs.temporary();
    try {
      const imported = await this.deps.reviewStore.fetchFromCheckout(store, reviewRuntime, {
        sourceRef: 'HEAD',
        targetRef: tempRef,
        prerequisites: [identity.destinationSha],
      });
      if (imported !== head) {
        throw new ChangeRequestError(
          'The review workspace changed while its update was being captured. Try again.',
          409,
          'review_workspace_changed',
        );
      }
      return await this.deps.buildRevision(store, {
        requestId: record.id,
        revisionNumber: record.revision + 1,
        sourceHeadSha: head,
        destination: record.destination,
        origin: { kind: 'review', workspaceId: input.workspaceId },
        actor: input.actor,
      });
    } finally {
      await this.deps.reviewStore.deleteRefsBestEffort(store, [tempRef]);
    }
  }

  private async excludeReviewDirectory(runtime: CheckoutRuntime, repoPath: string): Promise<void> {
    const excludeResult = await this.required(runtime, ['rev-parse', '--git-path', 'info/exclude']);
    const rawExcludePath = excludeResult.stdout.trim();
    const excludePath = path.posix.isAbsolute(rawExcludePath)
      ? rawExcludePath
      : path.posix.join(repoPath, rawExcludePath);
    const containerName = await this.containerName(runtime);
    await this.deps.runCommandInDrone!({
      containerName,
      command: 'sh',
      args: [
        '-c',
        'mkdir -p "$(dirname "$1")" && { grep -Fqx "$2" "$1" 2>/dev/null || printf "%s\\n" "$2" >> "$1"; }',
        'dronehub-review-exclude',
        excludePath,
        `/${REVIEW_DIRECTORY}/`,
      ],
      timeoutMs: 30_000,
    });
  }

  private async containerName(runtime: CheckoutRuntime): Promise<string> {
    if (runtime.checkout.runtime !== 'container') throw new ChangeRequestError('Review workspaces need a container drone.');
    const resolved = await this.deps.resolveDrone(runtime.checkout.droneId);
    const drone = resolved?.kind === 'real' ? resolved.drone : null;
    return String(drone?.containerName ?? drone?.name ?? runtime.checkout.droneId);
  }

  private async assertClean(
    reviewPath: string,
    reviewer: { id: string; drone: any },
  ): Promise<void> {
    const runtime = await this.deps.checkouts.runtime({ runtime: 'container', droneId: reviewer.id, path: reviewPath });
    const status = await this.required(runtime, ['status', '--porcelain', '--untracked-files=all']);
    if (status.stdout.trim()) {
      throw new ChangeRequestError(
        'Commit or discard every review-workspace change before using it.',
        409,
        'review_workspace_dirty',
      );
    }
  }

  private async required(runtime: CheckoutRuntime, args: string[], timeoutMs = 30_000): Promise<RunResult> {
    const result = await runtime.git(args, { timeoutMs });
    if (result.code !== 0) {
      throw new ChangeRequestError(
        result.stderr || result.stdout || `git ${args[0]} failed in the reviewer container.`,
        409,
        'review_workspace_failed',
      );
    }
    return result;
  }

  private async requireReviewerDrone(reviewerDroneRefRaw: string): Promise<{ id: string; drone: any }> {
    if (!this.deps.runCommandInDrone) {
      throw new ChangeRequestError('Change-request review workspaces are unavailable.', 503);
    }
    const reviewerDroneRef = String(reviewerDroneRefRaw ?? '').trim();
    if (!reviewerDroneRef) throw new ChangeRequestError('reviewer drone is required');
    const reviewer = await this.deps.resolveDrone(reviewerDroneRef);
    if (!reviewer) {
      throw new ChangeRequestError(`unknown reviewer drone: ${reviewerDroneRef}`, 404, 'drone_not_found');
    }
    if (reviewer.kind !== 'real') {
      throw new ChangeRequestError(`reviewer drone is still starting: ${reviewerDroneRef}`, 409, 'drone_starting');
    }
    if (droneRuntime(reviewer.drone) === 'host') {
      throw new ChangeRequestError('Review workspaces currently require a container drone.', 409, 'reviewer_not_container');
    }
    return { id: reviewer.id, drone: reviewer.drone };
  }
}

function parseWorkspaceId(value: string): {
  requestNumber: number;
  revision: number;
  destinationHash: string;
  destinationSha: string;
  snapshotSha: string;
  candidateSha: string;
} {
  const match = String(value ?? '')
    .trim()
    .match(/^cr-([1-9]\d*)-r([1-9]\d*)-([0-9a-f]{64})-([0-9a-f]{40})-([0-9a-f]{40})-([0-9a-f]{40})$/);
  if (!match) throw new ChangeRequestError('Invalid review workspace identifier.', 400);
  return {
    requestNumber: Number(match[1]),
    revision: Number(match[2]),
    destinationHash: match[3]!,
    destinationSha: match[4]!,
    snapshotSha: match[5]!,
    candidateSha: match[6]!,
  };
}

function destinationHash(destination: ChangeRequestDestination): string {
  return crypto
    .createHash('sha256')
    .update(`${locationId(destination.location)}\0${destination.branch}`, 'utf8')
    .digest('hex');
}

function reviewCandidateRef(requestNumber: number, workspaceId: string): string {
  return `refs/drone/reviews/change-request-${requestNumber}/${workspaceId}`;
}
