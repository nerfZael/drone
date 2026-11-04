export const RESOURCE_SUBSCRIPTION_EVENTS = [
  'chat.idle',
  'chat.failed',
  'chat.questions_asked',
  'pull_request.opened',
  'pull_request.comment.created',
  'pull_request.merged',
  'pull_request.closed',
  'change_request.updated',
  'change_request.merged',
  'change_request.closed',
  'change_request.comment.created',
  'change_request.comment.edited',
  'change_request.stack_updated',
  'cron.triggered',
  'question_request.resolved',
  'custom.emitted',
  'channel.message',
  'channel.mention',
  'channel.direct_from_user',
  'workspace.files_changed',
  'issue.created',
  'issue.updated',
  'issue.status_changed',
  'issue.comment.created',
] as const;

export type ResourceSubscriptionEventType = (typeof RESOURCE_SUBSCRIPTION_EVENTS)[number];
export type ResourceSubscriptionProvider = 'drone-hub' | 'github';
export type ResourceSubscriptionType =
  | 'chat'
  | 'repository'
  | 'pull_request'
  | 'change_request'
  | 'cron'
  | 'question_request'
  | 'custom_event'
  | 'channel'
  | 'workspace'
  | 'issue'
  | 'issues';
export type ResourceSubscriptionStatus = 'active' | 'completed' | 'cancelled' | 'paused';
export const RESOURCE_SUBSCRIPTION_PAUSE_REASONS = [
  'subscriber_chat_trashed',
  'resource_chat_trashed',
  'subscriber_drone_trashed',
  'resource_drone_trashed',
] as const;
export type ResourceSubscriptionPauseReason = (typeof RESOURCE_SUBSCRIPTION_PAUSE_REASONS)[number];

export function parseResourceSubscriptionPauseReasons(
  raw: unknown,
): ResourceSubscriptionPauseReason[] {
  try {
    const value = JSON.parse(String(raw ?? ''));
    if (!Array.isArray(value)) return [];
    const supported = new Set<string>(RESOURCE_SUBSCRIPTION_PAUSE_REASONS);
    return [
      ...new Set(
        value.map((item) => String(item ?? '').trim()).filter((item) => supported.has(item)),
      ),
    ] as ResourceSubscriptionPauseReason[];
  } catch {
    return [];
  }
}

export type ResourceSubscriptionSubscriber = {
  chatId: string;
  droneId: string;
  chatName: string;
};

export type ResourceSubscription = {
  id: string;
  subscriber: ResourceSubscriptionSubscriber;
  provider: ResourceSubscriptionProvider;
  resourceType: ResourceSubscriptionType;
  resourceId: string;
  /** Human-readable, request-time label. It is never used as the durable resource identity. */
  resourceLabel?: string;
  /** Request-time target metadata used to present legacy generated intent without internal IDs. */
  resourceDroneId?: string;
  resourceChatName?: string;
  resourceRef: string;
  resourceConfig: Record<string, unknown>;
  events: ResourceSubscriptionEventType[];
  intent: string;
  status: ResourceSubscriptionStatus;
  pauseReasons: ResourceSubscriptionPauseReason[];
  cursor: Record<string, unknown>;
  nextEventAt: string | null;
  /**
   * Quiet period chosen for this subscription: its events are held until none has arrived for this long
   * (and never longer than RESOURCE_SUBSCRIPTION_SETTLE_MAX_WAIT_FACTOR times it). Null uses the Hub's batch window.
   */
  settleMs: number | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  lastError: string | null;
};

export type ResourceEvent = {
  id: string;
  providerEventId: string;
  provider: ResourceSubscriptionProvider;
  resourceType: ResourceSubscriptionType;
  resourceId: string;
  parentResourceId: string | null;
  eventType: ResourceSubscriptionEventType;
  occurredAt: string;
  summary: string;
  providerContent: Record<string, unknown>;
};

export type ResourceSubscriptionDeliveryMode = 'queue' | 'asap';

export type ResourceSubscriptionSettings = {
  enabled: boolean;
  deliveryMode: ResourceSubscriptionDeliveryMode;
  eventDeliveryModes: Partial<
    Record<ResourceSubscriptionEventType, ResourceSubscriptionDeliveryMode>
  >;
  githubPollingIntervalMs: number;
  batchWindowMs: number;
  maxEventsPerPrompt: number;
  maxActiveSubscriptionsPerConversation: number;
  maxAutomatedRunsPerConversationPerHour: number;
  deliveryRetryLimit: number;
  terminalEventRetentionDays: number;
  deliveryRetentionDays: number;
};

export const DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS: ResourceSubscriptionSettings = {
  enabled: true,
  deliveryMode: 'queue',
  eventDeliveryModes: {},
  githubPollingIntervalMs: 60_000,
  batchWindowMs: 15_000,
  maxEventsPerPrompt: 30,
  maxActiveSubscriptionsPerConversation: 50,
  maxAutomatedRunsPerConversationPerHour: 100,
  deliveryRetryLimit: 10,
  terminalEventRetentionDays: 30,
  deliveryRetentionDays: 30,
};

export const RESOURCE_SUBSCRIPTION_SETTLE_MAX_MS = 60 * 60_000;
/** Events that keep arriving still go out once the oldest held one has waited this many quiet periods. */
export const RESOURCE_SUBSCRIPTION_SETTLE_MAX_WAIT_FACTOR = 4;

/** A settle time in seconds as the tools take it, in whole milliseconds; null and undefined pass through. */
export function normalizeSettleSeconds(raw: unknown): number | null | undefined {
  if (raw === undefined || raw === null) return raw as null | undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error('settleSeconds must be a number of seconds, 0 or more');
  const ms = Math.round(seconds * 1_000);
  if (ms > RESOURCE_SUBSCRIPTION_SETTLE_MAX_MS) {
    throw new Error(`settleSeconds can be at most ${RESOURCE_SUBSCRIPTION_SETTLE_MAX_MS / 1_000}`);
  }
  return ms;
}

export function resourceRef(
  provider: ResourceSubscriptionProvider,
  resourceType: ResourceSubscriptionType,
  resourceId: string,
): string {
  return `${provider}:${resourceType}:${resourceId}`;
}
