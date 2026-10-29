import crypto from 'node:crypto';

import type {
  ChangeRequestActor,
  ChangeRequestAssessment,
  ChangeRequestCommentAnchor,
  ChangeRequestLineStats,
  ChangeRequestRecord,
} from './change-request-types';

export const CHANGE_REQUEST_DOMAIN_EVENT_TYPES = [
  'change_request.created',
  'change_request.updated',
  'change_request.merged',
  'change_request.closed',
  'change_request.comment.created',
  // Internal: a comment was edited or deleted, or a thread resolved. Refreshes open views; never a subscription event.
  'change_request.comments.changed',
] as const;

export type ChangeRequestDomainEventType = (typeof CHANGE_REQUEST_DOMAIN_EVENT_TYPES)[number];

export type ChangeRequestDomainEvent = {
  id: string;
  requestNumber: number;
  stateVersion: number;
  eventType: ChangeRequestDomainEventType;
  occurredAt: string;
  request: ChangeRequestRecord &
    Partial<ChangeRequestAssessment> & { lineStats?: ChangeRequestLineStats | null };
  /** Set on change_request.comment.created. */
  comment?: ChangeRequestCommentEventDetail;
};

export type ChangeRequestCommentEventDetail = {
  commentId: string;
  threadId: string;
  replyTo: string | null;
  revision: number;
  anchor: ChangeRequestCommentAnchor;
  body: string;
  author: ChangeRequestActor;
};

export function createChangeRequestDomainEvent(
  request: ChangeRequestRecord,
  eventType: ChangeRequestDomainEventType,
  occurredAt: string,
): ChangeRequestDomainEvent {
  return {
    id: crypto.randomUUID(),
    requestNumber: request.number,
    stateVersion: request.stateVersion,
    eventType,
    occurredAt,
    request,
  };
}

export function changeRequestEventTypeForStatus(
  status: ChangeRequestRecord['status'],
): Exclude<ChangeRequestDomainEventType, 'change_request.created'> {
  if (status === 'merged') return 'change_request.merged';
  if (status === 'closed') return 'change_request.closed';
  return 'change_request.updated';
}
