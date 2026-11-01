import type {
  ChangeRequestDomainEvent,
  ChangeRequestDomainEventType,
} from '../change-requests/change-request-events';
import type { ChangeRequestView } from '../change-requests/change-request-types';
import type { ResourceEvent } from './resource-subscription-types';

export const CHANGE_REQUEST_SUBSCRIPTION_EVENTS = [
  'change_request.updated',
  'change_request.merged',
  'change_request.closed',
  'change_request.comment.created',
  'change_request.comment.edited',
  'change_request.stack_updated',
] as const;

export type ChangeRequestSubscriptionEventType =
  (typeof CHANGE_REQUEST_SUBSCRIPTION_EVENTS)[number];

export type ChangeRequestSubscriptionTarget = Pick<
  ChangeRequestView,
  'number' | 'stateVersion' | 'status' | 'droneId' | 'droneName' | 'title'
>;

export function normalizeChangeRequestSubscriptionId(raw: unknown): string {
  const value = String(raw ?? '')
    .trim()
    .replace(/^#/, '');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0 || String(number) !== value) {
    throw new Error('change request resource ID must be a positive integer');
  }
  return String(number);
}

export function changeRequestSubscriptionLabel(
  request: Pick<ChangeRequestSubscriptionTarget, 'number' | 'title'>,
): string {
  return `#${request.number} ${request.title}`.trim();
}

export function isChangeRequestSubscriptionEvent(
  eventType: ChangeRequestDomainEventType,
): eventType is ChangeRequestSubscriptionEventType {
  return CHANGE_REQUEST_SUBSCRIPTION_EVENTS.includes(
    eventType as ChangeRequestSubscriptionEventType,
  );
}

export function changeRequestSubscriptionEvent(event: ChangeRequestDomainEvent): ResourceEvent {
  if (!isChangeRequestSubscriptionEvent(event.eventType)) {
    throw new Error(`unsupported change request subscription event: ${event.eventType}`);
  }
  const request = event.request;
  return {
    id: event.id,
    providerEventId: event.comment
      ? `drone-hub:change-request:${event.requestNumber}:comment:${event.comment.commentId}${
          event.eventType === 'change_request.comment.edited' ? `:edited:${event.occurredAt}` : ''
        }`
      : `drone-hub:change-request:${event.requestNumber}:v${event.stateVersion}:${event.eventType}`,
    provider: 'drone-hub',
    resourceType: 'change_request',
    resourceId: String(event.requestNumber),
    parentResourceId: null,
    eventType: event.eventType,
    occurredAt: event.occurredAt,
    summary: changeRequestEventSummary(event),
    providerContent: {
      ...(event.comment
        ? {
            comment: event.comment,
            // The chat that wrote the comment; it is not told about its own comments or edits.
            authorChatId: event.comment.author.kind === 'chat' ? event.comment.author.id : null,
          }
        : {}),
      ...(event.stack ? { stack: event.stack } : {}),
      requestNumber: event.requestNumber,
      // The request's own chat: reply subscriptions wake on its comments and a person's.
      requestChatId: request.chatId,
      stateVersion: event.stateVersion,
      title: request.title,
      description: request.description,
      status: request.status,
      revision: request.revision,
      droneId: request.droneId,
      droneName: request.droneName,
      chatName: request.chatName,
      destinationBranch: request.destinationBranch,
      destination: request.destination,
      updatedAt: request.updatedAt,
      mergedAt: request.mergedAt,
      closedAt: request.closedAt,
      mergedBy: request.mergedBy,
      mergeCommitSha: request.mergeCommitSha,
      lastError: request.lastError,
      githubMirror: request.githubMirror,
      stale: request.stale,
      conflicted: request.conflicted,
      destinationExists: request.destinationExists,
      destinationSha: request.destinationSha,
      conflictFiles: request.conflictFiles,
      lineStats: request.lineStats ?? null,
    },
  };
}

function changeRequestEventSummary(event: ChangeRequestDomainEvent): string {
  const requestNumber = event.requestNumber;
  if (event.eventType === 'change_request.merged') return `Change request #${requestNumber} was merged.`;
  if (event.eventType === 'change_request.closed') return `Change request #${requestNumber} was closed.`;
  if (event.eventType === 'change_request.comment.created' && event.comment) {
    const { anchor, author, replyTo } = event.comment;
    const where =
      anchor.kind === 'lines'
        ? ` on ${anchor.path}:${anchor.startLine}${anchor.endLine !== anchor.startLine ? `-${anchor.endLine}` : ''}`
        : anchor.kind === 'file'
          ? ` on ${anchor.path}`
          : '';
    return `${author.label} ${replyTo ? 'replied' : 'commented'}${where} in change request #${requestNumber}.`;
  }
  if (event.eventType === 'change_request.comment.edited' && event.comment) {
    const { author, replyTo } = event.comment;
    return `${author.label} edited ${replyTo ? 'a reply' : 'a comment'} in change request #${requestNumber}.`;
  }
  if (event.eventType === 'change_request.stack_updated' && event.stack) {
    const { reason, otherRequest, revision } = event.stack;
    return reason === 'parent_refreshed'
      ? `#${otherRequest}, stacked on change request #${requestNumber}, landed into its source branch; #${requestNumber} now includes it as revision ${revision}.`
      : `#${otherRequest}, which change request #${requestNumber} was stacked on, landed; #${requestNumber} moved onto ${event.request.destination.branch} as revision ${revision}.`;
  }
  return `Change request #${requestNumber} was updated.`;
}
