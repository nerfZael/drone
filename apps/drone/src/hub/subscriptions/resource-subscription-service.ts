import { hubChangeEvents } from '../hub-change-events';
import {
  normalizeCustomEventName,
  customEventDescription,
  customEventSourceFilter,
  customEventData,
  createCustomEvent,
  customEventMatchesSource,
  type CustomEventSourceFilter,
} from './custom-events';
import { EventRunLimitError } from '../../host/event-run-budget';
import crypto from 'node:crypto';
import { resourceSubscriptionDeliveryMode } from './resource-subscription-delivery';
import { CHAT_IDLE_PREVIEW_CHARS, CHAT_MESSAGE_MAX_CHARS } from '../chat-read/chat-read-limits';
import { renderEventNotificationPrompt } from '@drone/assistant-chat';
import {
  CHANNEL_SUBSCRIPTION_INTENT,
  channelEventContentForAgent,
  channelSubscriptionEvents,
  type ChannelSubscriptionMode,
} from '../channels/channel-model';

import { ManagedLoop } from '../../background/managed-loop';
import { getPromptQueueRepository } from '../../host/prompt-queue-repository';
import { resolveGithubToken } from '../github-pull-requests';
import {
  changeRequestSubscriptionEvent,
  changeRequestSubscriptionLabel,
  isChangeRequestSubscriptionEvent,
  normalizeChangeRequestSubscriptionId,
  type ChangeRequestSubscriptionTarget,
} from './change-request-subscription-events';
import type { ChangeRequestDomainEvent } from '../change-requests/change-request-events';
import { resourceSubscriptionCapability } from './resource-subscription-capabilities';
import {
  cronOccurrenceEvent,
  cronSubscriptionConfig,
  dueCronOccurrence,
  normalizeCronSubscription,
} from './cron-subscription';
import {
  githubRepositoryIdFromPullRequest,
  initialGithubRepositoryPollCursor,
  normalizeGithubPullRequestId,
  normalizeGithubRepositoryId,
  pollGithubRepository,
  validateGithubSubscriptionResource,
} from './github-subscription-poller';
import {
  type ChatResourceLocation,
  type ResourceSubscriptionBatch,
  ResourceSubscriptionRepository,
} from './resource-subscription-repository';
import { readResourceSubscriptionSettings } from './resource-subscription-settings';
import {
  issueResourceEvents,
  normalizeIssueSubscriptionId,
  normalizeIssuesScopeSubscriptionId,
} from './issue-subscription-events';
import type { IssueDomainEvent } from '../issues/issue-service';
import {
  type ResourceEvent,
  type ResourceSubscription,
  type ResourceSubscriptionEventType,
  type ResourceSubscriptionProvider,
  type ResourceSubscriptionSettings,
  type ResourceSubscriptionSubscriber,
  type ResourceSubscriptionType,
  type ResourceSubscriptionDeliveryMode,
  normalizeSettleSeconds,
} from './resource-subscription-types';
import {
  normalizeWorkspacePathPatterns,
  parseWorkspaceSubscriptionConfig,
  workspaceEventContentForSubscriber,
  workspaceFilesChangedEvent,
  type WorkspaceSubscriptionConfig,
  type WorkspaceSubscriptionLocation,
} from './workspace-file-subscription';
import type { WorkspaceFileWatchListener } from '../../workspace-file-watch';

/** Starts the error a workspace subscription shows while its workspace is not being watched. */
const WORKSPACE_WATCH_ERROR_PREFIX = 'Not watching this workspace right now';

export type SessionSubscriptionDelivery = {
  prompt: string;
  messageId: string;
  deliveryMode: ResourceSubscriptionDeliveryMode;
};

type SessionSubscriber = {
  subscriber: ResourceSubscriptionSubscriber;
  readDroneIds(): Promise<string[]>;
  /**
   * A workspace the session may read, as its file subscriptions watch it. Its workspaces are its own (they are not a
   * chat's), so without this it cannot watch files.
   */
  resolveWorkspace?(ref: string): Promise<WorkspaceSubscriptionLocation>;
  deliver(input: SessionSubscriptionDelivery): Promise<void>;
  subscriptionsChanged?(subscriptions: ResourceSubscription[]): void;
};

export type ChatPendingQuestions = {
  requestId: string;
  createdAt: string;
  questions: Array<{ id: string; question: string }>;
};

export type ChatSubscriptionStatus = {
  idle: boolean;
  reason: string;
  /** Unanswered ask_questions requests from the chat. */
  pendingQuestions?: ChatPendingQuestions[];
  latest: {
    id?: string;
    role?: string;
    status?: string;
    at?: string;
    text?: string;
    textOriginalLength?: number;
    turnId?: string;
  } | null;
};

export type ResourceSubscriptionServiceDependencies = {
  repository: ResourceSubscriptionRepository;
  readChatStatus: (location: ChatResourceLocation) => Promise<ChatSubscriptionStatus>;
  authorizeDelivery?: (
    subscription: ResourceSubscription,
    subscriber: ChatResourceLocation,
    event?: ResourceEvent,
  ) => Promise<boolean>;
  readCustomEventHistorySourceIds?: (reader: ChatResourceLocation) => Promise<string[]>;
  /** A channel's current name, for subscription labels. */
  resolveChannelName?: (channelId: string) => string | null;
  wakePromptQueue: (droneId: string, chatName: string) => void;
  resolveChangeRequest?: (requestNumber: number) => ChangeRequestSubscriptionTarget | null;
  /** An issue's title while it exists, for checks and labels; a scope key as people read it. */
  resolveIssue?: (issueNumber: number) => { number: number; title: string } | null;
  issueScopeLabel?: (scopeKey: string) => string | null;
  resolveChangeRequests?: (
    requestNumbers: number[],
  ) => Map<number, ChangeRequestSubscriptionTarget>;
  pollGithubRepository?: typeof pollGithubRepository;
  readSettings?: () => Promise<ResourceSubscriptionSettings>;
  /** The workspace a chat names (an id, name or link from list_workspaces); throws unless the chat may read it. */
  resolveWorkspace?: (
    subscriber: ResourceSubscriptionSubscriber,
    workspace: string,
  ) => Promise<WorkspaceSubscriptionLocation>;
  /** Reports the files that change in a workspace until the returned function is called. */
  watchWorkspace?: (
    location: WorkspaceSubscriptionLocation,
    listener: WorkspaceFileWatchListener,
  ) => () => void;
  log: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
};

export class ResourceSubscriptionService {
  private readonly sessionSubscribers = new Map<string, SessionSubscriber>();
  private readonly localLoop: ManagedLoop;
  private readonly githubLoop: ManagedLoop;
  private started = false;
  private githubAbortController = new AbortController();
  private lastGithubPollAt = 0;
  private lastOrphanCleanupAt = 0;
  private lastCleanupAt = 0;
  private settingsCache: { value: ResourceSubscriptionSettings; expiresAt: number } | null = null;
  private localTickInFlight: Promise<void> | null = null;
  private githubTickInFlight: Promise<void> | null = null;
  private readonly workspaceWatches = new Map<string, { key: string; stop: () => void; error: string | null }>();

  constructor(private readonly deps: ResourceSubscriptionServiceDependencies) {
    this.localLoop = new ManagedLoop({
      intervalMs: 1_000,
      run: async () => await this.runLocalTick(),
      onError: (error) => this.logTickError('local', error),
    });
    this.githubLoop = new ManagedLoop({
      intervalMs: 1_000,
      run: async () => await this.runGithubTick(),
      onError: (error) => {
        if (!this.githubAbortController.signal.aborted) this.logTickError('GitHub', error);
      },
    });
  }

  /** Session conversations share event storage, but disappear with their transport. */
  registerSessionSubscriber(session: SessionSubscriber): () => Promise<void> {
    const id = session.subscriber.chatId;
    if (this.sessionSubscribers.has(id)) throw new Error('Subscription session already exists');
    this.sessionSubscribers.set(id, session);
    this.notifySessionSubscriptions(id);
    return async () => {
      if (this.sessionSubscribers.get(id) !== session) return;
      this.sessionSubscribers.delete(id);
      for (const subscription of this.deps.repository.list(id, true)) {
        if (subscription.status !== 'cancelled') await this.cancel(subscription.id, id);
      }
    };
  }

  private notifySessionSubscriptions(chatId: string): void {
    const session = this.sessionSubscribers.get(chatId);
    if (!session?.subscriptionsChanged) return;
    try {
      session.subscriptionsChanged(this.list(chatId));
    } catch {
      // UI delivery must not turn a committed subscription change into a tool failure.
    }
  }

  private resolveWorkspace(
    subscriber: ResourceSubscriptionSubscriber,
    ref: string,
  ): Promise<WorkspaceSubscriptionLocation> {
    const session = this.sessionSubscribers.get(subscriber.chatId);
    if (session) {
      if (!session.resolveWorkspace) throw new Error('this conversation cannot watch workspace files');
      return session.resolveWorkspace(ref);
    }
    if (!this.deps.resolveWorkspace) throw new Error('workspace subscriptions are not available in this Hub');
    return this.deps.resolveWorkspace(subscriber, ref);
  }

  private resolveSubscriber(chatId: string): ChatResourceLocation | null {
    return this.sessionSubscribers.get(chatId)?.subscriber ?? this.deps.repository.resolveChatResource(chatId);
  }

  private authorizeDelivery(
    subscription: ResourceSubscription,
    subscriber: ChatResourceLocation,
    event: ResourceEvent,
  ): Promise<boolean> {
    const session = this.sessionSubscribers.get(subscriber.chatId);
    if (session) return this.authorizeSessionDelivery(session, subscription, event);
    return this.deps.authorizeDelivery?.(subscription, subscriber, event) ?? Promise.resolve(true);
  }

  private async authorizeSessionDelivery(
    session: SessionSubscriber,
    subscription: ResourceSubscription,
    event: ResourceEvent,
  ): Promise<boolean> {
    if (subscription.provider !== 'drone-hub') return true;
    let droneId: string | undefined;
    if (subscription.resourceType === 'custom_event') {
      droneId = (event.providerContent.source as { droneId?: string } | undefined)?.droneId;
    } else if (subscription.resourceType === 'chat') {
      droneId = this.deps.repository.resolveChatResource(subscription.resourceId)?.droneId;
    } else if (subscription.resourceType === 'change_request') {
      droneId = this.resolveChangeRequest(subscription.resourceId)?.droneId ?? undefined;
    } else if (subscription.resourceType === 'workspace') {
      // The session still reads the workspace, at the place it was watched from.
      const config = parseWorkspaceSubscriptionConfig(subscription.resourceConfig);
      if (!config || !session.resolveWorkspace) return false;
      try {
        const current = await session.resolveWorkspace(subscription.resourceId);
        return current.root === config.workspace.root && current.runtime === config.workspace.runtime;
      } catch {
        return false;
      }
    } else {
      return true;
    }
    return Boolean(droneId && (await session.readDroneIds()).includes(droneId));
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (!getPromptQueueRepository()) {
      this.started = false;
      throw new Error('resource subscriptions require the prompt queue');
    }
    try {
      await this.deps.repository.recoverInterruptedBatches();
    } catch (error) {
      this.started = false;
      throw error;
    }
    if (this.githubAbortController.signal.aborted) {
      this.githubAbortController = new AbortController();
    }
    this.localLoop.start();
    this.githubLoop.start();
  }

  async stop(): Promise<void> {
    this.started = false;
    this.githubAbortController.abort(new Error('DroneHub is shutting down'));
    this.lastGithubPollAt = 0;
    await Promise.all([this.localLoop.stop(), this.githubLoop.stop()]);
    for (const watch of this.workspaceWatches.values()) watch.stop();
    this.workspaceWatches.clear();
    await Promise.allSettled(
      [this.localTickInFlight, this.githubTickInFlight].filter(
        (tick): tick is Promise<void> => tick != null,
      ),
    );
  }

  async pendingDeliveries(droneId: string, chatName: string) {
    return this.deps.repository.pendingDeliveries(droneId, chatName, await this.settings());
  }

  async releasePendingDeliveries(droneId: string, chatName: string, deliveryIds: string[]) {
    const settings = await this.settings();
    if (!settings.enabled) throw new Error('Event delivery is paused');
    const selected = new Set(deliveryIds);
    const pending = this.deps.repository.pendingDeliveries(droneId, chatName, settings);
    // Snapshot the requested chat's deliveries: newly arriving events are not included.
    const remaining = new Set(
      pending.deliveries.filter((item) => item.canRelease && selected.has(item.id)).map((item) => item.id),
    );
    const chatIds = new Set(
      pending.deliveries.filter((item) => remaining.has(item.id)).map((item) => item.subscriberChatId),
    );
    for (const subscriberChatId of chatIds) {
      while (remaining.size) {
        const batch = await this.deps.repository.claimBatch(settings, new Date(), {
          subscriberChatId,
          deliveryIds: [...remaining],
          bypassBatchWindow: true,
        });
        if (!batch) break;
        for (const item of batch.items) remaining.delete(item.deliveryId);
        await this.deliver(batch, settings);
      }
    }
    hubChangeEvents.emitResourceDeliveryChange();
    return this.pendingDeliveries(droneId, chatName);
  }

  list(subscriberChatId: string, includeInactive = false): ResourceSubscription[] {
    const subscriptions = this.deps.repository.list(subscriberChatId, includeInactive);
    const chatResources = this.deps.repository.resolveChatResources(
      subscriptions
        .filter(
          (subscription) =>
            subscription.provider === 'drone-hub' && subscription.resourceType === 'chat',
        )
        .map((subscription) => subscription.resourceId),
    );
    const changeRequests = this.resolveChangeRequests(
      subscriptions
        .filter(
          (subscription) =>
            subscription.provider === 'drone-hub' && subscription.resourceType === 'change_request',
        )
        .map((subscription) => changeRequestNumber(subscription.resourceId)),
    );
    return subscriptions.map((subscription) => {
      const request =
        subscription.provider === 'drone-hub' && subscription.resourceType === 'change_request'
          ? changeRequests.get(changeRequestNumber(subscription.resourceId))
          : undefined;
      return this.withResourceLabel(
        subscription,
        chatResources.get(subscription.resourceId),
        request,
      );
    });
  }

  get(id: string, subscriberChatId: string): ResourceSubscription | null {
    const subscription = this.deps.repository.get(id, subscriberChatId);
    return subscription ? this.withResourceLabel(subscription) : null;
  }

  resolveChatResource(resourceId: string): ChatResourceLocation | null {
    return this.deps.repository.resolveChatResource(resourceId);
  }

  private resolveChangeRequest(resourceId: string): ChangeRequestSubscriptionTarget | null {
    if (!this.deps.resolveChangeRequest) return null;
    return this.deps.resolveChangeRequest(changeRequestNumber(resourceId));
  }

  private resolveChangeRequests(
    requestNumbers: number[],
  ): Map<number, ChangeRequestSubscriptionTarget> {
    if (requestNumbers.length === 0) return new Map();
    if (this.deps.resolveChangeRequests) return this.deps.resolveChangeRequests(requestNumbers);
    return new Map(
      requestNumbers.flatMap((number) => {
        const request = this.deps.resolveChangeRequest?.(number);
        return request ? [[number, request] as const] : [];
      }),
    );
  }

  private withResourceLabel(
    subscription: ResourceSubscription,
    location?: ChatResourceLocation,
    resolvedChangeRequest?: ChangeRequestSubscriptionTarget,
  ): ResourceSubscription {
    if (subscription.provider === 'drone-hub' && subscription.resourceType === 'custom_event') {
      return { ...subscription, resourceLabel: subscription.resourceId };
    }
    if (subscription.provider === 'drone-hub' && subscription.resourceType === 'workspace') {
      const workspace = parseWorkspaceSubscriptionConfig(subscription.resourceConfig)?.workspace;
      return workspace ? { ...subscription, resourceLabel: workspace.name } : subscription;
    }
    if (subscription.provider === 'drone-hub' && subscription.resourceType === 'issue') {
      const issue = this.deps.resolveIssue?.(Number(subscription.resourceId));
      return { ...subscription, resourceLabel: `I-${subscription.resourceId}${issue ? ` ${issue.title}` : ''}` };
    }
    if (subscription.provider === 'drone-hub' && subscription.resourceType === 'issues') {
      const scope = subscription.resourceId === 'all' ? 'all' : this.deps.issueScopeLabel?.(subscription.resourceId) ?? subscription.resourceId;
      return { ...subscription, resourceLabel: `Issues · ${scope}` };
    }
    if (subscription.provider === 'drone-hub' && subscription.resourceType === 'channel') {
      const name = this.deps.resolveChannelName?.(subscription.resourceId);
      // Direct channels are named by their members' @handles.
      return name ? { ...subscription, resourceLabel: name.startsWith('@') ? name : `#${name}` } : subscription;
    }
    if (subscription.provider === 'drone-hub' && subscription.resourceType === 'question_request') {
      return {
        ...subscription,
        resourceLabel: String(subscription.resourceConfig.label ?? 'Questions'),
      };
    }
    if (subscription.provider === 'drone-hub' && subscription.resourceType === 'change_request') {
      const request = resolvedChangeRequest ?? this.resolveChangeRequest(subscription.resourceId);
      return request
        ? {
            ...subscription,
            resourceLabel: changeRequestSubscriptionLabel(request),
            resourceDroneId: request.droneId ?? undefined,
          }
        : subscription;
    }
    if (subscription.provider !== 'drone-hub' || subscription.resourceType !== 'chat') {
      return subscription;
    }
    if (!location) return subscription;
    return {
      ...subscription,
      resourceLabel: chatResourceSubscriptionLabel(location),
      resourceDroneId: location.droneId,
      resourceChatName: location.chatName,
    };
  }

  async subscribe(input: {
    subscriber: ResourceSubscriptionSubscriber;
    provider: ResourceSubscriptionProvider;
    resourceType: ResourceSubscriptionType;
    resourceId: string;
    events: ResourceSubscriptionEventType[];
    intent?: string;
    /** Quiet period before this subscription's events go out; null or omitted uses the Hub's batch window. */
    settleSeconds?: number | null;
    /** Workspace subscriptions: glob patterns of the files to hear about. */
    paths?: string[];
    /**
     * Change request subscriptions: only comments and edits in threads the subscriber wrote in, by the
     * request's own chat or a person. Change request agents get these.
     */
    changeRequestRepliesOnly?: boolean;
    /** Issue and change request subscriptions: only comments that mention the subscriber. */
    mentionsOnly?: boolean;
  }): Promise<{ created: boolean; subscription: ResourceSubscription; idle?: boolean }> {
    const subscriber = normalizeSubscriber(input.subscriber);
    const resource = normalizeResource(input.provider, input.resourceType, input.resourceId);
    const events = normalizeEvents(resource.provider, resource.resourceType, input.events);
    const settleMs = normalizeSettleSeconds(input.settleSeconds);
    let workspaceConfig: WorkspaceSubscriptionConfig | null = null;
    if (resource.provider === 'drone-hub' && resource.resourceType === 'workspace') {
      const paths = normalizeWorkspacePathPatterns(input.paths);
      const workspace = await this.resolveWorkspace(subscriber, resource.resourceId);
      resource.resourceId = workspace.id;
      workspaceConfig = { workspace, paths };
    } else if (input.paths !== undefined) {
      throw new Error('paths apply to workspace subscriptions only');
    }
    if (
      resource.provider === 'github' &&
      (resource.resourceType === 'repository' || resource.resourceType === 'pull_request')
    ) {
      await validateGithubSubscriptionResource(resource.resourceType, resource.resourceId);
    }
    if (resource.provider === 'drone-hub' && resource.resourceType === 'issue' && this.deps.resolveIssue) {
      if (!this.deps.resolveIssue(Number(resource.resourceId))) throw new Error(`unknown issue: I-${resource.resourceId}`);
    }
    let changeRequestResource: ChangeRequestSubscriptionTarget | null = null;
    if (resource.provider === 'drone-hub' && resource.resourceType === 'change_request') {
      changeRequestResource = this.resolveChangeRequest(resource.resourceId);
      if (!changeRequestResource) {
        throw new Error(`unknown DroneHub change request: #${resource.resourceId}`);
      }
      if (changeRequestResource.status !== 'open') {
        throw new Error(
          `change request #${resource.resourceId} is already ${changeRequestResource.status}`,
        );
      }
    }
    const intent = String(input.intent ?? '')
      .trim()
      .slice(0, 2_000);
    const settings = await this.settings();
    const githubRepositoryId =
      resource.provider === 'github'
        ? resource.resourceType === 'repository'
          ? resource.resourceId
          : githubRepositoryIdFromPullRequest(resource.resourceId)
        : null;
    const existing = this.deps.repository
      .list(subscriber.chatId, true)
      .find(
        (item) =>
          item.provider === resource.provider &&
          item.resourceType === resource.resourceType &&
          item.resourceId === resource.resourceId,
      );
    let cursor =
      existing?.status === 'active' || existing?.status === 'paused' ? existing.cursor : undefined;
    let idle: boolean | undefined;
    if (resource.provider === 'drone-hub' && resource.resourceType === 'chat') {
      const location = this.deps.repository.resolveChatResource(resource.resourceId);
      if (!location) throw new Error(`unknown DroneHub chat resource: ${resource.resourceId}`);
      if (location.chatId === subscriber.chatId) {
        throw new Error('a conversation cannot subscribe to its own chat events');
      }
      const status = await this.deps.readChatStatus(location);
      idle = status.idle;
      // Return the same observation used to establish a new watcher. Existing
      // watchers keep their cursor so resubscribing cannot swallow a transition.
      if (!cursor) cursor = chatCursor(location, status);
    }
    const result = await this.deps.repository.upsert({
      subscriber,
      ...resource,
      ...(changeRequestResource
        ? {
            resourceConfig: {
              requestNumber: changeRequestResource.number,
              droneId: changeRequestResource.droneId,
              stateVersion: changeRequestResource.stateVersion,
              ...(input.changeRequestRepliesOnly ? { repliesOnly: true } : {}),
              ...(input.mentionsOnly ? { mentionsOnly: true } : {}),
            },
          }
        : {}),
      ...(input.mentionsOnly && resource.resourceType === 'issue' ? { resourceConfig: { mentionsOnly: true } } : {}),
      ...(workspaceConfig ? { resourceConfig: workspaceConfig } : {}),
      // Resubscribing without one keeps the settle time it has.
      ...(settleMs !== undefined ? { settleMs } : {}),
      events,
      intent,
      cursor,
      ...(githubRepositoryId
        ? {
            initialPollCursor: {
              provider: 'github' as const,
              resourceType: 'repository' as const,
              resourceId: githubRepositoryId,
              cursor: initialGithubRepositoryPollCursor(),
            },
          }
        : {}),
      maxActive: settings.maxActiveSubscriptionsPerConversation,
    });
    this.notifySessionSubscriptions(subscriber.chatId);
    return {
      ...result, subscription: this.withResourceLabel(result.subscription),
      ...(idle === undefined ? {} : { idle }),
    };
  }

  /**
   * A chat mentioned in an issue's or change request's comment hears about mentions there: subscribed to them unless it
   * already has a subscription to that issue or request (which hears them anyway). Nothing for a closed request.
   */
  async subscribeToMentions(input: {
    subscriber: ResourceSubscriptionSubscriber;
    resourceType: 'issue' | 'change_request';
    resourceId: string;
  }): Promise<{ created: boolean }> {
    const existing = this.deps.repository
      .list(input.subscriber.chatId, true)
      .find((item) => item.provider === 'drone-hub' && item.resourceType === input.resourceType && item.resourceId === input.resourceId);
    if (existing && (existing.status === 'active' || existing.status === 'paused')) return { created: false };
    const result = await this.subscribe({
      subscriber: input.subscriber,
      provider: 'drone-hub',
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      events: input.resourceType === 'issue' ? ['issue.comment.created'] : ['change_request.comment.created', 'change_request.comment.edited'],
      intent: 'You were mentioned in a comment here. Read it and answer in its thread if it asks something of you.',
      mentionsOnly: true,
    });
    return { created: result.created };
  }

  listCustomEvents(input: { query?: string; after?: string; limit?: number }) {
    if (
      input.query !== undefined &&
      (typeof input.query !== 'string' || input.query.length > 200)
    ) {
      throw new Error('query must be a string of at most 200 characters');
    }
    if (
      input.after !== undefined &&
      (typeof input.after !== 'string' || input.after.length > 128)
    ) {
      throw new Error('after must be a catalog name');
    }
    const limit = input.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error('limit must be between 1 and 100');
    const events = this.deps.repository.listCustomEvents({ ...input, limit: limit + 1 });
    return {
      events: events.slice(0, limit),
      nextCursor: events.length > limit ? events[limit - 1]!.name : null,
    };
  }

  async getCustomEventHistory(
    input: CustomEventSourceFilter & {
      reader: ResourceSubscriptionSubscriber;
      name: string;
      since?: string;
      until?: string;
      after?: string;
      limit?: number;
      readDroneIds?: string[];
    },
  ) {
    const reader = this.requireCustomEventConversation(input.reader);
    const session = this.sessionSubscribers.get(reader.chatId);
    let readableDroneIds = (await (session
      ? session.readDroneIds()
      : this.deps.readCustomEventHistorySourceIds?.(reader))) ?? [];
    if (input.readDroneIds !== undefined) {
      if (!Array.isArray(input.readDroneIds) || input.readDroneIds.some((id) => typeof id !== 'string' || !id || id.length > 200)) {
        throw new Error('readDroneIds must be an array of drone IDs');
      }
      const allowed = new Set(input.readDroneIds);
      readableDroneIds = readableDroneIds.filter((id) => allowed.has(id));
    }
    return this.readCustomEventHistory(input, readableDroneIds);
  }

  // Operator settings view; never expose this through conversation-scoped MCP tools.
  async getCustomEventSettingsHistory(input: { name: string; after?: string; limit?: number }) {
    return this.readCustomEventHistory(input, null);
  }

  private async readCustomEventHistory(
    input: CustomEventSourceFilter & { name: string; since?: string; until?: string; after?: string; limit?: number },
    readableDroneIds: string[] | null,
  ) {
    const name = normalizeCustomEventName(input.name);
    const filter = customEventSourceFilter(input);
    const timestamp = (value: unknown, field: string): string | undefined => {
      if (value === undefined) return undefined;
      if (
        typeof value !== 'string' ||
        value.length > 100 ||
        !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
        !Number.isFinite(Date.parse(value))
      ) {
        throw new Error(`${field} must be an ISO timestamp with a timezone`);
      }
      return new Date(value).toISOString();
    };
    const since = timestamp(input.since, 'since');
    const until = timestamp(input.until, 'until');
    if (since && until && since > until) throw new Error('since must not be after until');
    const limit = input.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error('limit must be between 1 and 100');
    let after: { occurredAt: string; eventId: string } | undefined;
    if (input.after !== undefined) {
      try {
        if (typeof input.after !== 'string' || input.after.length > 2048) throw new Error();
        const cursor = JSON.parse(Buffer.from(input.after, 'base64url').toString('utf8'));
        if (
          cursor.name !== name ||
          cursor.since !== since ||
          cursor.until !== until ||
          cursor.sourceDroneId !== filter.sourceDroneId ||
          cursor.sourceChatId !== filter.sourceChatId ||
          typeof cursor.eventId !== 'string' ||
          !cursor.eventId ||
          cursor.eventId.length > 200
        )
          throw new Error();
        const occurredAt = timestamp(cursor.occurredAt, 'cursor');
        if (!occurredAt) throw new Error();
        after = { occurredAt, eventId: cursor.eventId };
      } catch {
        throw new Error('after must be a history cursor for the same event and filters');
      }
    }
    const rows = this.deps.repository.getCustomEventHistory({
      name,
      ...filter,
      since,
      until,
      after,
      readableDroneIds,
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      name,
      events: page.map((event) => ({
        eventId: event.id,
        name: event.resourceId,
        occurredAt: event.occurredAt,
        source: event.providerContent.source,
        data: event.providerContent.data,
      })),
      nextCursor:
        rows.length > limit
          ? Buffer.from(
              JSON.stringify({
                name,
                ...filter,
                since,
                until,
                occurredAt: last.occurredAt,
                eventId: last.id,
              }),
            ).toString('base64url')
          : null,
      retentionDays: (await this.settings()).terminalEventRetentionDays,
    };
  }

  async subscribeToCustomEvents(
    input: CustomEventSourceFilter & {
      subscriber: ResourceSubscriptionSubscriber;
      name: string;
      description?: string;
      intent?: string;
    },
  ) {
    const subscriber = this.requireCustomEventConversation(input.subscriber);
    const name = normalizeCustomEventName(input.name);
    const description = customEventDescription(input.description);
    const filter = customEventSourceFilter(input);
    if (filter.sourceChatId) {
      const source = this.deps.repository.resolveChatResource(filter.sourceChatId);
      if (!source) throw new Error('unknown source chat');
      if (filter.sourceDroneId && filter.sourceDroneId !== source.droneId) {
        throw new Error('source chat does not belong to source drone');
      }
    }
    const settings = await this.settings();
    const result = await this.deps.repository.subscribeCustomEvent(
      {
        subscriber,
        provider: 'drone-hub',
        resourceType: 'custom_event',
        resourceId: name,
        resourceConfig: filter,
        events: ['custom.emitted'],
        intent: String(input.intent ?? '')
          .trim()
          .slice(0, 2_000),
        maxActive: settings.maxActiveSubscriptionsPerConversation,
      },
      description,
    );
    this.notifySessionSubscriptions(subscriber.chatId);
    return { ...result, name, subscription: this.withResourceLabel(result.subscription) };
  }

  async emitCustomEvent(input: {
    source: ResourceSubscriptionSubscriber;
    name: string;
    description?: string;
    data?: Record<string, unknown>;
    idempotencyKey?: string;
  }) {
    const source = this.requireCustomEventConversation(input.source);
    const name = normalizeCustomEventName(input.name);
    const description = customEventDescription(input.description);
    const data = customEventData(input.data);
    const result = await this.deps.repository.emitCustomEvent(
      createCustomEvent({
        name,
        source,
        data,
        idempotencyKey: input.idempotencyKey,
      }),
      description,
    );
    if (result.emitted) {
      hubChangeEvents.emitDesktopNotification({
        id: result.event.id,
        kind: 'message',
        droneId: source.droneId,
        droneName: this.deps.repository.resolveChatResource(source.chatId)?.droneName || source.droneId,
        chatName: source.chatName,
        eventName: name,
        body: typeof data.message === 'string' ? data.message.slice(0, 500) : name,
      });
    }
    return {
      emitted: result.emitted,
      name,
      eventId: result.event.id,
      occurredAt: result.event.occurredAt,
    };
  }

  private requireCustomEventConversation(
    input: ResourceSubscriptionSubscriber,
  ): ResourceSubscriptionSubscriber {
    if (!input || typeof input !== 'object')
      throw new Error('custom events require a DroneHub conversation identity');
    const subscriber = normalizeSubscriber(input);
    const location = this.resolveSubscriber(subscriber.chatId);
    if (
      !location ||
      location.droneId !== subscriber.droneId ||
      location.chatName !== subscriber.chatName
    ) {
      throw new Error('custom events require an existing DroneHub conversation identity');
    }
    return subscriber;
  }

  async publishIssue(event: IssueDomainEvent): Promise<void> {
    for (const resourceEvent of issueResourceEvents(event)) await this.deps.repository.appendEvent(resourceEvent);
  }

  async publishChangeRequest(event: ChangeRequestDomainEvent): Promise<void> {
    if (!isChangeRequestSubscriptionEvent(event.eventType)) return;
    await this.deps.repository.appendEvent(changeRequestSubscriptionEvent(event));
  }

  async subscribeToCron(input: {
    subscriber: ResourceSubscriptionSubscriber;
    expression: string;
    timeZone?: string;
    intent: string;
  }): Promise<{ created: boolean; subscription: ResourceSubscription }> {
    const subscriber = normalizeSubscriber(input.subscriber);
    const intent = String(input.intent ?? '')
      .trim()
      .slice(0, 2_000);
    if (!intent) throw new Error('cron subscriptions require an intent');
    const schedule = normalizeCronSubscription(input.expression, input.timeZone);
    const existing = this.deps.repository
      .list(subscriber.chatId, true)
      .find(
        (item) =>
          item.provider === 'drone-hub' &&
          item.resourceType === 'cron' &&
          item.resourceId === schedule.resourceId,
      );
    const settings = await this.settings();
    const result = await this.deps.repository.upsert({
      subscriber,
      provider: 'drone-hub',
      resourceType: 'cron',
      resourceId: schedule.resourceId,
      resourceConfig: schedule.resourceConfig,
      events: ['cron.triggered'],
      intent,
      cursor: {},
      nextEventAt:
        (existing?.status === 'active' || existing?.status === 'paused') && existing.nextEventAt
          ? existing.nextEventAt
          : schedule.nextEventAt,
      maxActive: settings.maxActiveSubscriptionsPerConversation,
    });
    this.notifySessionSubscriptions(subscriber.chatId);
    return result;
  }

  /**
   * Puts a member chat's channel subscription in a mode: mentions only, every message, or none.
   * Channel membership and read access are the caller's to check.
   */
  async setChannelSubscription(input: {
    subscriber: ResourceSubscriptionSubscriber;
    channelId: string;
    mode: ChannelSubscriptionMode;
    /** Replaces the events the mode stands for, as a direct channel with the user does. */
    events?: readonly ResourceSubscriptionEventType[];
  }): Promise<ResourceSubscription | null> {
    const subscriber = normalizeSubscriber(input.subscriber);
    const channelId = String(input.channelId ?? '').trim();
    if (!channelId) throw new Error('channel ID is required');
    const existing = this.deps.repository
      .listForResource('drone-hub', 'channel', channelId)
      .find((item) => item.subscriber.chatId === subscriber.chatId);
    if (input.mode === 'none') {
      if (existing) await this.cancel(existing.id, subscriber.chatId);
      hubChangeEvents.emitChannelsChange(channelId, 'members');
      return null;
    }
    const settings = await this.settings();
    const result = await this.deps.repository.upsert({
      subscriber,
      provider: 'drone-hub',
      resourceType: 'channel',
      resourceId: channelId,
      events: [...(input.events ?? channelSubscriptionEvents(input.mode))],
      intent: CHANNEL_SUBSCRIPTION_INTENT,
      cursor: {},
      maxActive: settings.maxActiveSubscriptionsPerConversation,
    });
    this.notifySessionSubscriptions(subscriber.chatId);
    hubChangeEvents.emitChannelsChange(channelId, 'members');
    return this.withResourceLabel(result.subscription);
  }

  /** Active and paused subscriptions to a channel, by subscribing chat. */
  channelSubscriptions(channelId: string): Map<string, ResourceSubscription> {
    return new Map(
      this.deps.repository
        .listForResource('drone-hub', 'channel', channelId)
        .map((subscription) => [subscription.subscriber.chatId, subscription]),
    );
  }

  /** Ends channel subscriptions, for removed members or a deleted channel (all of them when chatIds is omitted). */
  async cancelChannelSubscriptions(channelId: string, chatIds?: readonly string[]): Promise<void> {
    const only = chatIds ? new Set(chatIds) : null;
    for (const subscription of this.deps.repository.listForResource('drone-hub', 'channel', channelId)) {
      if (only && !only.has(subscription.subscriber.chatId)) continue;
      await this.cancel(subscription.id, subscription.subscriber.chatId);
    }
  }

  async update(input: {
    id: string;
    subscriberChatId: string;
    events?: ResourceSubscriptionEventType[];
    intent?: string;
    /** Null goes back to the Hub's batch window. */
    settleSeconds?: number | null;
    paths?: string[];
  }): Promise<ResourceSubscription | null> {
    const current = this.deps.repository.get(input.id, input.subscriberChatId);
    if (!current) return null;
    const events = input.events
      ? normalizeEvents(current.provider, current.resourceType, input.events)
      : undefined;
    const settleMs = normalizeSettleSeconds(input.settleSeconds);
    let resourceConfig: WorkspaceSubscriptionConfig | undefined;
    if (input.paths !== undefined) {
      const config = current.resourceType === 'workspace' ? parseWorkspaceSubscriptionConfig(current.resourceConfig) : null;
      if (!config) throw new Error('paths apply to workspace subscriptions only');
      resourceConfig = { ...config, paths: normalizeWorkspacePathPatterns(input.paths) };
    }
    const subscription = await this.deps.repository.update({
      id: input.id,
      subscriberChatId: input.subscriberChatId,
      events,
      ...(resourceConfig ? { resourceConfig } : {}),
      ...(settleMs !== undefined ? { settleMs } : {}),
      ...(input.intent !== undefined
        ? { intent: String(input.intent).trim().slice(0, 2_000) }
        : {}),
    });
    if (subscription) this.notifySessionSubscriptions(subscription.subscriber.chatId);
    if (subscription?.resourceType === 'channel') hubChangeEvents.emitChannelsChange(subscription.resourceId, 'members');
    return subscription ? this.withResourceLabel(subscription) : null;
  }

  async cancel(id: string, subscriberChatId: string): Promise<ResourceSubscription | null> {
    const subscription = await this.deps.repository.cancel(id, subscriberChatId);
    if (subscription) this.notifySessionSubscriptions(subscription.subscriber.chatId);
    if (subscription?.resourceType === 'channel') hubChangeEvents.emitChannelsChange(subscription.resourceId, 'members');
    return subscription ? this.withResourceLabel(subscription) : null;
  }

  async pauseForDrone(droneId: string, chatIds: string[]): Promise<ResourceSubscription[]> {
    return await this.deps.repository.pauseForDrone(droneId, chatIds);
  }

  async resumeForChat(chatId: string): Promise<ResourceSubscription[]> {
    await this.resetResumeCursors(this.deps.repository.resumeCandidatesForChat(chatId));
    return await this.deps.repository.resumeForChat(chatId);
  }

  async resumeForDrone(droneId: string, chatIds: string[]): Promise<ResourceSubscription[]> {
    await this.resetResumeCursors(this.deps.repository.resumeCandidatesForDrone(droneId, chatIds));
    return await this.deps.repository.resumeForDrone(droneId, chatIds);
  }

  async tick(): Promise<void> {
    try {
      await Promise.all([this.runLocalTick(), this.runGithubTick()]);
    } catch (error) {
      if (!this.githubAbortController.signal.aborted) this.logTickError('manual', error);
    }
  }

  private runLocalTick(): Promise<void> {
    if (this.localTickInFlight) return this.localTickInFlight;
    const tick = Promise.resolve()
      .then(() => this.tickLocal())
      .finally(() => {
        for (const id of this.sessionSubscribers.keys()) this.notifySessionSubscriptions(id);
        if (this.localTickInFlight === tick) this.localTickInFlight = null;
      });
    this.localTickInFlight = tick;
    return tick;
  }

  private runGithubTick(): Promise<void> {
    if (this.githubTickInFlight) return this.githubTickInFlight;
    const signal = this.githubAbortController.signal;
    const tick = Promise.resolve()
      .then(() => this.tickGithub(signal))
      .finally(() => {
        if (this.githubTickInFlight === tick) this.githubTickInFlight = null;
      });
    this.githubTickInFlight = tick;
    return tick;
  }

  private async tickLocal(): Promise<void> {
    const settings = await this.settings();
    if (!settings.enabled) return;
    if (Date.now() - this.lastOrphanCleanupAt >= 60_000) {
      this.lastOrphanCleanupAt = Date.now();
      await cancelOrphanedResourceSubscriptions(this.deps.repository, this.deps.log, (id) => this.resolveSubscriber(id));
    }
    this.syncWorkspaceWatches();
    await this.pollChats();
    await this.pollCron(new Date());
    for (let index = 0; index < 10; index += 1) {
      const batch = await this.deps.repository.claimBatch(settings);
      if (!batch) break;
      await this.deliver(batch, settings);
    }
    if (Date.now() - this.lastCleanupAt >= 24 * 60 * 60 * 1000) {
      this.lastCleanupAt = Date.now();
      await this.deps.repository.cleanup(settings);
    }
  }

  private async tickGithub(signal: AbortSignal): Promise<void> {
    const settings = await this.settings();
    if (!settings.enabled) return;
    if (Date.now() - this.lastGithubPollAt < settings.githubPollingIntervalMs) return;
    this.lastGithubPollAt = Date.now();
    await this.pollGithub(signal);
  }

  /** One watch per subscribed workspace, kept while any chat subscribes to it. */
  private syncWorkspaceWatches(): void {
    const watchWorkspace = this.deps.watchWorkspace;
    if (!watchWorkspace) return;
    const wanted = new Map<string, WorkspaceSubscriptionLocation>();
    const unflagged = new Set<string>();
    for (const subscription of this.deps.repository.listActiveOfType('drone-hub', 'workspace')) {
      const config = parseWorkspaceSubscriptionConfig(subscription.resourceConfig);
      if (config && !wanted.has(subscription.resourceId)) wanted.set(subscription.resourceId, config.workspace);
      if (!subscription.lastError) unflagged.add(subscription.resourceId);
    }
    const keyOf = (location: WorkspaceSubscriptionLocation) =>
      JSON.stringify([location.runtime, location.root, location.droneId ?? null]);
    for (const [id, watch] of this.workspaceWatches) {
      const location = wanted.get(id);
      if (location && keyOf(location) === watch.key) continue;
      watch.stop();
      this.workspaceWatches.delete(id);
    }
    const fail = (id: string) => (error: unknown) =>
      this.deps.log('warn', 'workspace file event failed', { workspace: id, error: errorMessage(error) });
    const flag = (id: string, error: string | null) =>
      this.deps.repository
        .setResourceError('drone-hub', 'workspace', id, error, WORKSPACE_WATCH_ERROR_PREFIX)
        .catch(fail(id));
    for (const [id, watch] of this.workspaceWatches) {
      // Subscribing again clears the error, though the workspace is still not watched.
      if (watch.error && unflagged.has(id)) void flag(id, watch.error);
    }
    for (const [id, location] of wanted) {
      if (this.workspaceWatches.has(id)) continue;
      const entry = { key: keyOf(location), stop: () => {}, error: null as string | null };
      this.workspaceWatches.set(id, entry);
      entry.stop = watchWorkspace(location, {
        // A watch stopped for a moved workspace can still report once; its replacement speaks for it now.
        onChanges: (changes, omitted) => {
          if (this.workspaceWatches.get(id) !== entry || (!changes.length && !omitted)) return;
          this.deps.repository.appendEvent(workspaceFilesChangedEvent(location, changes, omitted)).catch(fail(id));
        },
        onLive: (live) => {
          if (this.workspaceWatches.get(id) !== entry) return;
          entry.error = live
            ? null
            : location.runtime === 'container'
              ? `${WORKSPACE_WATCH_ERROR_PREFIX}: its folder is missing or too large, or its drone daemon cannot be reached or runs code too old to watch files (drones made before file subscriptions need their daemon upgraded). Changes made meanwhile are not reported.`
              : `${WORKSPACE_WATCH_ERROR_PREFIX}: its folder is missing or too large to watch. Changes made meanwhile are not reported.`;
          void flag(id, entry.error);
        },
      });
    }
  }

  private logTickError(lane: string, error: unknown): void {
    this.deps.log('warn', `resource subscription ${lane} tick failed`, {
      error: errorMessage(error),
    });
  }

  private async settings(): Promise<ResourceSubscriptionSettings> {
    if (this.settingsCache && this.settingsCache.expiresAt > Date.now()) {
      return this.settingsCache.value;
    }
    const value = await (this.deps.readSettings ?? readResourceSubscriptionSettings)();
    this.settingsCache = { value, expiresAt: Date.now() + 5_000 };
    return value;
  }

  private async resetResumeCursors(subscriptions: ResourceSubscription[]): Promise<void> {
    for (const subscription of subscriptions) {
      if (subscription.provider === 'github') continue;
      if (
        subscription.resourceType === 'change_request' ||
        subscription.resourceType === 'question_request' ||
        subscription.resourceType === 'custom_event' ||
        subscription.resourceType === 'channel' ||
        subscription.resourceType === 'workspace' ||
        subscription.resourceType === 'issue' ||
        subscription.resourceType === 'issues'
      )
        continue;
      if (subscription.resourceType === 'cron') {
        const config = cronSubscriptionConfig(subscription.resourceConfig);
        const schedule = normalizeCronSubscription(config.expression, config.timeZone);
        if (schedule.resourceId !== subscription.resourceId) {
          throw new Error(`cron subscription ${subscription.id} has inconsistent configuration`);
        }
        await this.deps.repository.updateNextEventAt(subscription.id, schedule.nextEventAt);
        continue;
      }
      const location = this.deps.repository.resolveChatResource(subscription.resourceId);
      if (!location) {
        await this.deps.repository.cancel(subscription.id, subscription.subscriber.chatId);
        continue;
      }
      try {
        const status = await this.deps.readChatStatus(location);
        await this.deps.repository.updateSubscriptionCursor(
          subscription.id,
          chatCursor(location, status),
        );
      } catch (error) {
        await this.deps.repository.updateSubscriptionCursor(subscription.id, {
          ...subscription.cursor,
          targetDroneId: location.droneId,
          targetChatName: location.chatName,
          needsBaseline: true,
          idleArmed: false,
          idleCauseId: '',
        });
        this.deps.log('warn', 'chat subscription resume baseline deferred', {
          subscriptionId: subscription.id,
          resourceId: subscription.resourceId,
          error: errorMessage(error),
        });
      }
    }
  }

  private async pollChats(): Promise<void> {
    const subscriptions = this.deps.repository
      .listActive('drone-hub')
      .filter((subscription) => subscription.resourceType === 'chat');
    for (const subscription of subscriptions) {
      try {
        const location = this.deps.repository.resolveChatResource(subscription.resourceId);
        if (!location) {
          await this.deps.repository.cancelActive(subscription.id, subscription.subscriber.chatId);
          continue;
        }
        const status = await this.deps.readChatStatus(location);
        const { cursor, events } = detectChatSubscriptionChanges(subscription, location, status);
        for (const event of events) await this.deps.repository.appendEvent(event);
        if (JSON.stringify(cursor) !== JSON.stringify(subscription.cursor)) {
          await this.deps.repository.updateSubscriptionCursor(subscription.id, cursor);
        }
      } catch (error) {
        this.deps.log('warn', 'chat subscription poll failed', {
          subscriptionId: subscription.id,
          resourceId: subscription.resourceId,
          error: errorMessage(error),
        });
      }
    }
  }

  private async pollCron(now: Date): Promise<void> {
    const dueByResource = new Map<string, ResourceSubscription>();
    for (const subscription of this.deps.repository.listDueCron(now)) {
      if (!dueByResource.has(subscription.resourceId)) {
        dueByResource.set(subscription.resourceId, subscription);
      }
    }
    for (const subscription of dueByResource.values()) {
      try {
        const config = cronSubscriptionConfig(subscription.resourceConfig);
        const occurrence = dueCronOccurrence(
          config,
          subscription.resourceId,
          subscription.nextEventAt ?? '',
          now,
        );
        if (!occurrence) continue;
        await this.deps.repository.appendCronOccurrence(
          cronOccurrenceEvent({
            resourceId: subscription.resourceId,
            config,
            occurrence,
            observedAt: now.toISOString(),
          }),
          occurrence.nextEventAt,
        );
      } catch (error) {
        this.deps.log('warn', 'cron subscription poll failed', {
          subscriptionId: subscription.id,
          resourceId: subscription.resourceId,
          error: errorMessage(error),
        });
      }
    }
  }

  private async pollGithub(signal: AbortSignal): Promise<void> {
    const subscriptions = this.deps.repository.listActive('github');
    const repositoryIds = new Set(
      subscriptions.map((subscription) =>
        subscription.resourceType === 'repository'
          ? subscription.resourceId
          : githubRepositoryIdFromPullRequest(subscription.resourceId),
      ),
    );
    if (repositoryIds.size === 0) return;
    const token = this.deps.pollGithubRepository ? null : await resolveGithubToken();
    for (const resourceId of repositoryIds) {
      const cursor = this.deps.repository.pollCursor('github', 'repository', resourceId);
      try {
        const result = await (this.deps.pollGithubRepository ?? pollGithubRepository)(
          resourceId,
          cursor,
          new Date(),
          { token, signal },
        );
        for (const event of result.events) await this.deps.repository.appendEvent(event);
        await this.deps.repository.setPollCursor({
          provider: 'github',
          resourceType: 'repository',
          resourceId,
          cursor: result.cursor,
        });
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        await this.deps.repository.setPollCursor({
          provider: 'github',
          resourceType: 'repository',
          resourceId,
          cursor: cursor ?? {},
          error: errorMessage(error),
        });
        this.deps.log('warn', 'GitHub subscription poll failed', {
          resourceId,
          error: errorMessage(error),
        });
      }
    }
  }

  private async deliver(
    batch: ResourceSubscriptionBatch,
    settings: ResourceSubscriptionSettings,
  ): Promise<void> {
    try {
      const currentSubscriber = this.resolveSubscriber(batch.subscriber.chatId);
      if (!currentSubscriber) {
        for (const subscriptionId of new Set(batch.items.map((item) => item.subscription.id))) {
          await this.deps.repository.cancel(subscriptionId, batch.subscriber.chatId);
        }
        throw new Error('subscribing conversation no longer exists');
      }
      const deliverableItems: ResourceSubscriptionBatch['items'] = [];
      const rejected: Array<{ deliveryId: string; error: string; permanent: boolean }> = [];
      const currentSubscriptions = new Map<string, ResourceSubscription | null>();
      const authorizationResults = new Map<string, Promise<boolean>>();
      for (const item of batch.items) {
        if (!currentSubscriptions.has(item.subscription.id)) {
          currentSubscriptions.set(
            item.subscription.id,
            this.deps.repository.get(item.subscription.id, currentSubscriber.chatId),
          );
        }
        const current = currentSubscriptions.get(item.subscription.id) ?? null;
        if (!current || current.status === 'cancelled') {
          rejected.push({
            deliveryId: item.deliveryId,
            error: 'subscription is no longer active',
            permanent: true,
          });
          continue;
        }
        if (current.status !== 'active' && current.status !== 'completed') {
          rejected.push({
            deliveryId: item.deliveryId,
            error: `subscription is ${current.status}`,
            permanent: false,
          });
          continue;
        }
        if (!current.events.includes(item.event.eventType)) {
          rejected.push({
            deliveryId: item.deliveryId,
            error: 'event is no longer selected by the subscription',
            permanent: true,
          });
          continue;
        }
        let deliveryEvent = item.event;
        try {
          const authorizationKey =
            current.resourceType === 'custom_event' ? `${current.id}:${item.event.id}` : `${current.id}:${item.event.eventType}`;
          if (!authorizationResults.has(authorizationKey)) {
            authorizationResults.set(
              authorizationKey,
              this.authorizeDelivery(current, currentSubscriber, item.event),
            );
          }
          const authorized = await authorizationResults.get(authorizationKey)!;
          const idleNotification = current.provider === 'drone-hub' &&
            current.resourceType === 'chat' && item.event.eventType === 'chat.idle';
          if (!authorized && idleNotification) {
            // Idle status is public to Hub conversations; transcript content still requires read access.
            // Sanitize at delivery so already-stored notifications are covered too.
            const { chatLabel, chatId, droneId, droneName, chatName } = item.event.providerContent;
            deliveryEvent = {
              ...item.event,
              providerContent: { chatLabel, chatId, droneId, droneName, chatName },
            };
          } else if (!authorized) {
            rejected.push({
              deliveryId: item.deliveryId,
              error: 'subscriber no longer has access to the resource',
              // Turning off a member's read access means it must not see these messages, even later.
              permanent: current.resourceType === 'channel' || current.resourceType === 'workspace',
            });
            continue;
          }
        } catch (error) {
          rejected.push({
            deliveryId: item.deliveryId,
            error: `resource authorization failed: ${errorMessage(error)}`,
            permanent: false,
          });
          continue;
        }
        const refreshed = this.deps.repository.get(current.id, currentSubscriber.chatId);
        if (!refreshed || (refreshed.status !== 'active' && refreshed.status !== 'completed')) {
          rejected.push({
            deliveryId: item.deliveryId,
            error: 'subscription changed while delivery authorization was checked',
            permanent: refreshed?.status === 'cancelled',
          });
          continue;
        }
        if (
          !refreshed.events.includes(item.event.eventType) ||
          (refreshed.resourceType === 'custom_event' &&
            !customEventMatchesSource(refreshed.resourceConfig, item.event))
        ) {
          rejected.push({
            deliveryId: item.deliveryId,
            error: 'event is no longer selected by the subscription',
            permanent: true,
          });
          continue;
        }
        deliverableItems.push({ ...item, event: deliveryEvent, subscription: refreshed });
      }
      if (rejected.length > 0) {
        await this.deps.repository.releaseRejectedBatchItems({
          batchId: batch.id,
          rejected,
          remainingDeliveryIds: deliverableItems.map((item) => item.deliveryId),
          retryLimit: settings.deliveryRetryLimit,
        });
      }
      if (deliverableItems.length === 0) {
        this.deps.log('warn', 'resource subscription batch had no deliverable events', {
          batchId: batch.id,
          subscriberChatId: currentSubscriber.chatId,
          rejectedEventCount: rejected.length,
        });
        return;
      }
      const deliverableBatch = { ...batch, items: deliverableItems };
      await this.deps.repository.updateSubscriberLocation(batch.id, currentSubscriber);
      if (!this.deps.repository.isBatchProcessing(batch.id)) {
        this.deps.log('info', 'resource subscription batch stopped before prompt enqueue', {
          batchId: batch.id,
          subscriberChatId: currentSubscriber.chatId,
        });
        return;
      }
      const prompt = renderSubscriptionPrompt(deliverableBatch);
      const session = this.sessionSubscribers.get(currentSubscriber.chatId);
      if (session) {
        await session.deliver({
          prompt,
          messageId: batch.promptId,
          deliveryMode: resourceSubscriptionDeliveryMode(settings, deliverableItems[0]!.event.eventType),
        });
        await this.deps.repository.completeBatch(batch.id);
        return;
      }
      // A session can close while authorization or repository writes are pending.
      if (!this.deps.repository.resolveChatResource(currentSubscriber.chatId)) {
        throw new Error('subscribing conversation no longer exists');
      }
      const queue = getPromptQueueRepository();
      if (!queue) throw new Error('prompt queue is unavailable');
      await queue.enqueue({
        droneId: currentSubscriber.droneId,
        chatName: currentSubscriber.chatName,
        submissionSource: 'subscription',
        idempotencyKey: `subscription-batch:${batch.id}`,
        eventRunLimit: {
          subscriberChatId: currentSubscriber.chatId,
          maxRuns: settings.maxAutomatedRunsPerConversationPerHour,
        },
        prompt: {
          id: batch.promptId,
          eventBundle: {
            events: subscriptionPromptEvents(deliverableBatch),
            maxEvents: settings.maxEventsPerPrompt,
          },
          at: new Date().toISOString(),
          prompt,
          deliveryMode: resourceSubscriptionDeliveryMode(
            settings,
            deliverableItems[0]!.event.eventType,
          ),
          state: 'queued',
        },
      });
      await this.deps.repository.completeBatch(batch.id);
      this.deps.wakePromptQueue(currentSubscriber.droneId, currentSubscriber.chatName);
      this.deps.log('info', 'resource subscription batch queued', {
        batchId: batch.id,
        subscriberChatId: currentSubscriber.chatId,
        eventCount: deliverableItems.length,
      });
    } catch (error) {
      if (error instanceof EventRunLimitError) {
        await this.deps.repository.deferRateLimitedBatch(batch.id);
        return;
      }
      await this.deps.repository.failBatch(
        batch.id,
        errorMessage(error),
        settings.deliveryRetryLimit,
      );
    } finally {
      hubChangeEvents.emitResourceDeliveryChange();
    }
  }
}

export function chatResourceSubscriptionLabel(location: ChatResourceLocation): string {
  const droneName = String(location.droneName ?? '').trim() || location.droneId;
  const onlyDefaultChat = location.chatName === 'default' && location.droneChatCount === 1;
  return onlyDefaultChat ? droneName : `${droneName} / ${location.chatName}`;
}

export async function cancelOrphanedResourceSubscriptions(
  repository: Pick<
    ResourceSubscriptionRepository,
    'listActive' | 'resolveChatResource' | 'cancelActive'
  >,
  log: ResourceSubscriptionServiceDependencies['log'],
  resolveSubscriber: (chatId: string) => ChatResourceLocation | null = (id) => repository.resolveChatResource(id),
): Promise<void> {
  const subscriptions = repository.listActive();
  const subscriberExists = new Map<string, boolean>();
  for (const subscription of subscriptions) {
    const chatId = subscription.subscriber.chatId;
    if (!subscriberExists.has(chatId)) {
      subscriberExists.set(chatId, Boolean(resolveSubscriber(chatId)));
    }
    if (subscriberExists.get(chatId)) continue;
    const cancelled = await repository.cancelActive(subscription.id, chatId);
    if (cancelled?.status === 'cancelled') {
      log('info', 'cancelled resource subscription for deleted conversation', {
        subscriptionId: subscription.id,
        subscriberChatId: chatId,
      });
    }
  }
}

function normalizeSubscriber(
  input: ResourceSubscriptionSubscriber,
): ResourceSubscriptionSubscriber {
  const chatId = String(input.chatId ?? '').trim();
  const droneId = String(input.droneId ?? '').trim();
  const chatName = String(input.chatName ?? '').trim() || 'default';
  if (!chatId || !droneId)
    throw new Error('subscriptions require a DroneHub conversation identity');
  return { chatId, droneId, chatName };
}

function normalizeResource(
  provider: ResourceSubscriptionProvider,
  resourceType: ResourceSubscriptionType,
  resourceId: string,
): {
  provider: ResourceSubscriptionProvider;
  resourceType: ResourceSubscriptionType;
  resourceId: string;
} {
  if (provider === 'drone-hub' && resourceType === 'chat') {
    const id = String(resourceId ?? '').trim();
    if (!id) throw new Error('DroneHub chat resource ID is required');
    return { provider, resourceType, resourceId: id };
  }
  if (provider === 'drone-hub' && resourceType === 'change_request') {
    return {
      provider,
      resourceType,
      resourceId: normalizeChangeRequestSubscriptionId(resourceId),
    };
  }
  if (provider === 'drone-hub' && resourceType === 'issue') {
    return { provider, resourceType, resourceId: normalizeIssueSubscriptionId(resourceId) };
  }
  if (provider === 'drone-hub' && resourceType === 'issues') {
    return { provider, resourceType, resourceId: normalizeIssuesScopeSubscriptionId(resourceId) };
  }
  if (provider === 'drone-hub' && resourceType === 'workspace') {
    const id = String(resourceId ?? '').trim();
    if (!id) throw new Error('workspace ID is required (see list_workspaces)');
    return { provider, resourceType, resourceId: id };
  }
  if (provider === 'github' && resourceType === 'repository') {
    return { provider, resourceType, resourceId: normalizeGithubRepositoryId(resourceId) };
  }
  if (provider === 'github' && resourceType === 'pull_request') {
    return { provider, resourceType, resourceId: normalizeGithubPullRequestId(resourceId) };
  }
  throw new Error(`unsupported subscription resource: ${provider}/${resourceType}`);
}

function normalizeEvents(
  provider: ResourceSubscriptionProvider,
  resourceType: ResourceSubscriptionType,
  raw: ResourceSubscriptionEventType[],
): ResourceSubscriptionEventType[] {
  const capability = resourceSubscriptionCapability(provider, resourceType);
  if (!capability)
    throw new Error(`unsupported subscription resource: ${provider}/${resourceType}`);
  const supported = new Set<ResourceSubscriptionEventType>(capability.supportedEvents);
  const events = [...new Set((raw ?? []).map(String))].filter(
    (event): event is ResourceSubscriptionEventType =>
      supported.has(event as ResourceSubscriptionEventType),
  );
  if (events.length === 0) {
    throw new Error(`at least one supported event is required: ${[...supported].join(', ')}`);
  }
  if (events.length !== new Set(raw ?? []).size) {
    const unsupported = [...new Set(raw ?? [])].filter((event) => !supported.has(event));
    if (unsupported.length > 0) throw new Error(`unsupported events: ${unsupported.join(', ')}`);
  }
  return events;
}

function changeRequestNumber(resourceId: string): number {
  return Number(normalizeChangeRequestSubscriptionId(resourceId));
}

function chatCursor(
  location: ChatResourceLocation,
  status: ChatSubscriptionStatus,
): Record<string, any> {
  return {
    targetDroneId: location.droneId,
    targetChatName: location.chatName,
    lastIdle: status.idle,
    idleArmed: !status.idle,
    lastLatestId: String(status.latest?.id ?? '').trim(),
    idleCauseId: status.idle
      ? ''
      : String(status.latest?.id ?? '').trim() ||
        validIso(status.latest?.at, '') ||
        `cycle-${crypto.randomUUID()}`,
    lastFailureId:
      status.latest?.status === 'failed'
        ? String(status.latest?.id ?? '').trim()
        : '',
    seenQuestionIds: pendingQuestionIds(status),
  };
}

function pendingQuestionIds(status: ChatSubscriptionStatus): string[] {
  return (status.pendingQuestions ?? []).map((request) => request.requestId);
}

function normalizeChatCursor(
  raw: Record<string, unknown>,
  location: ChatResourceLocation,
  status: ChatSubscriptionStatus,
): Record<string, any> {
  if (typeof raw?.idleArmed !== 'boolean') return chatCursor(location, status);
  return {
    ...raw,
    targetDroneId: location.droneId,
    targetChatName: location.chatName,
    idleArmed: raw.idleArmed === true,
    lastIdle: raw.lastIdle === true,
    lastLatestId: String(raw.lastLatestId ?? '').trim(),
    idleCauseId: String(raw.idleCauseId ?? '').trim(),
    lastFailureId: String(raw.lastFailureId ?? '').trim(),
    // Cursors from before question events existed treat current questions as already seen.
    seenQuestionIds: Array.isArray(raw.seenQuestionIds)
      ? raw.seenQuestionIds.map((id) => String(id))
      : pendingQuestionIds(status),
  };
}

export function detectChatSubscriptionChanges(
  subscription: ResourceSubscription,
  location: ChatResourceLocation,
  status: ChatSubscriptionStatus,
): { cursor: Record<string, any>; events: ResourceEvent[] } {
  if (subscription.cursor.needsBaseline === true) {
    return { cursor: chatCursor(location, status), events: [] };
  }
  const cursor = normalizeChatCursor(subscription.cursor, location, status);
  const events: ResourceEvent[] = [];
  const latestId = String(status.latest?.id ?? '').trim();
  const latestFailed =
    status.latest?.status === 'failed' && latestId;
  if (
    latestFailed &&
    cursor.lastFailureId !== latestId &&
    subscription.events.includes('chat.failed')
  ) {
    events.push(chatEvent(subscription, location, status, 'chat.failed', latestId));
    cursor.lastFailureId = latestId;
  }

  const seenQuestionIds = new Set<string>(cursor.seenQuestionIds);
  if (subscription.events.includes('chat.questions_asked')) {
    for (const request of status.pendingQuestions ?? []) {
      if (!seenQuestionIds.has(request.requestId)) {
        events.push(chatQuestionsEvent(subscription, location, request));
      }
    }
  }
  // Only open requests are kept; request ids are never reused, so this stays bounded.
  cursor.seenQuestionIds = pendingQuestionIds(status);

  if (!status.idle) {
    cursor.idleArmed = true;
    cursor.idleCauseId =
      latestId ||
      validIso(status.latest?.at, '') ||
      cursor.idleCauseId ||
      `cycle-${crypto.randomUUID()}`;
  }
  if (
    status.idle &&
    cursor.idleArmed &&
    status.reason !== 'latest_user_failed' &&
    subscription.events.includes('chat.idle')
  ) {
    events.push(
      chatEvent(
        subscription,
        location,
        status,
        'chat.idle',
        cursor.idleCauseId || latestId || `cycle-${subscription.id}`,
      ),
    );
    cursor.idleArmed = false;
    cursor.idleCauseId = '';
  }
  cursor.lastIdle = status.idle;
  cursor.lastLatestId = latestId;
  return { cursor, events };
}

function chatQuestionsEvent(
  subscription: ResourceSubscription,
  location: ChatResourceLocation,
  request: ChatPendingQuestions,
): ResourceEvent {
  const chatLabel = chatResourceSubscriptionLabel(location);
  return {
    id: crypto.randomUUID(),
    providerEventId: `drone-hub:${subscription.resourceId}:chat.questions_asked:${request.requestId}`,
    provider: 'drone-hub',
    resourceType: 'chat',
    resourceId: subscription.resourceId,
    parentResourceId: null,
    eventType: 'chat.questions_asked',
    occurredAt: validIso(request.createdAt, new Date().toISOString()),
    summary: `${chatLabel} asked ${request.questions.length === 1 ? 'a question' : `${request.questions.length} questions`}.`,
    providerContent: {
      chatLabel,
      chatId: location.chatId,
      droneId: location.droneId,
      droneName: String(location.droneName ?? '').trim() || location.droneId,
      chatName: location.chatName,
      requestId: request.requestId,
      questions: request.questions,
      answerWith:
        'Use read_chat to see the full questions and answer_questions to reply, or leave them for the user.',
    },
  };
}

function chatEvent(
  subscription: ResourceSubscription,
  location: ChatResourceLocation,
  status: ChatSubscriptionStatus,
  eventType: 'chat.idle' | 'chat.failed',
  causeId: string,
): ResourceEvent {
  const occurredAt = validIso(status.latest?.at, new Date().toISOString());
  const chatLabel = chatResourceSubscriptionLabel(location);
  const latestMessage = String(status.latest?.text ?? '').slice(0, CHAT_IDLE_PREVIEW_CHARS);
  const latestMessageLength = Math.max(
    String(status.latest?.text ?? '').length,
    status.latest?.textOriginalLength ?? 0,
  );
  return {
    id: crypto.randomUUID(),
    providerEventId: `drone-hub:${subscription.resourceId}:${eventType}:${causeId}`,
    provider: 'drone-hub',
    resourceType: 'chat',
    resourceId: subscription.resourceId,
    parentResourceId: null,
    eventType,
    occurredAt,
    summary:
      eventType === 'chat.idle'
        ? `${chatLabel} became idle.`
        : `${chatLabel} failed its latest run.`,
    providerContent: {
      chatLabel,
      chatId: location.chatId,
      droneId: location.droneId,
      droneName: String(location.droneName ?? '').trim() || location.droneId,
      chatName: location.chatName,
      latestMessage,
      latestMessageId: String(status.latest?.id ?? '').trim() || null,
      ...(latestMessageLength > latestMessage.length
        ? {
            latestMessageTruncated: true,
            latestMessageOriginalLength: latestMessageLength,
            readFullMessage: `latestMessage is a preview. Use read_chat with limit=1 and maxCharsPerField=${CHAT_MESSAGE_MAX_CHARS} for the full reply.`,
          }
        : {}),
      reason: status.reason,
      ...(eventType === 'chat.idle' && status.pendingQuestions?.length
        ? {
            pendingQuestionRequestIds: pendingQuestionIds(status),
            pendingQuestionsHint:
              'The chat is waiting on unanswered questions. Use read_chat to see them and answer_questions to reply.',
          }
        : {}),
    },
  };
}

export function renderSubscriptionPrompt(batch: ResourceSubscriptionBatch): string {
  return renderEventNotificationPrompt({
    events: subscriptionPromptEvents(batch),
  });
}

function subscriptionPromptEvents(batch: ResourceSubscriptionBatch) {
  return batch.items.map((item) => ({
    deliveryId: item.deliveryId,
    providerContentBudget: Math.max(1_000, Math.floor(60_000 / batch.items.length)),
    provider: item.event.provider,
    resourceType: item.event.resourceType,
    resourceId: item.event.resourceId,
    eventType: item.event.eventType,
    occurredAt: item.event.occurredAt,
    // Channel guidance follows the current Hub, not the text stored when the chat subscribed.
    intent: item.event.resourceType === 'channel' ? CHANNEL_SUBSCRIPTION_INTENT : item.subscription.intent,
    summary: item.event.summary,
    providerContent:
      item.event.resourceType === 'channel'
        ? channelEventContentForAgent(item.event.providerContent)
        : item.event.resourceType === 'workspace'
          ? workspaceEventContentForSubscriber(item.event.providerContent, item.subscription.resourceConfig)
          : item.event.providerContent,
  }));
}

function validIso(raw: unknown, fallback: string): string {
  const value = String(raw ?? '').trim();
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : fallback;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
