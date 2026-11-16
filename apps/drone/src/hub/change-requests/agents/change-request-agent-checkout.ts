import path from 'node:path';

import type { RunResult } from '../../../host/dvm';
import { ChangeRequestCheckouts, containerRepoPath, type CheckoutRuntime } from '../change-request-checkouts';
import { ChangeRequestDestinations } from '../change-request-destinations';
import { ChangeRequestError } from '../change-request-error';
import type { RunHostCommand } from '../change-request-git';
import { ChangeRequestReviewStore, REVIEW_STORE_IDENTITY, type ReviewStore } from '../change-request-review-store';
import type { ChangeRequestRecord, ChangeRequestRevisionRecord } from '../change-request-types';
import { prepareChangeRequestCandidate } from '../prepare-change-request-candidate';

const AGENT_GIT_TIMEOUT_MS = 120_000;

export type ChangeRequestAgentCheckoutDependencies = {
  runHostCommand: RunHostCommand;
  checkouts: ChangeRequestCheckouts;
  reviewStore: ChangeRequestReviewStore;
  destinations: ChangeRequestDestinations;
  storeFor: (record: ChangeRequestRecord) => Promise<ReviewStore>;
};

/** What an agent chat's worktree holds, and the branches beside it. */
export type ChangeRequestAgentCheckout = {
  /** The chat's own worktree. */
  path: string;
  /** The drone's main checkout, where the branches live. */
  repoPath: string;
  revision: number;
  /** What the worktree has checked out: the result of landing, or the source when the request conflicts. */
  checkedOut: 'merged' | 'source';
  branches: { destination: string; source: string; merged: string | null };
  destinationSha: string;
  sourceHeadSha: string;
  mergedSha: string | null;
  conflictFiles: string[];
};

export function changeRequestAgentBranches(requestNumber: number) {
  return {
    destination: `cr/${requestNumber}/destination`,
    source: `cr/${requestNumber}/source`,
    merged: `cr/${requestNumber}/merged`,
  };
}

/** Where agent worktrees of a request live in its drone: beside the main checkout, not inside it. */
export function changeRequestAgentWorktreePath(repoPath: string, requestNumber: number, name: string): string {
  return path.posix.join(path.posix.dirname(repoPath), `cr-${requestNumber}`, name);
}

/**
 * Gives a change request's agent drone what a reviewer needs: the destination tip, the source
 * head with its own history, and what landing would produce, as local branches, plus a detached
 * worktree for one chat. Never touches the request or its destination, and never copies host
 * credentials into the container.
 */
export class ChangeRequestAgentCheckouts {
  constructor(private readonly deps: ChangeRequestAgentCheckoutDependencies) {}

  async prepare(input: {
    record: ChangeRequestRecord;
    revision: ChangeRequestRevisionRecord;
    droneId: string;
    drone: any;
    worktreeName: string;
  }): Promise<ChangeRequestAgentCheckout> {
    const { record, revision } = input;
    const store = await this.deps.storeFor(record);
    const tip = await this.deps.destinations.tip(store, record.destination, { refresh: true });
    if (!tip.sha) {
      throw new ChangeRequestError('Unable to resolve the change request destination.', 409, 'destination_missing');
    }
    const destinationSha = tip.sha;
    const candidate = await prepareChangeRequestCandidate(this.deps.runHostCommand, {
      gitRoot: store.path,
      baseSha: destinationSha,
      revisionBaseSha: revision.baseSha,
      snapshotRef: revision.snapshotRef,
      timeoutMs: AGENT_GIT_TIMEOUT_MS,
    });
    const mergedSha =
      candidate.status === 'conflicted'
        ? null
        : candidate.changed
          ? (
              await this.deps.reviewStore.git(
                store,
                [
                  'commit-tree',
                  candidate.candidateTreeSha,
                  '-p',
                  destinationSha,
                  '-m',
                  `${record.title}\n\nChange request #${record.number} revision ${revision.number}, squashed onto its destination as landing would.`,
                ],
                {
                  timeoutMs: AGENT_GIT_TIMEOUT_MS,
                  env: {
                    ...REVIEW_STORE_IDENTITY,
                    GIT_AUTHOR_DATE: revision.createdAt,
                    GIT_COMMITTER_DATE: revision.createdAt,
                  },
                },
              )
            ).stdout
              .trim()
              .toLowerCase()
          : destinationSha;

    const repoPath = containerRepoPath(input.drone);
    const runtime = await this.deps.checkouts.runtime({ runtime: 'container', droneId: input.droneId, path: repoPath });
    const known = await this.deps.reviewStore.knownTips(store, record.destination.location);
    await this.deps.reviewStore.sendCommitToCheckout(store, runtime, destinationSha, known);
    await this.deps.reviewStore.sendCommitToCheckout(store, runtime, revision.sourceHeadSha, [destinationSha, ...known]);
    if (mergedSha) await this.deps.reviewStore.sendCommitToCheckout(store, runtime, mergedSha, [destinationSha, ...known]);

    const branches = changeRequestAgentBranches(record.number);
    await this.required(runtime, ['update-ref', `refs/heads/${branches.destination}`, destinationSha]);
    await this.required(runtime, ['update-ref', `refs/heads/${branches.source}`, revision.sourceHeadSha]);
    if (mergedSha) {
      await this.required(runtime, ['update-ref', `refs/heads/${branches.merged}`, mergedSha]);
    } else {
      // A stale merged branch from an earlier revision would mislead the agent.
      await runtime.git(['update-ref', '-d', `refs/heads/${branches.merged}`]);
    }

    const worktreePath = changeRequestAgentWorktreePath(repoPath, record.number, input.worktreeName);
    await this.required(
      runtime,
      ['worktree', 'add', '--detach', worktreePath, mergedSha ?? revision.sourceHeadSha],
      AGENT_GIT_TIMEOUT_MS,
    );
    return {
      path: worktreePath,
      repoPath,
      revision: revision.number,
      checkedOut: mergedSha ? 'merged' : 'source',
      branches: { ...branches, merged: mergedSha ? branches.merged : null },
      destinationSha,
      sourceHeadSha: revision.sourceHeadSha,
      mergedSha,
      conflictFiles: candidate.status === 'conflicted' ? candidate.conflictFiles : [],
    };
  }

  private async required(runtime: CheckoutRuntime, args: string[], timeoutMs = 30_000): Promise<RunResult> {
    const result = await runtime.git(args, { timeoutMs });
    if (result.code !== 0) {
      throw new ChangeRequestError(
        result.stderr || result.stdout || `git ${args[0]} failed in the agent container.`,
        409,
        'agent_checkout_failed',
      );
    }
    return result;
  }
}
