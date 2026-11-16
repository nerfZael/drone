import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  ChangeRequestCheckouts,
  checkoutId,
  gitWithoutHooks,
  locationKey,
  parseWorktreeList,
  type CheckoutRuntime,
} from './change-request-checkouts';
import { ChangeRequestDestinations } from './change-request-destinations';
import { ChangeRequestError } from './change-request-error';
import { changeRequestConflictFiles, type RunHostCommand } from './change-request-git';
import { normalizeChangeRequestActor } from './change-request-lifecycle';
import { ChangeRequestOperationLock } from './change-request-operation-lock';
import { ChangeRequestPolicy } from './change-request-policy';
import type { ChangeRequestLandingRecord, ChangeRequestRepository } from './change-request-repository';
import {
  ChangeRequestReviewStore,
  reviewRefs,
  type ReviewStore,
} from './change-request-review-store';
import type {
  ChangeRequestActor,
  ChangeRequestCheckoutRef,
  ChangeRequestLanding,
  ChangeRequestLocation,
  ChangeRequestRecord,
  ChangeRequestRevisionRecord,
} from './change-request-types';
import { prepareChangeRequestCandidate } from './prepare-change-request-candidate';

export type ChangeRequestLandingDependencies = {
  repository: ChangeRequestRepository;
  reviewStore: ChangeRequestReviewStore;
  checkouts: ChangeRequestCheckouts;
  destinations: ChangeRequestDestinations;
  policy: ChangeRequestPolicy;
  operationLock: ChangeRequestOperationLock;
  runHostCommand: RunHostCommand;
  storagePath: (...segments: string[]) => string;
  now: () => string;
};

export type ReviewPins = {
  revision: number;
  destinationSha: string;
  candidateTreeSha: string;
};

type LandingContext = {
  record: ChangeRequestRecord;
  revision: ChangeRequestRevisionRecord;
  store: ReviewStore;
  actor: ChangeRequestActor;
};

const ZERO_SHA = '0000000000000000000000000000000000000000';
const TIMEOUT_MS = 120_000;

export function originLock(repositoryId: string): string {
  return `origin:${repositoryId}`;
}

export function checkoutLock(checkout: ChangeRequestCheckoutRef): string {
  return `checkout:${checkoutId(checkout)}`;
}

/**
 * The ways a change request's changes leave it: a squash merge pushed to
 * origin, a squash commit on a branch in a checkout, or the result staged in a
 * checkout. Every ref move is a compare-and-swap Git enforces itself.
 */
export class ChangeRequestLandingService {
  constructor(private readonly deps: ChangeRequestLandingDependencies) {}

  async merge(
    context: LandingContext & { message: string; pins?: ReviewPins },
  ): Promise<ChangeRequestLandingRecord> {
    const { record, revision, store } = context;
    if (record.destination.location.kind !== 'origin') {
      throw new ChangeRequestError(
        'This change request targets a branch in a checkout. Commit it there instead.',
        409,
        'destination_not_origin',
      );
    }
    return await this.deps.operationLock.withLock(originLock(store.repositoryId), async () => {
      const branch = record.destination.branch;
      if (await this.deps.policy.isProtected(store, branch)) {
        throw new ChangeRequestError(
          `Direct DroneHub merges are disabled for ${branch}. Publish a pull request or apply the changes locally.`,
          409,
          'direct_merge_protected_branch',
        );
      }
      const gate = await this.deps.policy.gate(store);
      if (gate.state !== 'verified' && gate.state !== 'risk-accepted') {
        throw new ChangeRequestError(
          gate.state === 'closed'
            ? `Direct merge is off for this repository. ${gate.reasons.join(' ')}`
            : 'This repository has no origin remote.',
          409,
          'direct_merge_gate_closed',
        );
      }
      const tip = await this.deps.destinations.tip(store, record.destination, { refresh: true, strict: true });
      if (!tip.sha) {
        throw new ChangeRequestError(`Origin has no branch ${branch}.`, 409, 'destination_missing');
      }
      const expectedOld = tip.exists ? tip.sha : null;
      const candidate = await this.candidate(store, revision, tip.sha, context.pins);
      if (!candidate.changed) {
        return await this.completeWithoutChange(context, { kind: 'origin' }, branch, tip.sha);
      }
      const identity = await this.hostIdentity(store);
      const mergeSha = await this.createCommit(store, candidate.treeSha, tip.sha, context.message, identity);
      const landing = await this.prepare(context, {
        method: 'merge',
        location: { kind: 'origin' },
        branch,
        beforeSha: expectedOld,
        afterSha: mergeSha,
        candidateTreeSha: candidate.treeSha,
        completesRequest: true,
        message: context.message,
      });
      const push = await this.deps.reviewStore.raw(
        store,
        ['push', '--porcelain', 'origin', `${reviewRefs.landed(record.id, landing.id)}:refs/heads/${branch}`],
        { timeoutMs: TIMEOUT_MS, env: await this.deps.policy.pushEnv(store) },
      );
      if (push.code !== 0) {
        const output = `${push.stdout}\n${push.stderr}`;
        if (/\[rejected\]|non-fast-forward|fetch first|stale info|already exists/i.test(output)) {
          await this.fail(store, landing, 'The destination moved while merging. Review the latest destination and merge again.');
          throw new ChangeRequestError(
            'The destination moved while merging. Review the latest destination and merge again.',
            409,
            'destination_moved',
          );
        }
        if (/remote rejected|protected branch|denied|GH013|GH006/i.test(output)) {
          await this.fail(store, landing, output.trim());
          throw new ChangeRequestError(`Origin refused the merge: ${output.trim()}`, 409, 'origin_rejected');
        }
        // A transport error is inconclusive: read origin back now, and if that
        // fails too, keep the landing prepared for startup recovery.
        const settled = await this.confirmOrigin(store, landing).then(
          () => this.deps.repository.getLanding(landing.id),
          () => null,
        );
        if (settled?.status === 'done') return settled;
        throw new ChangeRequestError(
          settled
            ? `The push did not reach origin (${output.trim() || 'no output'}).`
            : `The push did not finish (${output.trim() || 'no output'}). DroneHub will check origin again when it restarts.`,
          409,
          settled ? 'merge_failed' : 'merge_pending',
        );
      }
      await this.confirmOrigin(store, landing);
      return this.deps.repository.getLanding(landing.id)!;
    });
  }

  async commit(
    context: LandingContext & {
      checkout: ChangeRequestCheckoutRef;
      branch: string;
      message: string;
      pins?: ReviewPins;
    },
  ): Promise<ChangeRequestLandingRecord> {
    const { record, revision, store } = context;
    return await this.deps.operationLock.withLock(checkoutLock(context.checkout), async () => {
      const location: ChangeRequestLocation = { kind: 'checkout', checkout: context.checkout };
      const runtime = await this.deps.checkouts.open(context.checkout, store.repoRoot);
      const completesRequest =
        record.destination.location.kind === 'checkout' &&
        checkoutId(record.destination.location.checkout) === checkoutId(context.checkout) &&
        record.destination.branch === context.branch;
      const createFrom = completesRequest ? record.destination.createFrom : null;
      const placement = await this.branchPlacement(runtime, context.branch);
      if (placement.kind === 'elsewhere') {
        throw new ChangeRequestError(
          `${context.branch} is checked out in another worktree (${placement.path}). Commit there instead.`,
          409,
          'branch_checked_out_elsewhere',
          { worktree: placement.path },
        );
      }
      if (placement.kind === 'here') await this.assertNoOperationInProgress(runtime);
      const branchTip = await this.deps.destinations.branchTip(store, location, context.branch, {
        refresh: true,
        strict: true,
      });
      let baseSha = branchTip.sha;
      if (!baseSha) {
        if (!createFrom) {
          throw new ChangeRequestError(
            `${runtime.label} has no branch ${context.branch}.`,
            409,
            'destination_missing',
          );
        }
        baseSha = (
          await this.deps.destinations.branchTip(store, location, createFrom, { refresh: true, strict: true })
        ).sha;
        if (!baseSha) {
          throw new ChangeRequestError(
            `${runtime.label} has neither ${context.branch} nor ${createFrom}.`,
            409,
            'destination_missing',
          );
        }
      }
      const candidate = await this.candidate(store, revision, baseSha, context.pins);
      if (!candidate.changed && branchTip.sha) {
        return await this.completeWithoutChange(context, location, context.branch, baseSha, completesRequest);
      }
      const identity = await this.checkoutIdentity(runtime);
      const commitSha = await this.createCommit(store, candidate.treeSha, baseSha, context.message, identity);
      const landing = await this.prepare(context, {
        method: 'commit',
        location,
        branch: context.branch,
        beforeSha: branchTip.sha,
        afterSha: commitSha,
        candidateTreeSha: candidate.treeSha,
        completesRequest,
        message: context.message,
      });
      try {
        await this.deps.reviewStore.sendCommitToCheckout(store, runtime, commitSha, [baseSha]);
        if (placement.kind === 'here') {
          const head = (await runtime.git(['rev-parse', 'HEAD'])).stdout.trim().toLowerCase();
          if (head !== baseSha) throw destinationMoved();
          const merged = await runtime.git(
            gitWithoutHooks(['merge', '--ff-only', '--no-edit', '--quiet', commitSha]),
            { timeoutMs: TIMEOUT_MS },
          );
          if (merged.code !== 0) throw this.fastForwardError(`${merged.stdout}\n${merged.stderr}`);
        } else {
          const moved = await runtime.git([
            'update-ref',
            '-m',
            `DroneHub: CR #${record.number}`,
            `refs/heads/${context.branch}`,
            commitSha,
            branchTip.sha ?? ZERO_SHA,
          ]);
          if (moved.code !== 0) throw destinationMoved();
        }
      } catch (error) {
        await this.fail(store, landing, error instanceof Error ? error.message : String(error));
        throw error;
      }
      const changedFiles = await this.changedFiles(store, baseSha, commitSha);
      await this.finish(store, landing, commitSha, { changedFiles });
      await this.deps.repository.recordTracking(
        store.repositoryId,
        locationKey(location),
        context.branch,
        commitSha,
        this.deps.now(),
      );
      await this.deps.reviewStore.setRef(store, reviewRefs.track(location, context.branch), commitSha);
      return this.deps.repository.getLanding(landing.id)!;
    });
  }

  /**
   * Puts the result in a checkout's index and working tree on its current
   * branch. Nothing is committed and no ref moves; unrelated local changes stay.
   */
  async stage(
    context: LandingContext & { checkout: ChangeRequestCheckoutRef },
  ): Promise<ChangeRequestLandingRecord & { matchesReviewedDestination: boolean }> {
    const { record, revision, store } = context;
    return await this.deps.operationLock.withLock(checkoutLock(context.checkout), async () => {
      const location: ChangeRequestLocation = { kind: 'checkout', checkout: context.checkout };
      const runtime = await this.deps.checkouts.open(context.checkout, store.repoRoot);
      const branchResult = await runtime.git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
      const branch = branchResult.stdout.trim();
      if (branchResult.code !== 0 || !branch) {
        throw new ChangeRequestError(
          `${runtime.label} must be on a branch before staging a change request.`,
          409,
          'checkout_detached',
        );
      }
      await this.assertNoOperationInProgress(runtime);
      const staged = await runtime.git(['diff', '--cached', '--quiet']);
      if (staged.code !== 0) {
        throw new ChangeRequestError(
          `${runtime.label} already has staged changes. Commit or unstage them first, so DroneHub can verify exactly what it staged.`,
          409,
          'checkout_index_not_empty',
        );
      }
      const head = await this.deps.destinations.branchTip(store, location, branch, {
        refresh: true,
        strict: true,
      });
      if (!head.sha) {
        throw new ChangeRequestError(`${runtime.label} has no commits on ${branch}.`, 409, 'destination_missing');
      }
      const candidate = await this.candidate(store, revision, head.sha);
      const reviewed = await this.deps.destinations.tip(store, record.destination, { refresh: false });
      const matchesReviewedDestination = reviewed.sha === head.sha;
      const now = this.deps.now();
      const landing: ChangeRequestLandingRecord = {
        id: crypto.randomUUID(),
        requestId: record.id,
        requestNumber: record.number,
        revision: revision.number,
        method: 'stage',
        location,
        branch,
        beforeSha: head.sha,
        afterSha: null,
        candidateTreeSha: candidate.treeSha,
        status: 'done',
        completesRequest: false,
        actor: normalizeChangeRequestActor(context.actor),
        message: null,
        error: null,
        detail: { stagedFiles: [] },
        createdAt: now,
        updatedAt: now,
      };
      if (!candidate.changed) {
        await this.deps.repository.insertLanding(landing);
        return { ...landing, matchesReviewedDestination };
      }
      const stagedFiles = (
        await this.deps.reviewStore.git(store, ['diff', '--name-only', '-z', head.sha, candidate.treeSha])
      ).stdout
        .split('\0')
        .filter(Boolean);
      const patch = await this.deps.reviewStore.git(
        store,
        [
          'diff',
          '--binary',
          '--full-index',
          '--find-renames',
          '--no-color',
          '--no-ext-diff',
          head.sha,
          candidate.treeSha,
        ],
        { timeoutMs: TIMEOUT_MS },
      );
      const hostPatch = this.deps.storagePath(
        'change-request-transfers',
        `stage-${crypto.randomBytes(6).toString('hex')}.patch`,
      );
      await fs.mkdir(path.dirname(hostPatch), { recursive: true });
      await fs.writeFile(hostPatch, patch.stdout);
      let runtimePatch = '';
      try {
        runtimePatch = await runtime.receiveFile(hostPatch);
        const currentHead = (await runtime.git(['rev-parse', 'HEAD'])).stdout.trim().toLowerCase();
        if (currentHead !== head.sha) {
          throw new ChangeRequestError(
            `${runtime.label} changed while the change request was being prepared. Try again.`,
            409,
            'checkout_changed',
          );
        }
        const checked = await runtime.git(['apply', '--check', '--index', '--whitespace=nowarn', runtimePatch]);
        if (checked.code !== 0) throw stageConflict(runtime.label, `${checked.stdout}\n${checked.stderr}`, false);
        const applied = await runtime.git(['apply', '--index', '--whitespace=nowarn', runtimePatch]);
        if (applied.code !== 0) throw stageConflict(runtime.label, `${applied.stdout}\n${applied.stderr}`, true);
        const tree = (await runtime.git(['write-tree'])).stdout.trim().toLowerCase();
        if (tree !== candidate.treeSha) {
          throw new ChangeRequestError(
            `The staged result in ${runtime.label} differs from the change request. Inspect the checkout before continuing.`,
            409,
            'checkout_apply_tree_changed',
          );
        }
      } finally {
        if (runtimePatch && runtime.checkout.runtime === 'container') await runtime.removeFile(runtimePatch);
        await fs.rm(hostPatch, { force: true }).catch(() => {});
      }
      landing.detail = { stagedFiles };
      await this.deps.repository.insertLanding(landing);
      return { ...landing, matchesReviewedDestination };
    });
  }

  /** Settles landings left prepared by an interrupted Hub. Never pushes or moves a ref. */
  async recover(): Promise<void> {
    for (const landing of this.deps.repository.listPreparedLandings()) {
      const record = this.deps.repository.get(landing.requestId);
      if (!record) continue;
      try {
        const repositoryId = record.repositoryId;
        const store = await this.deps.reviewStore.open(repositoryId, record.repoRoot);
        if (landing.method === 'merge') {
          await this.deps.operationLock.withLock(originLock(repositoryId), () =>
            this.confirmOrigin(store, landing),
          );
        } else if (landing.method === 'commit' && landing.location.kind === 'checkout') {
          const checkout = landing.location.checkout;
          await this.deps.operationLock.withLock(checkoutLock(checkout), async () => {
            const tip = await this.deps.destinations.branchTip(store, landing.location, landing.branch, {
              refresh: true,
              strict: true,
            });
            if (tip.sha && landing.afterSha && (await this.contains(store, tip.sha, landing.afterSha))) {
              await this.finish(store, landing, landing.afterSha, {});
            } else {
              await this.fail(store, landing, 'The Hub stopped before the commit landed.');
            }
          });
        }
      } catch {
        // The location is unreachable; keep the landing prepared for a later check.
      }
    }
  }

  private async confirmOrigin(store: ReviewStore, landing: ChangeRequestLandingRecord): Promise<void> {
    const tip = await this.deps.reviewStore.fetchOrigin(store, landing.branch);
    await this.deps.repository.recordTracking(store.repositoryId, 'origin', landing.branch, tip, this.deps.now());
    if (tip && landing.afterSha && (await this.contains(store, tip, landing.afterSha))) {
      await this.finish(store, landing, landing.afterSha, {
        changedFiles: landing.beforeSha
          ? await this.changedFiles(store, landing.beforeSha, landing.afterSha)
          : [],
      });
      return;
    }
    await this.fail(
      store,
      landing,
      tip === landing.beforeSha
        ? 'The merge was not pushed.'
        : 'The destination changed before the merge could be confirmed.',
    );
  }

  private async contains(store: ReviewStore, tip: string, commit: string): Promise<boolean> {
    return tip === commit || (await this.deps.reviewStore.isAncestor(store, commit, tip));
  }

  private async candidate(
    store: ReviewStore,
    revision: ChangeRequestRevisionRecord,
    baseSha: string,
    pins?: ReviewPins,
  ): Promise<{ treeSha: string; changed: boolean }> {
    if (pins) {
      if (pins.revision !== revision.number) {
        throw outdated('The change request has a newer revision than the one reviewed.');
      }
      if (pins.destinationSha.toLowerCase() !== baseSha) {
        throw outdated('The destination moved after the review.');
      }
    }
    const candidate = await prepareChangeRequestCandidate(this.deps.runHostCommand, {
      gitRoot: store.path,
      baseSha,
      revisionBaseSha: revision.baseSha,
      snapshotRef: revision.snapshotRef,
      timeoutMs: TIMEOUT_MS,
    });
    if (candidate.status === 'conflicted') {
      throw new ChangeRequestError('The change request conflicts with its destination.', 409, 'merge_conflict', {
        conflictFiles: candidate.conflictFiles,
      });
    }
    if (pins && pins.candidateTreeSha.toLowerCase() !== candidate.candidateTreeSha) {
      throw outdated('The merge result differs from the reviewed candidate.');
    }
    return { treeSha: candidate.candidateTreeSha, changed: candidate.changed };
  }

  private async createCommit(
    store: ReviewStore,
    treeSha: string,
    parentSha: string,
    messageRaw: string,
    identity: { name: string; email: string },
  ): Promise<string> {
    const message = String(messageRaw ?? '').trim();
    if (!message) throw new ChangeRequestError('commit message is required');
    if (message.length > 10_000) throw new ChangeRequestError('commit message is too long');
    const sha = (
      await this.deps.reviewStore.git(store, ['commit-tree', treeSha, '-p', parentSha, '-F', '-'], {
        input: `${message}\n`,
        env: {
          GIT_AUTHOR_NAME: identity.name,
          GIT_AUTHOR_EMAIL: identity.email,
          GIT_COMMITTER_NAME: identity.name,
          GIT_COMMITTER_EMAIL: identity.email,
        },
      })
    ).stdout
      .trim()
      .toLowerCase();
    const parents = (await this.deps.reviewStore.git(store, ['rev-list', '--parents', '-n', '1', sha])).stdout
      .trim()
      .split(/\s+/)
      .slice(1);
    const tree = (await this.deps.reviewStore.git(store, ['rev-parse', `${sha}^{tree}`])).stdout.trim();
    if (parents.length !== 1 || parents[0] !== parentSha || tree !== treeSha) {
      throw new ChangeRequestError('The prepared commit failed verification.', 500, 'landing_verification_failed');
    }
    return sha;
  }

  private async prepare(
    context: LandingContext,
    input: Pick<
      ChangeRequestLanding,
      'method' | 'location' | 'branch' | 'beforeSha' | 'afterSha' | 'candidateTreeSha' | 'completesRequest' | 'message'
    >,
  ): Promise<ChangeRequestLandingRecord> {
    const now = this.deps.now();
    const landing: ChangeRequestLandingRecord = {
      ...input,
      id: crypto.randomUUID(),
      requestId: context.record.id,
      requestNumber: context.record.number,
      revision: context.revision.number,
      status: 'prepared',
      actor: normalizeChangeRequestActor(context.actor),
      error: null,
      detail: {},
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.reviewStore.createRefs(context.store, [
      { ref: reviewRefs.landed(context.record.id, landing.id), sha: input.afterSha! },
      ...(input.beforeSha ? [{ ref: reviewRefs.before(landing.id), sha: input.beforeSha }] : []),
    ]);
    await this.deps.repository.insertLanding(landing);
    return landing;
  }

  private async finish(
    store: ReviewStore,
    landing: ChangeRequestLandingRecord,
    afterSha: string,
    detail: ChangeRequestLanding['detail'],
  ): Promise<void> {
    await this.deps.reviewStore.setRef(store, reviewRefs.after(landing.id), afterSha);
    const now = this.deps.now();
    await this.deps.repository.updateLanding(
      landing.id,
      { status: 'done', afterSha, detail, updatedAt: now },
      landing.completesRequest
        ? (current) =>
            current.status === 'open'
              ? {
                  status: 'merged',
                  mergedBy: landing.actor,
                  mergeCommitSha: afterSha,
                  lastError: null,
                  mergedAt: now,
                  updatedAt: now,
                }
              : {}
        : undefined,
    );
  }

  private async fail(store: ReviewStore, landing: ChangeRequestLandingRecord, error: string): Promise<void> {
    await this.deps.repository.updateLanding(landing.id, {
      status: 'failed',
      error,
      updatedAt: this.deps.now(),
    });
    await this.deps.reviewStore.deleteRefsBestEffort(store, [
      reviewRefs.landed(landing.requestId, landing.id),
      reviewRefs.before(landing.id),
    ]);
  }

  /**
   * The change reached the destination some other way, such as a local commit pushed by hand:
   * record a landing at the destination's tip and complete the request.
   */
  async landedOutside(
    context: LandingContext,
    input: { tipSha: string | null; how: 'detected' | 'marked' },
  ): Promise<ChangeRequestLandingRecord> {
    const now = this.deps.now();
    const landing: ChangeRequestLandingRecord = {
      id: crypto.randomUUID(),
      requestId: context.record.id,
      requestNumber: context.record.number,
      revision: context.revision.number,
      method: context.record.destination.location.kind === 'origin' ? 'merge' : 'commit',
      location: context.record.destination.location,
      branch: context.record.destination.branch,
      beforeSha: input.tipSha,
      afterSha: input.tipSha,
      candidateTreeSha: null,
      status: 'prepared',
      completesRequest: true,
      actor: normalizeChangeRequestActor(context.actor),
      message: null,
      error: null,
      detail: {},
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repository.insertLanding(landing);
    if (input.tipSha) await this.deps.reviewStore.setRef(context.store, reviewRefs.after(landing.id), input.tipSha);
    await this.deps.repository.updateLanding(
      landing.id,
      { status: 'done', detail: { outside: input.how }, updatedAt: now },
      (current) =>
        current.status === 'open'
          ? {
              status: 'merged',
              mergedBy: landing.actor,
              mergeCommitSha: input.tipSha,
              lastError: null,
              mergedAt: now,
              updatedAt: now,
            }
          : {},
    );
    return this.deps.repository.getLanding(landing.id)!;
  }

  /** The destination already has every change: record it and complete the request. */
  private async completeWithoutChange(
    context: LandingContext,
    location: ChangeRequestLocation,
    branch: string,
    tipSha: string,
    completesRequest = true,
  ): Promise<ChangeRequestLandingRecord> {
    const landing = await this.prepare(context, {
      method: location.kind === 'origin' ? 'merge' : 'commit',
      location,
      branch,
      beforeSha: tipSha,
      afterSha: tipSha,
      candidateTreeSha: null,
      completesRequest,
      message: null,
    });
    await this.finish(context.store, landing, tipSha, { changedFiles: [] });
    return this.deps.repository.getLanding(landing.id)!;
  }

  private async changedFiles(store: ReviewStore, from: string, to: string): Promise<string[]> {
    const result = await this.deps.reviewStore.raw(store, ['diff', '--name-only', '-z', from, to]);
    return result.code === 0 ? result.stdout.split('\0').filter(Boolean) : [];
  }

  private async branchPlacement(
    runtime: CheckoutRuntime,
    branch: string,
  ): Promise<{ kind: 'here' } | { kind: 'elsewhere'; path: string } | { kind: 'none' }> {
    const listed = await runtime.git(['worktree', 'list', '--porcelain']);
    const owner = parseWorktreeList(listed.stdout).find((worktree) => worktree.branch === branch);
    if (!owner) return { kind: 'none' };
    const here =
      runtime.checkout.runtime === 'host'
        ? path.resolve(owner.path) === path.resolve(runtime.checkout.path)
        : owner.path === runtime.checkout.path;
    return here ? { kind: 'here' } : { kind: 'elsewhere', path: owner.path };
  }

  private async assertNoOperationInProgress(runtime: CheckoutRuntime): Promise<void> {
    for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD']) {
      const found = await runtime.git(['rev-parse', '--quiet', '--verify', ref]);
      if (found.code === 0) {
        throw new ChangeRequestError(
          `${runtime.label} has a merge, rebase or cherry-pick in progress. Finish or abort it first.`,
          409,
          'checkout_operation_in_progress',
        );
      }
    }
  }

  private async checkoutIdentity(runtime: CheckoutRuntime): Promise<{ name: string; email: string }> {
    const name = (await runtime.git(['config', 'user.name'])).stdout.trim();
    const email = (await runtime.git(['config', 'user.email'])).stdout.trim();
    if (!name || !email) {
      throw new ChangeRequestError(
        `${runtime.label} has no Git identity (user.name and user.email). Set one there first.`,
        409,
        'commit_identity_missing',
      );
    }
    return { name, email };
  }

  private async hostIdentity(store: ReviewStore): Promise<{ name: string; email: string }> {
    const read = async (key: string) =>
      (await this.deps.runHostCommand('git', ['-C', store.repoRoot, 'config', key])).stdout.trim();
    const name = await read('user.name');
    const email = await read('user.email');
    if (!name || !email) {
      throw new ChangeRequestError(
        'The host repository has no Git identity (user.name and user.email).',
        409,
        'commit_identity_missing',
      );
    }
    return { name, email };
  }

  private fastForwardError(output: string): ChangeRequestError {
    if (/would be overwritten|untracked working tree files/i.test(output)) {
      const files = [...output.matchAll(/^\s+(\S.*)$/gm)].map((match) => match[1]!.trim());
      return new ChangeRequestError(
        'Local changes in the checkout touch the same files. Commit or stash them, then try again.',
        409,
        'checkout_conflicts_local_changes',
        { conflictFiles: files },
      );
    }
    if (/not possible to fast-forward|diverging/i.test(output)) return destinationMoved();
    return new ChangeRequestError(output.trim() || 'The checkout could not be updated.', 409, 'git_failed');
  }
}

function destinationMoved(): ChangeRequestError {
  return new ChangeRequestError(
    'The destination branch moved. Review the latest destination and try again.',
    409,
    'destination_moved',
  );
}

function outdated(message: string): ChangeRequestError {
  return new ChangeRequestError(
    `${message} Prepare and review it again before landing.`,
    409,
    'review_candidate_outdated',
  );
}

function stageConflict(label: string, output: string, preflightPassed: boolean): ChangeRequestError {
  const conflictFiles = new Set(changeRequestConflictFiles(output));
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/(?:patch failed|does not apply|already exists in working directory|does not exist in index):?\s*(.+?)(?::\d+)?$/i);
    if (match?.[1]) conflictFiles.add(match[1].trim());
    const error = line.match(/^error:\s+(.+?):\s+(?:already exists|does not match index|patch does not apply)/i);
    if (error?.[1]) conflictFiles.add(error[1].trim());
  }
  return new ChangeRequestError(
    preflightPassed
      ? `${label} changed while the patch was being applied. Inspect it before continuing.`
      : `The change request can't be staged cleanly in ${label}: local changes touch the same files. Nothing was changed.`,
    409,
    preflightPassed ? 'checkout_changed_during_apply' : 'checkout_conflicts_local_changes',
    { conflictFiles: [...conflictFiles].sort((left, right) => left.localeCompare(right)) },
  );
}
