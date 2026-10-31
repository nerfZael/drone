import { ChangeRequestCheckouts, locationKey } from './change-request-checkouts';
import { ChangeRequestError } from './change-request-error';
import type { ChangeRequestRepository } from './change-request-repository';
import { ChangeRequestReviewStore, reviewRefs, type ReviewStore } from './change-request-review-store';
import type { ChangeRequestDestination, ChangeRequestLocation } from './change-request-types';

export type DestinationTip = {
  /** Tip to build on: the destination branch, or createFrom when the branch doesn't exist yet. */
  sha: string | null;
  exists: boolean;
  /** When the tip was last read from its location. */
  asOf: string | null;
  /** True when this read reached the location; false when it fell back to the last known tip. */
  fresh: boolean;
};

export type ChangeRequestDestinationDependencies = {
  repository: ChangeRequestRepository;
  reviewStore: ChangeRequestReviewStore;
  checkouts: ChangeRequestCheckouts;
  now: () => string;
};

/**
 * Reads destination branches into the review store's tracking refs. Every
 * checkout is treated like a remote: origin through `git fetch`, a checkout
 * through a bundle that carries only new commits.
 */
export class ChangeRequestDestinations {
  constructor(private readonly deps: ChangeRequestDestinationDependencies) {}

  /**
   * Resolves the destination tip. `refresh` reads the location; `strict`
   * makes an unreachable location an error instead of a fallback to the last
   * known tip.
   */
  async tip(
    store: ReviewStore,
    destination: ChangeRequestDestination,
    options: { refresh: boolean; strict?: boolean },
  ): Promise<DestinationTip> {
    const branch = await this.branchTip(store, destination.location, destination.branch, options);
    if (branch.sha || !destination.createFrom) return { ...branch, exists: Boolean(branch.sha) };
    const base = await this.branchTip(store, destination.location, destination.createFrom, options);
    if (!base.sha && options.strict) {
      throw new ChangeRequestError(
        `Neither ${destination.branch} nor ${destination.createFrom} exists at the destination.`,
        409,
        'destination_missing',
      );
    }
    return { ...base, exists: false };
  }

  async branchTip(
    store: ReviewStore,
    location: ChangeRequestLocation,
    branch: string,
    options: { refresh: boolean; strict?: boolean },
  ): Promise<Omit<DestinationTip, 'exists'>> {
    const trackRef = reviewRefs.track(location, branch);
    const key = locationKey(location);
    if (options.refresh) {
      try {
        const sha =
          location.kind === 'origin'
            ? await this.deps.reviewStore.fetchOrigin(store, branch)
            : await this.fetchCheckoutBranch(store, location, branch, trackRef);
        const fetchedAt = this.deps.now();
        await this.deps.repository.recordTracking(store.repositoryId, key, branch, sha, fetchedAt);
        return { sha, asOf: fetchedAt, fresh: true };
      } catch (error) {
        if (options.strict) throw error;
        if (!(error instanceof ChangeRequestError)) throw error;
      }
    }
    const tracked = this.deps.repository.tracking(store.repositoryId, key, branch);
    const sha = await this.deps.reviewStore.resolve(store, trackRef);
    return { sha, asOf: tracked?.fetchedAt ?? null, fresh: false };
  }

  /**
   * Remembers a branch tip read some other way, such as a captured source head, so later reads
   * that don't fetch never report an older one.
   */
  async rememberTip(store: ReviewStore, location: ChangeRequestLocation, branch: string, sha: string): Promise<void> {
    const result = await this.deps.reviewStore.raw(store, ['update-ref', reviewRefs.track(location, branch), sha]);
    if (result.code !== 0) return;
    await this.deps.repository.recordTracking(store.repositoryId, locationKey(location), branch, sha, this.deps.now());
  }

  private async fetchCheckoutBranch(
    store: ReviewStore,
    location: Extract<ChangeRequestLocation, { kind: 'checkout' }>,
    branch: string,
    trackRef: string,
  ): Promise<string | null> {
    const runtime = await this.deps.checkouts.open(location.checkout, store.repoRoot);
    const sha = await this.deps.reviewStore.fetchFromCheckout(store, runtime, {
      sourceRef: `refs/heads/${branch}`,
      targetRef: trackRef,
      prerequisites: await this.deps.reviewStore.knownTips(store, location),
    });
    if (!sha) await this.deps.reviewStore.deleteRefsBestEffort(store, [trackRef]);
    return sha;
  }
}
