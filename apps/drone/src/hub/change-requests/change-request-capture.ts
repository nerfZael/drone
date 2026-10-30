import { ChangeRequestCheckouts, checkoutId } from './change-request-checkouts';
import { ChangeRequestDestinations } from './change-request-destinations';
import { ChangeRequestError } from './change-request-error';
import type { ChangeRequestRevisionInsert } from './change-request-repository';
import {
  ChangeRequestReviewStore,
  REVIEW_STORE_IDENTITY,
  reviewRefs,
  type ReviewStore,
} from './change-request-review-store';
import type {
  ChangeRequestActor,
  ChangeRequestCheckoutRef,
  ChangeRequestDestination,
  ChangeRequestRevisionOrigin,
} from './change-request-types';

export type ChangeRequestCaptureDependencies = {
  reviewStore: ChangeRequestReviewStore;
  checkouts: ChangeRequestCheckouts;
  destinations: ChangeRequestDestinations;
  now: () => string;
};

export type CapturedSource = { checkout: ChangeRequestCheckoutRef; branch: string; headSha: string };

/**
 * Builds immutable revisions in the review store. A revision is a snapshot
 * commit whose tree is the proposed source tree and whose parent is the merge
 * base with the destination, plus a ref keeping the source's own history.
 */
export class ChangeRequestCapture {
  constructor(private readonly deps: ChangeRequestCaptureDependencies) {}

  /** Copies a clean, committed checkout branch into the store under a temporary ref. */
  async captureSource(
    store: ReviewStore,
    checkout: ChangeRequestCheckoutRef,
  ): Promise<CapturedSource & { tempRef: string }> {
    const runtime = await this.deps.checkouts.open(checkout, store.repoRoot);
    const inspect = async () => {
      const branch = await runtime.git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
      const head = await runtime.git(['rev-parse', '--verify', 'HEAD^{commit}']);
      const status = await runtime.git(['status', '--porcelain', '--untracked-files=all']);
      return {
        branch: branch.code === 0 ? branch.stdout.trim() : '',
        headSha: head.stdout.trim().toLowerCase(),
        dirty: status.code !== 0 || Boolean(status.stdout.trim()),
      };
    };
    const before = await inspect();
    if (!before.branch) {
      throw new ChangeRequestError(
        `${runtime.label} is not on a branch. Check out a branch with the committed work first.`,
        409,
        'source_detached',
      );
    }
    if (before.dirty) {
      throw new ChangeRequestError(
        `Commit the work in ${runtime.label} before creating or updating a change request.`,
        409,
        'source_dirty',
      );
    }
    const shallow = await runtime.git(['rev-parse', '--is-shallow-repository']);
    if (shallow.stdout.trim() === 'true') {
      throw new ChangeRequestError(
        `${runtime.label} is a shallow clone, so its history can't be captured.`,
        409,
        'source_shallow',
      );
    }
    const tempRef = reviewRefs.temporary();
    const imported = await this.deps.reviewStore.fetchFromCheckout(store, runtime, {
      sourceRef: `refs/heads/${before.branch}`,
      targetRef: tempRef,
      prerequisites: await this.deps.reviewStore.knownTips(store, { kind: 'checkout', checkout }),
    });
    const after = await inspect();
    if (
      imported !== before.headSha ||
      after.headSha !== before.headSha ||
      after.branch !== before.branch ||
      after.dirty
    ) {
      await this.deps.reviewStore.deleteRefsBestEffort(store, [tempRef]);
      throw new ChangeRequestError(
        `${runtime.label} changed while it was being captured. Try again.`,
        409,
        'source_changed',
      );
    }
    return { checkout, branch: before.branch, headSha: before.headSha, tempRef };
  }

  /**
   * Builds and stores revision `revisionNumber` for a source head already in
   * the store. Refs are created atomically; the caller persists the row and
   * calls `discard` if that fails.
   */
  async buildRevision(
    store: ReviewStore,
    input: {
      requestId: string;
      revisionNumber: number;
      sourceHeadSha: string;
      destination: ChangeRequestDestination;
      origin: ChangeRequestRevisionOrigin;
      actor: ChangeRequestActor;
      refreshDestination?: boolean;
      /**
       * Diff from this commit instead of the merge base with the destination.
       * A restacked request uses the landed parent's source head, so it still
       * shows only its own changes after the parent was squashed into the destination.
       */
      baseSha?: string;
    },
  ): Promise<ChangeRequestRevisionInsert> {
    const tip = await this.deps.destinations.tip(store, input.destination, {
      refresh: input.refreshDestination !== false,
    });
    if (!tip.sha) {
      throw new ChangeRequestError(
        input.destination.createFrom
          ? `Neither ${input.destination.branch} nor ${input.destination.createFrom} exists at the destination.`
          : `The destination branch ${input.destination.branch} doesn't exist. Pass createFrom to create it when landing.`,
        409,
        'destination_missing',
      );
    }
    const base = input.baseSha
      ? { code: 0, stdout: input.baseSha }
      : await this.deps.reviewStore.raw(store, ['merge-base', tip.sha, input.sourceHeadSha]);
    const baseSha = base.stdout.trim().toLowerCase();
    if (base.code !== 0 || !baseSha) {
      throw new ChangeRequestError(
        'The source and the destination share no history.',
        409,
        'no_common_history',
      );
    }
    const snapshotSha = await this.snapshotCommit(
      store,
      `${input.sourceHeadSha}^{tree}`,
      baseSha,
      `DroneHub change request revision ${input.revisionNumber}`,
    );
    await this.assertChanged(store, baseSha, snapshotSha);
    await this.assertNoLfsChanges(store, baseSha, snapshotSha);
    const sourceRef = reviewRefs.source(input.requestId, input.revisionNumber);
    const snapshotRef = reviewRefs.revision(input.requestId, input.revisionNumber);
    await this.deps.reviewStore.createRefs(store, [
      { ref: sourceRef, sha: input.sourceHeadSha },
      { ref: snapshotRef, sha: snapshotSha },
    ]);
    return {
      number: input.revisionNumber,
      origin: input.origin,
      sourceHeadSha: input.sourceHeadSha,
      destinationBranch: input.destination.branch,
      destinationSha: tip.sha,
      baseSha,
      snapshotSha,
      snapshotRef,
      sourceRef,
      createdBy: input.actor,
      createdAt: this.deps.now(),
    };
  }

  /**
   * A revision that undoes a landed squash commit: its tree is the commit's
   * parent tree and its base is the commit, so landing it reverses exactly
   * that change on top of whatever came later.
   */
  async buildRevert(
    store: ReviewStore,
    input: {
      requestId: string;
      landedSha: string;
      destination: ChangeRequestDestination;
      revertsRequest: number;
      actor: ChangeRequestActor;
    },
  ): Promise<ChangeRequestRevisionInsert> {
    const tip = await this.deps.destinations.tip(store, input.destination, { refresh: true });
    const snapshotSha = await this.snapshotCommit(
      store,
      `${input.landedSha}^^{tree}`,
      input.landedSha,
      `DroneHub revert of change request #${input.revertsRequest}`,
    );
    const sourceRef = reviewRefs.source(input.requestId, 1);
    const snapshotRef = reviewRefs.revision(input.requestId, 1);
    await this.deps.reviewStore.createRefs(store, [
      { ref: sourceRef, sha: snapshotSha },
      { ref: snapshotRef, sha: snapshotSha },
    ]);
    return {
      number: 1,
      origin: { kind: 'revert', revertsRequest: input.revertsRequest },
      sourceHeadSha: snapshotSha,
      destinationBranch: input.destination.branch,
      destinationSha: tip.sha ?? input.landedSha,
      baseSha: input.landedSha,
      snapshotSha,
      snapshotRef,
      sourceRef,
      createdBy: input.actor,
      createdAt: this.deps.now(),
    };
  }

  async discard(store: ReviewStore, revision: Pick<ChangeRequestRevisionInsert, 'sourceRef' | 'snapshotRef'>): Promise<void> {
    await this.deps.reviewStore.deleteRefsBestEffort(store, [revision.sourceRef, revision.snapshotRef]);
  }

  sourceLabel(source: CapturedSource): string {
    return `${source.branch} @ ${checkoutId(source.checkout)}`;
  }

  private async snapshotCommit(store: ReviewStore, tree: string, parent: string, message: string): Promise<string> {
    return (
      await this.deps.reviewStore.git(store, ['commit-tree', tree, '-p', parent, '-m', message], {
        env: REVIEW_STORE_IDENTITY,
      })
    ).stdout
      .trim()
      .toLowerCase();
  }

  private async assertChanged(store: ReviewStore, baseSha: string, snapshotSha: string): Promise<void> {
    const result = await this.deps.reviewStore.raw(store, ['diff', '--quiet', baseSha, snapshotSha]);
    if (result.code === 0) {
      throw new ChangeRequestError('There are no committed changes to request.', 409, 'no_changes');
    }
    if (result.code !== 1) {
      throw new ChangeRequestError(result.stderr || 'Unable to compare the snapshot.', 500, 'git_failed');
    }
  }

  private async assertNoLfsChanges(store: ReviewStore, baseSha: string, snapshotSha: string): Promise<void> {
    const changed = await this.deps.reviewStore.raw(store, [
      'diff',
      '--name-only',
      '-z',
      '--diff-filter=AM',
      baseSha,
      snapshotSha,
    ]);
    const files = changed.stdout.split('\0').filter(Boolean);
    if (files.length === 0) return;
    const attributes = await this.deps.reviewStore.raw(store, [
      'check-attr',
      `--source=${snapshotSha}`,
      '-z',
      'filter',
      '--',
      ...files.slice(0, 2_000),
    ]);
    if (attributes.code !== 0) return;
    const fields = attributes.stdout.split('\0');
    for (let index = 0; index + 2 < fields.length; index += 3) {
      if (fields[index + 2] === 'lfs') {
        throw new ChangeRequestError(
          `Change requests don't support Git LFS files yet (${fields[index]}).`,
          409,
          'lfs_unsupported',
        );
      }
    }
  }
}
