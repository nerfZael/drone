import crypto from 'node:crypto';
import path from 'node:path';

import { guessImageMimeType, guessVideoMimeType } from '../filesystem-media';
import { reportIssueMentions } from '../issues/issue-hooks';

import {
  ChangeRequestAgentCheckouts,
  type ChangeRequestAgentCheckout,
} from './agents/change-request-agent-checkout';
import { ChangeRequestCapture } from './change-request-capture';
import { ChangeRequestComments } from './change-request-comments';
import {
  ChangeRequestCheckouts,
  checkoutId,
  parseCheckoutId,
  parseLocation,
  sameLocation,
  type ChangeRequestCheckoutDependencies,
} from './change-request-checkouts';
import { ChangeRequestDestinations } from './change-request-destinations';
import { ChangeRequestError } from './change-request-error';
import { normalizeChangeRequestBranch, type RunHostCommand } from './change-request-git';
import {
  ChangeRequestLandingService,
  originLock,
  type ReviewPins,
} from './change-request-landing-service';
import { ChangeRequestLifecycle, normalizeChangeRequestActor } from './change-request-lifecycle';
import { ChangeRequestOperationLock } from './change-request-operation-lock';
import { ChangeRequestPolicy, githubRepositoryFromUrl } from './change-request-policy';
import type {
  ChangeRequestLandingRecord,
  ChangeRequestRepository,
  ChangeRequestRevisionInsert,
} from './change-request-repository';
import { ChangeRequestReviewStore, type ReviewStore } from './change-request-review-store';
import {
  ChangeRequestReviewWorkspaceService,
  type ChangeRequestReviewWorkspace,
} from './change-request-review-workspace';
import type {
  ChangeRequestActivity,
  ChangeRequestActor,
  ChangeRequestChanges,
  ChangeRequestCheckoutRef,
  ChangeRequestCheckoutView,
  ChangeRequestCommentInput,
  ChangeRequestCommentVersion,
  ChangeRequestCreateInput,
  ChangeRequestDestination,
  ChangeRequestFileChange,
  ChangeRequestLanding,
  ChangeRequestLandingOption,
  ChangeRequestLineStats,
  ChangeRequestPolicyView,
  ChangeRequestRecord,
  ChangeRequestRevisionRecord,
  ChangeRequestRevisionView,
  ChangeRequestSourceCommit,
  ChangeRequestStatus,
  ChangeRequestThreadView,
  ChangeRequestUpdateInput,
  ChangeRequestView,
} from './change-request-types';
import { prepareChangeRequestCandidate } from './prepare-change-request-candidate';

export { ChangeRequestError } from './change-request-error';

const MAX_REVISION_MEDIA_BYTES = 200 * 1024 * 1024;
const UPSTREAM_CACHE_MS = 5 * 60_000;
/** Who revisions caused by the stack are attributed to. */
const STACK_ACTOR: ChangeRequestActor = { kind: 'system', id: null, label: 'DroneHub' };
const MEDIA_CACHE_BYTES = 256 * 1024 * 1024;

export type ChangeRequestServiceDependencies = ChangeRequestCheckoutDependencies & {
    repository: ChangeRequestRepository;
    runHostCommand: RunHostCommand;
    now: () => string;
    operationLock?: ChangeRequestOperationLock;
    lifecycle?: ChangeRequestLifecycle;
    githubApi?: (apiPath: string) => Promise<any>;
    /** Whether an agent chat may read or write the workspace holding a checkout. */
    canChatAccessCheckout?: (
      chat: { droneId: string; chatName: string },
      checkout: ChangeRequestCheckoutRef,
      access: 'read' | 'write',
    ) => Promise<boolean>;
    /** Starts a stopped drone and waits until commands can run in it. */
    startDrone?: (droneId: string) => Promise<void>;
    log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
    githubMirrorLifecycle?: {
      syncAfterNativeUpdate: (record: ChangeRequestRecord) => Promise<void>;
      closeAfterNativeCompletion: (record: ChangeRequestRecord) => Promise<void>;
      refreshAfterNativeAssessment: (record: ChangeRequestRecord) => Promise<void>;
    };
  };

export type ChangeRequestLandInput = {
  method: 'merge' | 'commit' | 'stage';
  /** Checkout id; required for stage, and for commit when the destination isn't a checkout. */
  checkout?: string;
  /** Branch to commit to; defaults to the destination branch. */
  branch?: string;
  message?: string;
  pins?: ReviewPins;
  actor: ChangeRequestActor;
  /** The calling agent chat; its workspace access decides where it may commit or stage. */
  chat?: { droneId: string; chatName: string };
  /** User only: start a stopped destination drone first. */
  startDrone?: boolean;
};

type PolicyScope = { droneId?: unknown; repoPath?: unknown };

const MAX_TITLE_LENGTH = 240;
const MAX_DESCRIPTION_LENGTH = 20_000;
const ASSESSMENT_CONCURRENCY = 4;
const ASSESSMENT_CACHE_LIMIT = 2_000;

function requiredText(value: unknown, label: string, maxLength: number): string {
  const text = String(value ?? '').trim();
  if (!text) throw new ChangeRequestError(`${label} is required`);
  if (text.length > maxLength) throw new ChangeRequestError(`${label} is too long`);
  return text;
}

function optionalText(value: unknown, maxLength: number): string {
  const text = String(value ?? '').trim();
  if (text.length > maxLength) throw new ChangeRequestError('description is too long');
  return text;
}

function statusType(statusCharRaw: string): ChangeRequestFileChange['statusType'] {
  const statusChar = statusCharRaw.slice(0, 1).toUpperCase();
  if (statusChar === 'A') return 'added';
  if (statusChar === 'M') return 'modified';
  if (statusChar === 'D') return 'deleted';
  if (statusChar === 'R') return 'renamed';
  if (statusChar === 'C') return 'copied';
  if (statusChar === 'T') return 'type-changed';
  return 'unknown';
}

export class ChangeRequestService {
  readonly checkouts: ChangeRequestCheckouts;
  readonly reviewStore: ChangeRequestReviewStore;
  readonly policy: ChangeRequestPolicy;
  private readonly operationLock: ChangeRequestOperationLock;
  private readonly lifecycle: ChangeRequestLifecycle;
  private readonly destinations: ChangeRequestDestinations;
  private readonly capture: ChangeRequestCapture;
  private readonly landing: ChangeRequestLandingService;
  private readonly reviewWorkspaceService: ChangeRequestReviewWorkspaceService;
  private readonly agentCheckouts: ChangeRequestAgentCheckouts;
  private readonly comments: ChangeRequestComments;
  private readonly assessmentCache = new Map<string, ChangeRequestDestinationAssessment>();
  // Requests whose "already in the destination" check is running, so views don't start it twice.
  private readonly landedChecks = new Set<string>();
  /** Follow branch: the new tip each followed request saw, and since when, to wait out a burst of commits. */
  private readonly followSeen = new Map<string, { sha: string; since: number }>();
  private readonly lineStatsCache = new Map<string, ChangeRequestLineStats | null>();
  private readonly mediaCache = new Map<string, Buffer>();
  private readonly upstreamCache = new Map<string, { tracks: boolean; at: number }>();

  constructor(private readonly deps: ChangeRequestServiceDependencies) {
    this.operationLock = deps.operationLock ?? new ChangeRequestOperationLock();
    this.checkouts = new ChangeRequestCheckouts(deps);
    this.reviewStore = new ChangeRequestReviewStore({ ...deps, operationLock: this.operationLock });
    this.destinations = new ChangeRequestDestinations({
      repository: deps.repository,
      reviewStore: this.reviewStore,
      checkouts: this.checkouts,
      now: deps.now,
    });
    this.policy = new ChangeRequestPolicy(deps);
    this.capture = new ChangeRequestCapture({
      reviewStore: this.reviewStore,
      checkouts: this.checkouts,
      destinations: this.destinations,
      now: deps.now,
    });
    this.landing = new ChangeRequestLandingService({
      repository: deps.repository,
      reviewStore: this.reviewStore,
      checkouts: this.checkouts,
      destinations: this.destinations,
      policy: this.policy,
      operationLock: this.operationLock,
      runHostCommand: deps.runHostCommand,
      storagePath: deps.storagePath,
      now: deps.now,
    });
    this.reviewWorkspaceService = new ChangeRequestReviewWorkspaceService({
      ...deps,
      checkouts: this.checkouts,
      reviewStore: this.reviewStore,
      destinations: this.destinations,
      storeFor: (record) => this.storeFor(record),
      buildRevision: (store, input) => this.capture.buildRevision(store, input),
    });
    this.agentCheckouts = new ChangeRequestAgentCheckouts({
      runHostCommand: deps.runHostCommand,
      checkouts: this.checkouts,
      reviewStore: this.reviewStore,
      destinations: this.destinations,
      storeFor: (record) => this.storeFor(record),
    });
    this.lifecycle = deps.lifecycle ?? new ChangeRequestLifecycle({ repository: deps.repository, now: deps.now });
    this.comments = new ChangeRequestComments({
      repository: deps.repository,
      reviewStore: this.reviewStore,
      now: deps.now,
    });
  }

  async create(input: ChangeRequestCreateInput): Promise<ChangeRequestView> {
    const title = requiredText(input.title, 'title', MAX_TITLE_LENGTH);
    const description = optionalText(input.description, MAX_DESCRIPTION_LENGTH);
    const chatName = String(input.chatName ?? '').trim() || 'default';
    // The new request records its chat's id, which only the full drone entry carries.
    const { root, drone, droneId } = await this.checkouts.repositoryRootForDrone(input.droneRef, { withChats: true });
    const store = await this.storeForRoot(root);
    const sourceCheckout = input.source
      ? parseCheckoutId(input.source)
      : await this.checkouts.defaultCheckoutForChat(droneId, chatName);
    // An agent may only capture a checkout it can read; its own is the default.
    if (input.source && input.actor.kind === 'chat') {
      await this.assertChatAccess({ droneId, chatName }, sourceCheckout, 'read');
    }
    const destination = await this.validDestination(store, {
      branch: input.destinationBranch || normalizeChangeRequestBranch(drone?.repo?.baseRef),
      location: input.destinationLocation,
      createFrom: input.createFrom,
    });
    const id = crypto.randomUUID();
    const actor = normalizeChangeRequestActor(input.actor);
    const source = await this.capture.captureSource(store, sourceCheckout);
    let revision: ChangeRequestRevisionInsert | null = null;
    try {
      revision = await this.capture.buildRevision(store, {
        requestId: id,
        revisionNumber: 1,
        sourceHeadSha: source.headSha,
        destination,
        origin: { kind: 'checkout', checkout: source.checkout, branch: source.branch },
        actor,
      });
      const now = this.deps.now();
      const chat = drone?.chats?.[chatName];
      const created = await this.deps.repository.insert(
        {
          id,
          status: 'open',
          repositoryId: store.repositoryId,
          repoRoot: store.repoRoot,
          droneId,
          droneName: String(drone?.name ?? droneId),
          chatId: input.chatId ?? (typeof chat?.id === 'string' ? chat.id : null),
          chatName,
          source: { checkout: source.checkout, branch: source.branch },
          destination,
          destinationBranch: destination.branch,
          revision: 1,
          title,
          description,
          createdBy: actor,
          mergedBy: null,
          mergeCommitSha: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
          mergedAt: null,
          closedAt: null,
          githubMirror: null,
        },
        revision,
      );
      await this.rememberSourceTip(store, created, source.headSha);
      reportIssueMentions(`${created.title}\n${created.description}`, {
        sourceKind: 'change-request',
        sourceId: created.id,
        sourceLabel: `#${created.number} ${created.title}`,
        source: { number: created.number, droneId: created.droneId },
      });
      return await this.view(created);
    } catch (error) {
      if (revision) await this.capture.discard(store, revision);
      throw error;
    } finally {
      await this.reviewStore.deleteRefsBestEffort(store, [source.tempRef]);
    }
  }

  /** A captured source head is the branch's latest known tip; reads after it must not see an older one. */
  private async rememberSourceTip(store: ReviewStore, record: ChangeRequestRecord, headSha: string): Promise<void> {
    if (!record.source) return;
    await this.destinations
      .rememberTip(store, { kind: 'checkout', checkout: record.source.checkout }, record.source.branch, headSha)
      .catch(() => {});
  }

  async get(requestNumberRaw: unknown, options: { refresh?: boolean } = {}): Promise<ChangeRequestView> {
    return await this.view(this.requiredRecord(requestNumberRaw), options);
  }

  /** A request, only when it belongs to the repository of the given drone. */
  async getForDrone(
    numberRaw: unknown,
    droneIdRaw: unknown,
    options: { refresh?: boolean } = {},
  ): Promise<ChangeRequestView> {
    const number = Number(numberRaw);
    if (!Number.isSafeInteger(number) || number <= 0) {
      throw new ChangeRequestError('change request number must be a positive integer');
    }
    const { repositoryId } = await this.repositoryForDrone(droneIdRaw);
    const record = this.deps.repository.getByNumber(number);
    if (!record || record.repositoryId !== repositoryId) {
      throw new ChangeRequestError(`unknown change request: #${number}`, 404, 'not_found');
    }
    return await this.view(record, options);
  }

  async repositoryForDrone(droneIdRaw: unknown): Promise<{ repositoryId: string; repoRoot: string }> {
    const droneId = String(droneIdRaw ?? '').trim();
    if (!droneId) throw new ChangeRequestError('droneId is required');
    const { root } = await this.checkouts.repositoryRootForDrone(droneId);
    return { repositoryId: await this.deps.repository.repositoryId(root), repoRoot: root };
  }

  async list(
    filters: { droneId?: string; chatName?: string; status?: ChangeRequestStatus } = {},
  ): Promise<ChangeRequestView[]> {
    const repositoryId = filters.droneId
      ? (await this.repositoryForDrone(filters.droneId)).repositoryId
      : undefined;
    const records = this.deps.repository.list({
      repositoryId,
      chatName: filters.chatName,
      status: filters.status,
    });
    return await mapWithConcurrency(records, ASSESSMENT_CONCURRENCY, (record) => this.view(record));
  }

  /** Every request as stored, newest first, without assessing any: for views that list many (Topics). */
  listRecords(filters: { status?: ChangeRequestStatus } = {}): ChangeRequestRecord[] {
    return this.deps.repository.list({ status: filters.status });
  }

  /** How many requests of the drone's repository have a status, without assessing any; cheap enough to poll. */
  async countForDrone(droneId: string, status: ChangeRequestStatus): Promise<number> {
    const { root } = await this.checkouts.repositoryRootForDrone(droneId);
    const repositoryId = this.deps.repository.knownRepositoryId(root);
    return repositoryId ? this.deps.repository.list({ repositoryId, status }).length : 0;
  }

  async checkoutsForDrone(droneId: unknown): Promise<ChangeRequestCheckoutView[]> {
    const { repoRoot } = await this.repositoryForDrone(droneId);
    return await this.checkouts.list(repoRoot);
  }

  async revisions(requestNumberRaw: unknown): Promise<ChangeRequestRevisionView[]> {
    const record = this.requiredRecord(requestNumberRaw);
    const store = await this.storeFor(record);
    return await Promise.all(
      this.deps.repository.listRevisions(record.id).map((revision) => this.revisionView(store, revision)),
    );
  }

  async refreshAssessment(requestNumberRaw: unknown): Promise<ChangeRequestView> {
    const id = this.requiredRecord(requestNumberRaw).id;
    return await this.withLock(id, async () => {
      const view = await this.view(this.requiredRecord(id), { refresh: true });
      await this.deps.githubMirrorLifecycle?.refreshAfterNativeAssessment(this.requiredRecord(id));
      await this.deps.repository.emitEvent(id, 'change_request.updated', this.deps.now());
      return { ...view, ...(await this.view(this.requiredRecord(id))) };
    });
  }

  async update(requestNumberRaw: unknown, input: ChangeRequestUpdateInput): Promise<ChangeRequestView> {
    const id = this.requiredRecord(requestNumberRaw).id;
    return await this.withLock(id, async () => {
      const current = this.requiredOpenRecord(id);
      const store = await this.storeFor(current);
      const destinationChanged =
        input.destinationBranch !== undefined ||
        input.destinationLocation !== undefined ||
        input.createFrom !== undefined;
      const destination = destinationChanged
        ? await this.validDestination(store, {
            branch: input.destinationBranch ?? current.destination.branch,
            location:
              input.destinationLocation ??
              (current.destination.location.kind === 'origin'
                ? 'origin'
                : checkoutId(current.destination.location.checkout)),
            createFrom:
              input.createFrom === undefined ? current.destination.createFrom : input.createFrom,
          })
        : current.destination;
      const retargeted = destinationChanged && !sameDestination(destination, current.destination);
      if (
        retargeted &&
        destination.location.kind !== 'origin' &&
        current.githubMirror?.state === 'open'
      ) {
        throw new ChangeRequestError(
          'This change request has an open pull request, which needs an origin branch. Close the pull request before moving the destination into a checkout.',
          409,
          'pull_request_open',
        );
      }
      const actor = normalizeChangeRequestActor(input.actor ?? current.createdBy);
      let revision: ChangeRequestRevisionInsert | null = null;
      let tempRef: string | null = null;
      let capturedHead: string | null = null;
      try {
        if (input.refreshSnapshot === true) {
          if (!current.source) {
            throw new ChangeRequestError(
              'This change request has no source checkout to refresh from.',
              409,
              'source_missing',
            );
          }
          const source = await this.capture.captureSource(store, current.source.checkout);
          tempRef = source.tempRef;
          capturedHead = source.headSha;
          if (source.branch !== current.source.branch) {
            throw new ChangeRequestError(
              `The source checkout switched from ${current.source.branch} to ${source.branch}. Switch back or open a new change request.`,
              409,
              'source_switched',
            );
          }
          // Nothing new on the source: the same head would make the same revision again.
          const unchanged = !retargeted && source.headSha === this.currentRevision(current).sourceHeadSha;
          if (!unchanged) revision = await this.capture.buildRevision(store, {
            requestId: id,
            revisionNumber: current.revision + 1,
            sourceHeadSha: source.headSha,
            destination,
            origin: { kind: 'checkout', checkout: source.checkout, branch: source.branch },
            actor,
          });
        } else if (retargeted) {
          const previous = this.currentRevision(current);
          revision = await this.capture.buildRevision(store, {
            requestId: id,
            revisionNumber: current.revision + 1,
            sourceHeadSha: previous.sourceHeadSha,
            destination,
            origin: { kind: 'retarget', fromRevision: previous.number },
            actor,
          });
        }
        const patch = {
          destination,
          ...(revision ? { revision: revision.number } : {}),
          ...(input.title === undefined ? {} : { title: requiredText(input.title, 'title', MAX_TITLE_LENGTH) }),
          ...(input.description === undefined
            ? {}
            : { description: optionalText(input.description, MAX_DESCRIPTION_LENGTH) }),
          lastError: null,
          updatedAt: this.deps.now(),
        };
        const updated = revision
          ? await this.deps.repository.updateWithRevision(id, patch, revision)
          : await this.deps.repository.update(id, patch);
        await this.recordEdit(current, updated, actor);
        if (capturedHead) await this.rememberSourceTip(store, updated, capturedHead);
        await this.deps.githubMirrorLifecycle?.syncAfterNativeUpdate(updated);
        return await this.view(this.requiredRecord(id));
      } catch (error) {
        if (revision) await this.capture.discard(store, revision);
        throw error;
      } finally {
        if (tempRef) await this.reviewStore.deleteRefsBestEffort(store, [tempRef]);
      }
    });
  }

  /** An edit's title, description and destination changes, for the request's timeline. Revisions record themselves. */
  private async recordEdit(
    before: ChangeRequestRecord,
    after: ChangeRequestRecord,
    actor: ChangeRequestActor,
  ): Promise<void> {
    const destinationLabel = (record: ChangeRequestRecord) =>
      `${record.destination.branch} @ ${
        record.destination.location.kind === 'origin' ? 'origin' : checkoutId(record.destination.location.checkout)
      }`;
    const changes: ChangeRequestActivity['changes'] = {
      ...(before.title !== after.title ? { title: { from: before.title, to: after.title } } : {}),
      ...(before.description !== after.description ? { description: true } : {}),
      ...(!sameDestination(before.destination, after.destination)
        ? { destination: { from: destinationLabel(before), to: destinationLabel(after) } }
        : {}),
    };
    if (Object.keys(changes).length === 0) return;
    if (changes.title || changes.description) {
      reportIssueMentions(`${after.title}\n${after.description}`, {
        sourceKind: 'change-request',
        sourceId: after.id,
        sourceLabel: `#${after.number} ${after.title}`,
        source: { number: after.number, droneId: after.droneId },
      });
    }
    await this.deps.repository.insertActivity(after.id, {
      id: crypto.randomUUID(),
      requestNumber: after.number,
      kind: 'edited',
      actor,
      changes,
      createdAt: this.deps.now(),
    });
  }

  /** Turns Follow branch on or off; turning it on clears a pause. */
  async setFollowSource(requestNumberRaw: unknown, enabled: boolean, actorRaw?: ChangeRequestActor): Promise<ChangeRequestView> {
    const record = this.requiredOpenRecord(this.requiredRecord(requestNumberRaw).id);
    if (enabled && !record.source) {
      throw new ChangeRequestError('This change request has no source branch to follow.', 409, 'source_missing');
    }
    const before = this.deps.repository.followSource(record.id);
    await this.deps.repository.setFollowSource(record.id, { enabled, pausedReason: null, pausedAtSha: null }, this.deps.now());
    if (before.enabled !== enabled) {
      await this.deps.repository.insertActivity(record.id, {
        id: crypto.randomUUID(),
        requestNumber: record.number,
        kind: 'edited',
        actor: actorRaw ? normalizeChangeRequestActor(actorRaw) : null,
        changes: { followSource: enabled },
        createdAt: this.deps.now(),
      });
    }
    await this.deps.repository.emitEvent(record.id, 'change_request.updated', this.deps.now());
    return await this.view(this.requiredRecord(record.id));
  }

  /**
   * One pass of Follow branch: each followed request whose source branch has new commits, quiet
   * for at least settleMs, gets them as a revision. Bursts of commits become one revision; a
   * request that can't follow pauses with the reason until its branch moves again.
   */
  async followSources(settleMs: number): Promise<void> {
    for (const id of this.deps.repository.listFollowedRequestIds()) {
      const record = this.deps.repository.get(id);
      if (!record || record.status !== 'open') continue;
      const follow = this.deps.repository.followSource(id);
      const store = await this.storeFor(record).catch(() => null);
      if (!store) continue;
      const source = await this.sourceState(store, record, true).catch(() => null);
      if (!source?.ahead || !source.tipSha) {
        this.followSeen.delete(id);
        continue;
      }
      if (follow.pausedReason && follow.pausedAtSha === source.tipSha) continue;
      const seen = this.followSeen.get(id);
      if (!seen || seen.sha !== source.tipSha) {
        this.followSeen.set(id, { sha: source.tipSha, since: Date.now() });
        continue;
      }
      if (Date.now() - seen.since < settleMs) continue;
      this.followSeen.delete(id);
      try {
        await this.update(record.number, { refreshSnapshot: true, actor: FOLLOW_SOURCE_ACTOR });
        if (follow.pausedReason) {
          await this.deps.repository.setFollowSource(id, { enabled: true, pausedReason: null, pausedAtSha: null }, this.deps.now());
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await this.deps.repository.setFollowSource(id, { enabled: true, pausedReason: reason, pausedAtSha: source.tipSha }, this.deps.now());
        await this.deps.repository.emitEvent(id, 'change_request.updated', this.deps.now()).catch(() => {});
      }
    }
  }

  /**
   * Reads each open request's origin destination again, once per branch, and completes the requests
   * whose change is already there: landed without DroneHub, like a local commit pushed by hand.
   */
  async checkDestinationsLanded(): Promise<void> {
    const fetched = new Set<string>();
    for (const record of this.deps.repository.list({ status: 'open' })) {
      if (record.destination.location.kind !== 'origin') continue;
      try {
        const revision = this.currentRevision(record);
        const store = await this.storeFor(record);
        const key = `${record.repositoryId}\u0000${record.destination.branch}`;
        const tip = await this.destinations.tip(store, record.destination, { refresh: !fetched.has(key) });
        fetched.add(key);
        if (!tip.sha) continue;
        const assessment = await this.assess(store, revision, tip.sha);
        if (!this.alreadyLanded(assessment, revision, tip.sha, await this.lineStats(store, revision))) continue;
        await this.completeOutside(record.id, 'detected', LANDED_OUTSIDE_ACTOR);
      } catch (error) {
        this.deps.log?.('warn', 'change request destination check failed', {
          requestNumber: record.number,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** Edits and closes, oldest first; revisions, landings and comments have their own lists. */
  activity(requestNumberRaw: unknown): ChangeRequestActivity[] {
    return this.deps.repository.listActivity(this.requiredRecord(requestNumberRaw).id);
  }

  async close(requestNumberRaw: unknown, actorRaw?: ChangeRequestActor): Promise<ChangeRequestView> {
    const id = this.requiredRecord(requestNumberRaw).id;
    return await this.withLock(id, async () => {
      const closed = await this.lifecycle.completeClose(this.requiredOpenRecord(id));
      await this.deps.repository.insertActivity(id, {
        id: crypto.randomUUID(),
        requestNumber: closed.number,
        kind: 'closed',
        actor: actorRaw ? normalizeChangeRequestActor(actorRaw) : null,
        changes: {},
        createdAt: this.deps.now(),
      });
      await this.deps.githubMirrorLifecycle?.closeAfterNativeCompletion(closed);
      return await this.view(this.requiredRecord(id));
    });
  }

  async land(
    requestNumberRaw: unknown,
    input: ChangeRequestLandInput,
  ): Promise<{ request: ChangeRequestView; landing: ChangeRequestLanding; matchesReviewedDestination?: boolean }> {
    const id = this.requiredRecord(requestNumberRaw).id;
    let landed: ChangeRequestLandingRecord | null = null;
    const result = await this.withLock(id, async () => {
      const record = this.requiredOpenRecord(id);
      const revision = this.currentRevision(record);
      const store = await this.storeFor(record);
      const actor = normalizeChangeRequestActor(input.actor);
      const message = String(input.message ?? '').trim() || `${record.title} (CR #${record.number})`;
      const assertMayWrite = async (checkout: ChangeRequestCheckoutRef) => {
        if (actor.kind !== 'chat') return;
        await this.assertChatAccess(input.chat, checkout, 'write');
      };
      const run = async (): Promise<{ landing: ChangeRequestLandingRecord; matchesReviewedDestination?: boolean }> => {
        if (input.method === 'merge') {
          return { landing: await this.landing.merge({ record, revision, store, actor, message, pins: input.pins }) };
        }
        if (input.method === 'stage') {
          if (!input.checkout) throw new ChangeRequestError('checkout is required to stage');
          const checkout = parseCheckoutId(input.checkout);
          await assertMayWrite(checkout);
          const staged = await this.landing.stage({ record, revision, store, actor, checkout });
          return { landing: staged, matchesReviewedDestination: staged.matchesReviewedDestination };
        }
        const checkout = input.checkout
          ? parseCheckoutId(input.checkout)
          : record.destination.location.kind === 'checkout'
            ? record.destination.location.checkout
            : null;
        if (!checkout) {
          throw new ChangeRequestError(
            'checkout is required: this change request targets origin, so name the checkout to commit in.',
          );
        }
        await assertMayWrite(checkout);
        const branch = normalizeChangeRequestBranch(input.branch) || record.destination.branch;
        return {
          landing: await this.landing.commit({ record, revision, store, actor, message, pins: input.pins, checkout, branch }),
        };
      };
      let result: { landing: ChangeRequestLandingRecord; matchesReviewedDestination?: boolean };
      try {
        result = await run();
      } catch (error) {
        const droneId =
          error instanceof ChangeRequestError && error.code === 'checkout_unavailable'
            ? String(error.details.droneId ?? '')
            : '';
        if (!input.startDrone || !droneId || !this.deps.startDrone || actor.kind === 'chat') throw error;
        await this.deps.startDrone(droneId);
        result = await run();
      }
      const updated = this.requiredRecord(id);
      if (updated.status === 'merged') await this.deps.githubMirrorLifecycle?.closeAfterNativeCompletion(updated);
      landed = result.landing;
      const { requestId: _requestId, ...landing } = result.landing;
      return {
        landing,
        ...(result.matchesReviewedDestination === undefined
          ? {}
          : { matchesReviewedDestination: result.matchesReviewedDestination }),
      };
    });
    // Other requests are updated after this one's lock is released, so a
    // parent and a child landing at once can't wait on each other.
    if (landed) await this.updateStackAfterLanding(this.requiredRecord(id), landed);
    return { request: await this.view(this.requiredRecord(id)), ...result };
  }

  /**
   * Keeps stacked requests in step after a landing: a request whose source
   * branch just moved gets a revision with the new commit, and requests
   * stacked on one that completed move onto its destination.
   */
  private async updateStackAfterLanding(record: ChangeRequestRecord, landing: ChangeRequestLandingRecord): Promise<void> {
    if (landing.status !== 'done' || !landing.afterSha || (landing.method !== 'merge' && landing.method !== 'commit')) {
      return;
    }
    if (landing.afterSha !== landing.beforeSha) await this.refreshStackParents(record, landing, landing.afterSha);
    if (landing.completesRequest && record.status === 'merged') await this.restackChildren(record, landing);
  }

  /** Requests whose source is the branch a landing just moved get a revision with that commit. */
  private async refreshStackParents(
    child: ChangeRequestRecord,
    landing: ChangeRequestLandingRecord,
    afterSha: string,
  ): Promise<void> {
    // Sources are checkouts; a landing on origin reaches them only when the
    // checkout pulls, which the Hub never does. sourceAhead covers that.
    if (landing.location.kind !== 'checkout') return;
    const location = landing.location;
    const parents = this.deps.repository
      .list({ repositoryId: child.repositoryId, status: 'open' })
      .filter(
        (candidate) =>
          candidate.id !== child.id &&
          candidate.source?.branch === landing.branch &&
          sameLocation({ kind: 'checkout', checkout: candidate.source.checkout }, location),
      );
    for (const parent of parents) {
      await this.withLock(parent.id, async () => {
        const current = this.deps.repository.get(parent.id);
        if (current?.status !== 'open') return;
        const store = await this.storeFor(current);
        const revision = await this.capture.buildRevision(store, {
          requestId: current.id,
          revisionNumber: current.revision + 1,
          sourceHeadSha: afterSha,
          destination: current.destination,
          origin: { kind: 'stacked_landing', request: child.number },
          actor: STACK_ACTOR,
        });
        try {
          const updated = await this.deps.repository.updateWithRevision(
            current.id,
            { revision: revision.number, lastError: null, updatedAt: this.deps.now() },
            revision,
            { stack: { reason: 'parent_refreshed', otherRequest: child.number } },
          );
          await this.deps.githubMirrorLifecycle?.syncAfterNativeUpdate(updated);
        } catch (error) {
          await this.capture.discard(store, revision);
          throw error;
        }
      }).catch(() => {
        // The parent keeps its revision; its source branch now shows as ahead.
      });
    }
  }

  /** Requests stacked on one that just completed move onto its destination, still showing only their own changes. */
  private async restackChildren(parent: ChangeRequestRecord, landing: ChangeRequestLandingRecord): Promise<void> {
    const parentSource = parent.source;
    const parentRevision = this.deps.repository.getRevision(parent.id, landing.revision);
    if (!parentSource || !parentRevision) return;
    const destination: ChangeRequestDestination = {
      location: parent.destination.location,
      branch: parent.destination.branch,
      createFrom: null,
    };
    const candidates = this.deps.repository
      .list({ repositoryId: parent.repositoryId, status: 'open' })
      .filter((candidate) => candidate.id !== parent.id);
    for (const candidate of candidates) {
      if (!(await this.destinationIsSource(candidate.destination, parentSource, parent.repoRoot))) continue;
      await this.withLock(candidate.id, async () => {
        const current = this.deps.repository.get(candidate.id);
        if (current?.status !== 'open') return;
        if (destination.location.kind !== 'origin' && current.githubMirror?.state === 'open') {
          throw new ChangeRequestError('its open pull request needs an origin branch as the destination');
        }
        const store = await this.storeFor(current);
        const childRevision = this.currentRevision(current);
        // Diff from where this request left the parent's landed source, so the
        // parent's changes, now squashed into the destination, don't reappear.
        const forkPoint = await this.reviewStore.raw(store, [
          'merge-base',
          childRevision.sourceHeadSha,
          parentRevision.sourceHeadSha,
        ]);
        const revision = await this.capture.buildRevision(store, {
          requestId: current.id,
          revisionNumber: current.revision + 1,
          sourceHeadSha: childRevision.sourceHeadSha,
          destination,
          origin: { kind: 'restacked', onto: parent.number },
          actor: STACK_ACTOR,
          ...(forkPoint.code === 0 && forkPoint.stdout.trim() ? { baseSha: forkPoint.stdout.trim() } : {}),
        });
        try {
          const updated = await this.deps.repository.updateWithRevision(
            current.id,
            { destination, revision: revision.number, lastError: null, updatedAt: this.deps.now() },
            revision,
            { stack: { reason: 'restacked', otherRequest: parent.number } },
          );
          await this.deps.githubMirrorLifecycle?.syncAfterNativeUpdate(updated);
        } catch (error) {
          await this.capture.discard(store, revision);
          throw error;
        }
      }).catch(async (error: unknown) => {
        await this.deps.repository
          .update(candidate.id, {
            lastError: `#${parent.number} landed, but this request couldn't move onto ${destination.branch}: ${
              error instanceof Error ? error.message : String(error)
            } Retarget it with Edit.`,
            updatedAt: this.deps.now(),
          })
          .catch(() => {});
      });
    }
  }

  /**
   * Whether a destination is a source branch: the same branch in the same
   * checkout, or the origin branch that checkout's branch tracks.
   */
  private async destinationIsSource(
    destination: ChangeRequestDestination,
    source: NonNullable<ChangeRequestRecord['source']>,
    repoRoot: string,
  ): Promise<boolean> {
    if (destination.branch !== source.branch) return false;
    if (destination.location.kind === 'checkout') {
      return sameLocation(destination.location, { kind: 'checkout', checkout: source.checkout });
    }
    const key = `${checkoutId(source.checkout)}\0${source.branch}`;
    const cached = this.upstreamCache.get(key);
    if (cached && Date.now() - cached.at < UPSTREAM_CACHE_MS) return cached.tracks;
    let tracks: boolean;
    try {
      const runtime = await this.checkouts.open(source.checkout, repoRoot);
      const upstream = await runtime.git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${source.branch}@{upstream}`]);
      tracks = upstream.code === 0 && upstream.stdout.trim() === `origin/${source.branch}`;
    } catch {
      // The checkout can't be read now, such as a stopped drone: the branch names match, so assume it tracks.
      return true;
    }
    this.upstreamCache.set(key, { tracks, at: Date.now() });
    return tracks;
  }

  /** How a request sits in a stack. Only open requests are linked. */
  private async stackLinks(record: ChangeRequestRecord): Promise<{
    stackedOn: number | null;
    stackedBelow: number[];
    stackedOnClosed: number | null;
  }> {
    const none = { stackedOn: null, stackedBelow: [], stackedOnClosed: null };
    if (record.status !== 'open') return none;
    const newestFirst = (status: 'open' | 'closed') =>
      this.deps.repository
        .list({ repositoryId: record.repositoryId, status })
        .filter((other) => other.id !== record.id && other.source)
        .sort((left, right) => right.number - left.number);
    const stackedOnAmong = async (candidates: ChangeRequestRecord[]) => {
      for (const candidate of candidates) {
        if (await this.destinationIsSource(record.destination, candidate.source!, record.repoRoot)) return candidate.number;
      }
      return null;
    };
    const open = newestFirst('open');
    const stackedOn = await stackedOnAmong(open);
    const stackedBelow: number[] = [];
    if (record.source) {
      for (const other of this.deps.repository.list({ repositoryId: record.repositoryId, status: 'open' })) {
        if (other.id === record.id) continue;
        if (await this.destinationIsSource(other.destination, record.source, record.repoRoot)) {
          stackedBelow.push(other.number);
        }
      }
    }
    return {
      stackedOn,
      stackedBelow: stackedBelow.sort((left, right) => left - right),
      stackedOnClosed: stackedOn === null ? await stackedOnAmong(newestFirst('closed')) : null,
    };
  }

  /** Whether the source branch has commits the request doesn't include yet, and which. */
  private async sourceState(
    store: ReviewStore,
    record: ChangeRequestRecord,
    refresh: boolean,
  ): Promise<{ ahead: boolean; commits: ChangeRequestSourceCommit[]; asOf: string | null; fresh: boolean; tipSha: string | null }> {
    const none = { ahead: false, commits: [], asOf: null, fresh: false, tipSha: null };
    if (!record.source) return none;
    // Only revisions captured from the source branch say where it was.
    const captured = this.deps.repository
      .listRevisions(record.id)
      .filter((revision) => revision.origin.kind === 'checkout' || revision.origin.kind === 'stacked_landing')
      .sort((left, right) => right.number - left.number)[0];
    if (!captured) return none;
    const tip = await this.destinations
      .branchTip(store, { kind: 'checkout', checkout: record.source.checkout }, record.source.branch, { refresh })
      .catch(() => null);
    const read = { asOf: tip?.asOf ?? null, fresh: tip?.fresh ?? false, tipSha: tip?.sha ?? null };
    if (!tip?.sha || tip.sha === captured.sourceHeadSha) return { ...none, ...read };
    // A tip the revision already contains is an older reading: nothing new.
    if (await this.reviewStore.isAncestor(store, tip.sha, captured.sourceHeadSha).catch(() => false)) {
      return { ...none, ...read };
    }
    const commits = await this.logCommits(store, `${captured.sourceHeadSha}..${tip.sha}`, 50);
    return { ahead: true, commits, ...read };
  }

  /** A new change request that undoes a landed one on top of the destination's current tip. */
  async createRevert(requestNumberRaw: unknown, actorRaw: ChangeRequestActor): Promise<ChangeRequestView> {
    const original = this.requiredRecord(requestNumberRaw);
    const landed = this.deps.repository
      .listLandings(original.id)
      .find((landing) => landing.completesRequest && landing.status === 'done' && landing.afterSha);
    if (landed?.method === 'publish') {
      throw new ChangeRequestError(
        'This change request was merged through its GitHub pull request. Use Revert on the pull request instead.',
        409,
        'not_revertible',
      );
    }
    if (original.status !== 'merged' || !landed?.afterSha || landed.afterSha === landed.beforeSha) {
      throw new ChangeRequestError('Only a merged change request with its own commit can be reverted.', 409, 'not_revertible');
    }
    const store = await this.storeFor(original);
    const id = crypto.randomUUID();
    const actor = normalizeChangeRequestActor(actorRaw);
    const destination: ChangeRequestDestination = {
      location: original.destination.location,
      branch: original.destination.branch,
      createFrom: null,
    };
    const revision = await this.capture.buildRevert(store, {
      requestId: id,
      landedSha: landed.afterSha,
      destination,
      revertsRequest: original.number,
      actor,
    });
    try {
      const now = this.deps.now();
      const created = await this.deps.repository.insert(
        {
          id,
          status: 'open',
          repositoryId: original.repositoryId,
          repoRoot: original.repoRoot,
          droneId: original.droneId,
          droneName: original.droneName,
          chatId: actor.kind === 'chat' ? actor.id : null,
          chatName: actor.kind === 'chat' ? original.chatName : 'default',
          source: null,
          destination,
          destinationBranch: destination.branch,
          revision: 1,
          title: `Revert CR #${original.number}: ${original.title}`.slice(0, MAX_TITLE_LENGTH),
          description: `Reverts change request #${original.number} (${landed.afterSha.slice(0, 12)}).`,
          createdBy: actor,
          mergedBy: null,
          mergeCommitSha: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
          mergedAt: null,
          closedAt: null,
          githubMirror: null,
        },
        revision,
      );
      return await this.view(created);
    } catch (error) {
      await this.capture.discard(store, revision);
      throw error;
    }
  }

  /** The policy of the repository a drone works in, or of a repository path. */
  async policyFor(scope: PolicyScope): Promise<ChangeRequestPolicyView> {
    return await this.policy.view(await this.policyStore(scope));
  }

  async updatePolicy(
    scope: PolicyScope,
    input: { protectedOriginBranches?: unknown; acceptRisk?: unknown; deployKey?: unknown },
  ): Promise<ChangeRequestPolicyView> {
    const store = await this.policyStore(scope);
    // Policy writes and origin merges share one lock, so a merge can't pass the
    // check just before a branch becomes protected.
    await this.operationLock.withLock(originLock(store.repositoryId), async () => {
      if (input.protectedOriginBranches !== undefined) {
        await this.policy.setProtectedBranches(store, input.protectedOriginBranches);
      }
      if (input.deployKey === 'create') await this.policy.createDeployKey(store);
      if (input.deployKey === 'delete') await this.policy.deleteDeployKey(store);
      if (typeof input.acceptRisk === 'boolean') await this.policy.setAcceptRisk(store, input.acceptRisk);
    });
    return await this.policy.view(store);
  }

  async prepareReviewWorkspace(input: {
    requestNumber: unknown;
    revision?: unknown;
    reviewerDroneRef: string;
  }): Promise<ChangeRequestReviewWorkspace> {
    const record = this.requiredOpenRecord(input.requestNumber);
    return await this.withLock(record.id, () =>
      this.reviewWorkspaceService.prepare({
        record,
        revision: this.requiredRevision(record, input.revision),
        reviewerDroneRef: input.reviewerDroneRef,
      }),
    );
  }

  /** Chats with a live comment on the request. */
  commentChatIds(requestNumber: unknown): Set<string> {
    const ids = new Set<string>();
    for (const comment of this.deps.repository.listComments(this.requiredRecord(requestNumber).id)) {
      if (!comment.deleted && comment.author.kind === 'chat' && comment.author.id) ids.add(comment.author.id);
    }
    return ids;
  }

  /** The stored request, without assessment; cheap enough to read on every agent start. */
  record(requestNumber: unknown): ChangeRequestRecord {
    return this.requiredRecord(requestNumber);
  }

  /** Puts the current revision's branches into an agent drone, plus a fresh worktree for one agent chat. */
  async prepareAgentCheckout(input: {
    requestNumber: unknown;
    droneId: string;
    drone: any;
    worktreeName: string;
  }): Promise<ChangeRequestAgentCheckout> {
    const record = this.requiredOpenRecord(input.requestNumber);
    return await this.withLock(record.id, () =>
      this.agentCheckouts.prepare({
        record,
        revision: this.currentRevision(record),
        droneId: input.droneId,
        drone: input.drone,
        worktreeName: input.worktreeName,
      }),
    );
  }

  async updateFromReviewWorkspace(input: {
    requestNumber: unknown;
    workspaceId: string;
    reviewerDroneRef: string;
    actor: ChangeRequestActor;
  }): Promise<ChangeRequestView> {
    const id = this.requiredRecord(input.requestNumber).id;
    return await this.withLock(id, async () => {
      const current = this.requiredOpenRecord(id);
      const store = await this.storeFor(current);
      const revision = await this.reviewWorkspaceService.capturePromotion({
        record: current,
        revision: this.currentRevision(current),
        workspaceId: input.workspaceId,
        reviewerDroneRef: input.reviewerDroneRef,
        actor: normalizeChangeRequestActor(input.actor),
      });
      try {
        const updated = await this.deps.repository.updateWithRevision(
          id,
          { revision: revision.number, lastError: null, updatedAt: this.deps.now() },
          revision,
        );
        await this.deps.githubMirrorLifecycle?.syncAfterNativeUpdate(updated);
      } catch (error) {
        await this.capture.discard(store, revision);
        throw error;
      }
      return await this.view(this.requiredRecord(id));
    });
  }

  /** Comment threads, positioned on the given revision (default: the current one). */
  async listComments(
    requestNumberRaw: unknown,
    options: { revision?: unknown; includeResolved?: boolean; includeOutdated?: boolean } = {},
  ): Promise<ChangeRequestThreadView[]> {
    const record = this.requiredRecord(requestNumberRaw);
    const store = await this.storeFor(record);
    return await this.comments.list(store, record, this.requiredRevision(record, options.revision), options);
  }

  /** Comments are allowed on open, merged and closed requests. */
  async addComment(
    requestNumberRaw: unknown,
    input: ChangeRequestCommentInput,
    actor: ChangeRequestActor,
  ): Promise<{ thread: ChangeRequestThreadView }> {
    const record = this.requiredRecord(requestNumberRaw);
    const store = await this.storeFor(record);
    const added = await this.comments.add(
      store,
      record,
      (number) => this.requiredRevision(record, number),
      input,
      actor,
    );
    reportIssueMentions(String(input.body ?? ''), {
      sourceKind: 'change-request',
      sourceId: added.commentId,
      sourceLabel: `#${record.number} comment`,
      source: { number: record.number, droneId: record.droneId },
    });
    const threads = await this.comments.list(store, record, this.currentRevision(record));
    return { thread: threads.find((thread) => thread.threadId === added.threadId)! };
  }

  async editComment(
    requestNumberRaw: unknown,
    commentId: string,
    body: string,
    actor: ChangeRequestActor,
    options: { refuseAfterReplies?: boolean } = {},
  ): Promise<void> {
    await this.comments.edit(this.requiredRecord(requestNumberRaw), commentId, body, actor, options);
  }

  /** Every version of a comment, oldest first, ending with the current text. */
  commentVersions(requestNumberRaw: unknown, commentId: string): ChangeRequestCommentVersion[] {
    return this.comments.versions(this.requiredRecord(requestNumberRaw), commentId);
  }

  async deleteComment(requestNumberRaw: unknown, commentId: string, actor: ChangeRequestActor): Promise<void> {
    await this.comments.remove(this.requiredRecord(requestNumberRaw), commentId, actor);
  }

  async resolveThread(
    requestNumberRaw: unknown,
    threadId: string,
    resolved: boolean,
    actor: ChangeRequestActor,
  ): Promise<void> {
    await this.comments.resolve(this.requiredRecord(requestNumberRaw), threadId, resolved, actor);
  }

  async recover(): Promise<void> {
    await this.landing.recover();
  }

  /**
   * An image or video as it is in a revision's proposed tree, so Markdown in
   * the description and comments can show media that lives in the repository.
   * Revisions never change, so recent files stay cached for a video's range requests.
   */
  async revisionMedia(
    requestNumberRaw: unknown,
    revisionNumberRaw: unknown,
    pathRaw: unknown,
  ): Promise<{ bytes: Buffer; contentType: string }> {
    const record = this.requiredRecord(requestNumberRaw);
    const revision = this.requiredRevision(record, revisionNumberRaw);
    const filePath = String(pathRaw ?? '').trim().replace(/^\.\//, '').replace(/^\/+/, '');
    if (!filePath || filePath.split('/').some((part) => part === '..')) {
      throw new ChangeRequestError('A valid repository-relative path is required.');
    }
    const image = guessImageMimeType(filePath);
    const contentType = image.startsWith('image/') ? image : guessVideoMimeType(filePath);
    if (!contentType.startsWith('image/') && !contentType.startsWith('video/')) {
      throw new ChangeRequestError(`${filePath} is not an image or video.`, 415, 'not_media');
    }
    const key = `${record.repositoryId}:${revision.snapshotSha}:${filePath}`;
    const cached = this.mediaCache.get(key);
    if (cached) {
      this.mediaCache.delete(key);
      this.mediaCache.set(key, cached);
      return { bytes: cached, contentType };
    }
    const store = await this.storeFor(record);
    const bytes = await this.reviewStore.readBlob(store, revision.snapshotSha, filePath, MAX_REVISION_MEDIA_BYTES);
    if (!bytes) {
      throw new ChangeRequestError(
        `${filePath} isn't in revision ${revision.number}, or is larger than ${MAX_REVISION_MEDIA_BYTES / 1024 / 1024} MB.`,
        404,
        'file_not_found',
      );
    }
    this.mediaCache.set(key, bytes);
    let total = [...this.mediaCache.values()].reduce((sum, value) => sum + value.length, 0);
    for (const [oldKey, value] of this.mediaCache) {
      if (total <= MEDIA_CACHE_BYTES || oldKey === key) break;
      this.mediaCache.delete(oldKey);
      total -= value.length;
    }
    return { bytes, contentType };
  }

  async changes(requestNumberRaw: unknown, revisionNumberRaw?: unknown): Promise<ChangeRequestChanges> {
    const record = this.requiredRecord(requestNumberRaw);
    const store = await this.storeFor(record);
    const request = await this.view(record);
    const revision = this.requiredRevision(record, revisionNumberRaw);
    const revisionView = await this.revisionView(store, revision);
    const range = `${revision.baseSha}..${revision.snapshotSha}`;
    const [names, stats] = await Promise.all([
      this.reviewStore.git(store, ['diff', '--name-status', '-M', range]),
      this.reviewStore.git(store, ['diff', '--numstat', range]),
    ]);
    const statsByPath = new Map<string, { additions: number; deletions: number }>();
    for (const line of stats.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [addedRaw, deletedRaw, ...pathParts] = line.split('\t');
      const filePath = pathParts.at(-1)?.trim() ?? '';
      if (!filePath) continue;
      statsByPath.set(filePath, {
        additions: /^\d+$/.test(addedRaw ?? '') ? Number(addedRaw) : 0,
        deletions: /^\d+$/.test(deletedRaw ?? '') ? Number(deletedRaw) : 0,
      });
    }
    const entries: ChangeRequestFileChange[] = [];
    for (const line of names.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [statusRaw, firstPathRaw, secondPathRaw] = line.split('\t');
      const statusChar = String(statusRaw ?? '').slice(0, 1).toUpperCase();
      const renamed = statusChar === 'R' || statusChar === 'C';
      const filePath = String(renamed ? secondPathRaw : firstPathRaw).trim();
      if (!filePath) continue;
      const fileStats = statsByPath.get(filePath) ?? { additions: 0, deletions: 0 };
      entries.push({
        path: filePath,
        originalPath: renamed ? String(firstPathRaw ?? '').trim() || null : null,
        statusChar,
        statusType: statusType(statusChar),
        additions: fileStats.additions,
        deletions: fileStats.deletions,
        changes: fileStats.additions + fileStats.deletions,
      });
    }
    entries.sort((left, right) => left.path.localeCompare(right.path));
    const additions = entries.reduce((sum, entry) => sum + entry.additions, 0);
    const deletions = entries.reduce((sum, entry) => sum + entry.deletions, 0);
    return {
      request,
      revision: revisionView,
      counts: {
        changed: entries.length,
        additions,
        deletions,
        modified: entries.reduce((sum, entry) => sum + Math.min(entry.additions, entry.deletions), 0),
      },
      entries,
    };
  }

  async diff(
    requestNumberRaw: unknown,
    filePathRaw: string,
    contextLinesRaw = 3,
    revisionNumberRaw?: unknown,
  ): Promise<{
    request: ChangeRequestView;
    revision: ChangeRequestRevisionView;
    path: string;
    diff: string;
    truncated: boolean;
  }> {
    const record = this.requiredRecord(requestNumberRaw);
    const store = await this.storeFor(record);
    const request = await this.view(record);
    const revision = this.requiredRevision(record, revisionNumberRaw);
    const revisionView = await this.revisionView(store, revision);
    const filePath = String(filePathRaw ?? '').trim();
    if (!filePath || path.isAbsolute(filePath) || filePath.split(/[\\/]+/).includes('..')) {
      throw new ChangeRequestError('A valid repository-relative path is required.');
    }
    const contextLines = Math.min(200, Math.max(0, Math.floor(Number(contextLinesRaw) || 3)));
    const result = await this.reviewStore.git(store, [
      'diff',
      '--no-color',
      '--no-ext-diff',
      `-U${contextLines}`,
      `${revision.baseSha}..${revision.snapshotSha}`,
      '--',
      filePath,
    ]);
    const maxBytes = 2 * 1024 * 1024;
    const bytes = Buffer.from(result.stdout, 'utf8');
    return {
      request,
      revision: revisionView,
      path: filePath,
      diff: bytes.length > maxBytes ? bytes.subarray(0, maxBytes).toString('utf8') : result.stdout,
      truncated: bytes.length > maxBytes,
    };
  }

  /** Review-store context for the GitHub mirror: where to push from and how. */
  async mirrorContext(record: ChangeRequestRecord): Promise<{
    gitRoot: string;
    snapshotSha: string;
    pushEnv: Record<string, string>;
    createFrom: string | null;
  }> {
    const store = await this.storeFor(record);
    const revision = this.currentRevision(record);
    return {
      gitRoot: store.path,
      snapshotSha: revision.snapshotSha,
      pushEnv: await this.policy.pushEnv(store),
      createFrom: record.destination.createFrom,
    };
  }

  private async assertChatAccess(
    chat: { droneId: string; chatName: string } | undefined,
    checkout: ChangeRequestCheckoutRef,
    access: 'read' | 'write',
  ): Promise<void> {
    const allowed =
      chat && this.deps.canChatAccessCheckout
        ? await this.deps.canChatAccessCheckout(chat, checkout, access).catch(() => false)
        : false;
    if (!allowed) {
      throw new ChangeRequestError(
        `This chat has no ${access} access to ${checkoutId(checkout)}. Ask the user to grant it with the Workspaces picker.`,
        403,
        access === 'write' ? 'checkout_write_denied' : 'checkout_read_denied',
      );
    }
  }

  private async policyStore(scope: PolicyScope): Promise<ReviewStore> {
    const repoPath = String(scope.repoPath ?? '').trim();
    if (repoPath) return await this.storeForRoot(await this.checkouts.hostRepositoryRoot(repoPath));
    return await this.storeForRoot((await this.repositoryForDrone(scope.droneId)).repoRoot);
  }

  storeFor(record: ChangeRequestRecord): Promise<ReviewStore> {
    return this.reviewStore.open(record.repositoryId, record.repoRoot);
  }

  private async storeForRoot(repoRoot: string): Promise<ReviewStore> {
    return await this.reviewStore.open(await this.deps.repository.repositoryId(repoRoot), repoRoot);
  }

  private async validDestination(
    store: ReviewStore,
    input: { branch: unknown; location: unknown; createFrom: unknown },
  ): Promise<ChangeRequestDestination> {
    const branch = await this.validBranch(input.branch, 'destination branch');
    const createFromRaw = normalizeChangeRequestBranch(input.createFrom);
    const createFrom = createFromRaw ? await this.validBranch(createFromRaw, 'createFrom') : null;
    const location = parseLocation(
      input.location ?? (store.originUrl ? 'origin' : `host:${store.repoRoot}`),
    );
    if (location.kind === 'origin' && !store.originUrl) {
      throw new ChangeRequestError(
        'This repository has no origin remote. Choose a checkout as the destination.',
        409,
        'origin_missing',
      );
    }
    return { location, branch, createFrom: createFrom && createFrom !== branch ? createFrom : null };
  }

  private async validBranch(value: unknown, label: string): Promise<string> {
    const branch = normalizeChangeRequestBranch(value);
    if (!branch) throw new ChangeRequestError(`${label} is required`);
    const result = await this.deps.runHostCommand('git', ['check-ref-format', '--branch', branch]);
    if (result.code !== 0) throw new ChangeRequestError(`Invalid ${label}: ${branch}`);
    return branch;
  }

  private async view(record: ChangeRequestRecord, options: { refresh?: boolean } = {}): Promise<ChangeRequestView> {
    const { id: _internalId, githubMirror, ...publicRecord } = record;
    const revision = this.deps.repository.getRevision(record.id, record.revision);
    const counts = this.deps.repository.commentCounts(record.id);
    const landings = this.deps.repository
      .listLandings(record.id)
      .map(({ requestId: _requestId, ...landing }) => landing);
    const mirror = githubMirror
      ? {
          ...githubMirror,
          outOfDate:
            githubMirror.syncedRevision !== record.revision ||
            githubMirror.syncedNativeUpdatedAt !== record.updatedAt,
        }
      : null;
    const base = {
      ...publicRecord,
      githubMirror: mirror,
      baseSha: revision?.baseSha ?? null,
      snapshotSha: revision?.snapshotSha ?? null,
      sourceHeadSha: revision?.sourceHeadSha ?? null,
      landings,
      openThreadCount: counts.openThreads,
      commentCount: counts.comments,
      commentsUpdatedAt: counts.updatedAt,
      ...(await this.stackLinks(record)),
      sourceAhead: false,
      sourceNewCommits: [] as ChangeRequestSourceCommit[],
      sourceTipAsOf: null as string | null,
      sourceTipFresh: false,
      followSource: (({ enabled, pausedReason }) => ({ enabled, pausedReason }))(
        this.deps.repository.followSource(record.id),
      ),
      landingNotes: [] as string[],
      lineStats: null as ChangeRequestLineStats | null,
      landingOptions: [] as ChangeRequestLandingOption[],
      stale: false,
      conflicted: false,
      destinationExists: false,
      destinationSha: null as string | null,
      destinationAsOf: null as string | null,
      conflictFiles: [] as string[],
    };
    if (!revision) return { ...base, lastError: record.lastError ?? 'Change request revision is unavailable.' };
    let store: ReviewStore;
    try {
      store = await this.storeFor(record);
    } catch (error) {
      return { ...base, lastError: error instanceof Error ? error.message : String(error) };
    }
    base.lineStats = await this.lineStats(store, revision);
    if (record.status !== 'open') {
      return {
        ...base,
        destinationExists: record.status === 'merged',
        destinationSha: record.mergeCommitSha,
      };
    }
    const tip = await this.destinations.tip(store, record.destination, { refresh: options.refresh === true });
    base.destinationExists = tip.exists;
    base.destinationSha = tip.sha;
    base.destinationAsOf = tip.asOf;
    base.landingOptions = await this.landingOptions(store, record);
    const source = await this.sourceState(store, record, options.refresh === true);
    base.sourceAhead = source.ahead;
    base.sourceNewCommits = source.commits;
    base.sourceTipAsOf = source.asOf;
    base.sourceTipFresh = source.fresh;
    if (base.stackedBelow.length > 0) {
      const children = base.stackedBelow.map((number) => `#${number}`);
      const list = children.length === 1 ? children[0] : `${children.slice(0, -1).join(', ')} and ${children.at(-1)}`;
      base.landingNotes.push(
        `${list} ${children.length === 1 ? 'is' : 'are'} stacked on this request. When this lands in its destination, ${
          children.length === 1 ? 'it moves' : 'they move'
        } onto ${record.destination.branch}, still showing only ${children.length === 1 ? 'its' : 'their'} own changes.`,
      );
    }
    if (!tip.sha) return base;
    const assessment = await this.assess(store, revision, tip.sha);
    if (this.alreadyLanded(assessment, revision, tip.sha, base.lineStats)) this.checkLandedOutside(record.id);
    return {
      ...base,
      stale: tip.sha !== revision.destinationSha,
      conflicted: assessment.conflicted,
      conflictFiles: assessment.conflictFiles,
    };
  }

  /**
   * The destination already holds every change of a non-empty revision, and has moved since the
   * revision was captured: someone landed it without DroneHub, such as by pushing a local commit.
   */
  private alreadyLanded(
    assessment: ChangeRequestDestinationAssessment,
    revision: ChangeRequestRevisionRecord,
    tipSha: string,
    lineStats: ChangeRequestLineStats | null,
  ): boolean {
    return (
      assessment.unchanged &&
      tipSha !== revision.destinationSha &&
      (lineStats?.files ?? 0) > 0
    );
  }

  /** Completes a request whose destination turned out to have its change already, checking again under its lock. */
  private checkLandedOutside(id: string): void {
    if (this.landedChecks.has(id)) return;
    this.landedChecks.add(id);
    void this.completeOutside(id, 'detected', LANDED_OUTSIDE_ACTOR)
      .catch((error: unknown) => {
        this.deps.log?.('warn', 'change request landed-outside check failed', {
          requestId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => this.landedChecks.delete(id));
  }

  /** Someone landed the change without DroneHub and says so: complete the request as merged. */
  async markMerged(requestNumberRaw: unknown, actorRaw: unknown): Promise<ChangeRequestView> {
    const id = this.requiredRecord(requestNumberRaw).id;
    this.requiredOpenRecord(id);
    await this.completeOutside(id, 'marked', normalizeChangeRequestActor(actorRaw as ChangeRequestActor));
    return await this.view(this.requiredRecord(id));
  }

  private async completeOutside(id: string, how: 'detected' | 'marked', actor: ChangeRequestActor): Promise<void> {
    let landed: ChangeRequestLandingRecord | null = null;
    await this.withLock(id, async () => {
      const record = this.deps.repository.get(id);
      if (!record || record.status !== 'open') {
        if (how === 'marked') throw new ChangeRequestError('Only an open change request can be marked as merged.', 409);
        return;
      }
      const revision = this.currentRevision(record);
      const store = await this.storeFor(record);
      const tip = await this.destinations.tip(store, record.destination, { refresh: false }).catch(() => null);
      if (how === 'detected') {
        if (!tip?.sha) return;
        const assessment = await this.assess(store, revision, tip.sha);
        if (!this.alreadyLanded(assessment, revision, tip.sha, await this.lineStats(store, revision))) return;
      }
      landed = await this.landing.landedOutside({ record, revision, store, actor }, { tipSha: tip?.sha ?? null, how });
      const updated = this.requiredRecord(id);
      if (updated.status === 'merged') await this.deps.githubMirrorLifecycle?.closeAfterNativeCompletion(updated);
    });
    // Requests stacked on this one move onto its destination, as after any landing.
    if (landed) await this.updateStackAfterLanding(this.requiredRecord(id), landed);
  }

  private async assess(
    store: ReviewStore,
    revision: ChangeRequestRevisionRecord,
    tipSha: string,
  ): Promise<ChangeRequestDestinationAssessment> {
    const key = `${store.repositoryId}:${revision.snapshotSha}:${tipSha}`;
    const cached = this.assessmentCache.get(key);
    if (cached) return cached;
    let assessment: ChangeRequestDestinationAssessment;
    try {
      const candidate = await prepareChangeRequestCandidate(this.deps.runHostCommand, {
        gitRoot: store.path,
        baseSha: tipSha,
        revisionBaseSha: revision.baseSha,
        snapshotRef: revision.snapshotRef,
        timeoutMs: 30_000,
      });
      assessment =
        candidate.status === 'conflicted'
          ? { conflicted: true, conflictFiles: candidate.conflictFiles, unchanged: false }
          : { conflicted: false, conflictFiles: [], unchanged: !candidate.changed };
    } catch {
      return { conflicted: false, conflictFiles: [], unchanged: false };
    }
    if (this.assessmentCache.size >= ASSESSMENT_CACHE_LIMIT) this.assessmentCache.clear();
    this.assessmentCache.set(key, assessment);
    return assessment;
  }

  private async landingOptions(
    store: ReviewStore,
    record: ChangeRequestRecord,
  ): Promise<ChangeRequestLandingOption[]> {
    const toOrigin = record.destination.location.kind === 'origin';
    let merge: ChangeRequestLandingOption = { method: 'merge', allowed: true, reason: null };
    if (!toOrigin) {
      merge = {
        method: 'merge',
        allowed: false,
        reason:
          "The destination is a branch in a checkout, so the change lands there by Commit or Stage and isn't pushed to origin. Like Merge, Commit creates one squash commit.",
      };
    } else if (await this.policy.isProtected(store, record.destination.branch)) {
      merge = {
        method: 'merge',
        allowed: false,
        reason: `Direct DroneHub merges are disabled for ${record.destination.branch}. Publish a pull request or apply the changes locally.`,
      };
    } else {
      const gate = await this.policy.gate(store).catch(() => ({ state: 'closed' as const, reasons: ['Unable to check the remote rules.'] }));
      if (gate.state === 'closed') merge = { method: 'merge', allowed: false, reason: `Direct merge is off: ${gate.reasons.join(' ')}` };
      if (gate.state === 'no-origin') merge = { method: 'merge', allowed: false, reason: 'This repository has no origin remote.' };
    }
    const github = githubRepositoryFromUrl(store.originUrl);
    return [
      merge,
      { method: 'commit', allowed: true, reason: null },
      { method: 'stage', allowed: true, reason: null },
      {
        method: 'publish',
        allowed: toOrigin && Boolean(github),
        reason: !toOrigin
          ? 'Pull requests need an origin branch as the destination.'
          : github
            ? null
            : 'Pull requests need a GitHub origin.',
      },
    ];
  }

  private async lineStats(store: ReviewStore, revision: ChangeRequestRevisionRecord): Promise<ChangeRequestLineStats | null> {
    const key = `${store.repositoryId}:${revision.baseSha}:${revision.snapshotSha}`;
    if (this.lineStatsCache.has(key)) return this.lineStatsCache.get(key) ?? null;
    const result = await this.reviewStore
      .raw(store, ['diff', '--numstat', `${revision.baseSha}..${revision.snapshotSha}`])
      .catch(() => null);
    if (!result || result.code !== 0) return null;
    let files = 0;
    let additions = 0;
    let modifications = 0;
    let deletions = 0;
    for (const line of result.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [addedRaw, deletedRaw, ...pathParts] = line.split('\t');
      if (!pathParts.some((part) => part.trim())) continue;
      files += 1;
      // Git reports binary files as "-\t-": they count as files without line totals.
      if (!/^\d+$/.test(addedRaw ?? '') || !/^\d+$/.test(deletedRaw ?? '')) continue;
      const added = Number(addedRaw);
      const deleted = Number(deletedRaw);
      const modified = Math.min(added, deleted);
      additions += added - modified;
      modifications += modified;
      deletions += deleted - modified;
    }
    const stats = { files, additions, modifications, deletions, total: additions + modifications + deletions };
    if (this.lineStatsCache.size >= ASSESSMENT_CACHE_LIMIT) this.lineStatsCache.clear();
    this.lineStatsCache.set(key, stats);
    return stats;
  }

  private requiredRecord(requestNumberRaw: unknown): ChangeRequestRecord {
    const reference = String(requestNumberRaw ?? '').trim();
    const number = Number(requestNumberRaw);
    if (Number.isSafeInteger(number) && number > 0) {
      const record = this.deps.repository.getByNumber(number);
      if (record) return record;
      throw new ChangeRequestError(`unknown change request: #${number}`, 404, 'not_found');
    }
    // Internal services may still use the opaque storage key. Public API and MCP
    // callers only receive and submit the integer request number.
    const internalRecord = reference ? this.deps.repository.get(reference) : null;
    if (internalRecord) return internalRecord;
    throw new ChangeRequestError('change request number must be a positive integer');
  }

  private requiredOpenRecord(requestNumberRaw: unknown): ChangeRequestRecord {
    const record = this.requiredRecord(requestNumberRaw);
    if (record.status !== 'open') {
      throw new ChangeRequestError(`Change request is ${record.status}.`, 409, 'not_open');
    }
    return record;
  }

  private currentRevision(record: ChangeRequestRecord): ChangeRequestRevisionRecord {
    const revision = this.deps.repository.getRevision(record.id, record.revision);
    if (!revision) {
      throw new ChangeRequestError('Change request revision is unavailable.', 409, 'revision_missing');
    }
    return revision;
  }

  private requiredRevision(record: ChangeRequestRecord, revisionNumberRaw?: unknown): ChangeRequestRevisionRecord {
    const revisionNumber =
      revisionNumberRaw === undefined || revisionNumberRaw === null || revisionNumberRaw === ''
        ? record.revision
        : Number(revisionNumberRaw);
    if (!Number.isSafeInteger(revisionNumber) || revisionNumber <= 0) {
      throw new ChangeRequestError('revision must be a positive integer');
    }
    const revision = this.deps.repository.getRevision(record.id, revisionNumber);
    if (!revision) {
      throw new ChangeRequestError(`unknown change request revision: ${revisionNumber}`, 404, 'revision_not_found');
    }
    return revision;
  }

  private async revisionView(store: ReviewStore, revision: ChangeRequestRevisionRecord): Promise<ChangeRequestRevisionView> {
    const { requestId: _requestId, snapshotRef: _snapshotRef, sourceRef: _sourceRef, ...publicRevision } = revision;
    return { ...publicRevision, commits: await this.sourceCommits(store, revision) };
  }

  private async sourceCommits(store: ReviewStore, revision: ChangeRequestRevisionRecord): Promise<ChangeRequestSourceCommit[]> {
    if (revision.origin.kind === 'revert') return [];
    return await this.logCommits(store, `${revision.baseSha}..${revision.sourceRef}`, 500);
  }

  /** Commits in a range, oldest first. */
  private async logCommits(store: ReviewStore, range: string, maxCount: number): Promise<ChangeRequestSourceCommit[]> {
    const result = await this.reviewStore
      .raw(store, ['log', '--reverse', `--max-count=${maxCount}`, '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1e', range])
      .catch(() => null);
    if (!result || result.code !== 0) return [];
    return result.stdout
      .split('\x1e')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .flatMap((entry) => {
        const [sha, parents, authorName, authorEmail, authoredAt, subject] = entry.split('\x1f');
        if (!/^[0-9a-f]{40}$/.test(sha ?? '')) return [];
        return [
          {
            sha: sha!,
            parentShas: String(parents ?? '').split(/\s+/).filter(Boolean),
            authorName: String(authorName ?? ''),
            authorEmail: String(authorEmail ?? ''),
            authoredAt: String(authoredAt ?? ''),
            subject: String(subject ?? ''),
          },
        ];
      });
  }

  private async withLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
    return await this.operationLock.withLock(`request:${id}`, operation);
  }
}

/** Who adds the revisions Follow branch makes. */
const FOLLOW_SOURCE_ACTOR: ChangeRequestActor = { kind: 'system', id: null, label: 'Follow branch' };
const LANDED_OUTSIDE_ACTOR: ChangeRequestActor = { kind: 'system', id: null, label: 'DroneHub' };

/** How the request's revision meets its destination's tip. unchanged: applying it changes nothing. */
type ChangeRequestDestinationAssessment = { conflicted: boolean; conflictFiles: string[]; unchanged: boolean };

function sameDestination(left: ChangeRequestDestination, right: ChangeRequestDestination): boolean {
  return (
    left.branch === right.branch &&
    left.createFrom === right.createFrom &&
    sameLocation(left.location, right.location)
  );
}

async function mapWithConcurrency<T, Result>(
  items: T[],
  limit: number,
  operation: (item: T) => Promise<Result>,
): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await operation(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}
