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
  // Someone changed the text of their comment; the event carries the old and the new text.
  'change_request.comment.edited',
  // A revision the stack caused: a parent refreshed after a child landed, or a child moved after its parent landed.
  'change_request.stack_updated',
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
  /** Set on change_request.comment.created and change_request.comment.edited. */
  comment?: ChangeRequestCommentEventDetail;
  /** Set on change_request.stack_updated. */
  stack?: ChangeRequestStackEventDetail;
};

export type ChangeRequestStackEventDetail = {
  /** parent_refreshed: a request stacked on this one landed into its source branch. restacked: the request this one was stacked on landed, and this one moved onto its destination. */
  reason: 'parent_refreshed' | 'restacked';
  /** The other request: the child that landed, or the parent that landed. */
  otherRequest: number;
  /** The revision the stack added. */
  revision: number;
};

export type ChangeRequestCommentEventDetail = {
  commentId: string;
  threadId: string;
  replyTo: string | null;
  revision: number;
  anchor: ChangeRequestCommentAnchor;
  body: string;
  /** Set on change_request.comment.edited: the text the edit replaced. */
  previousBody?: string;
  author: ChangeRequestActor;
  /** Chats with a live comment in the thread, this one included; reply subscriptions wake only them. */
  threadChatIds?: string[];
  /** Chats the comment mentions (`[@name](chat://id)`); mention subscriptions wake only them. */
  mentionedChatIds?: string[];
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
