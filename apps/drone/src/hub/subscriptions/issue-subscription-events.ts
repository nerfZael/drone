import crypto from 'node:crypto';
import { ISSUE_STATUS_LABELS, issueReference, issueScopeKey, parseIssueReference } from '@drone/hub-model';
import type { IssueDomainEvent } from '../issues/issue-service';
import type { ResourceEvent, ResourceSubscriptionEventType } from './resource-subscription-types';

/** One issue (resourceType issue, resourceId its number or I-12). */
export const ISSUE_SUBSCRIPTION_EVENTS = ['issue.updated', 'issue.status_changed', 'issue.comment.created'] as const;
/** Issues of a scope (resourceType issues, resourceId all, profile, repo:<root> or topic:<id>). */
export const ISSUES_SUBSCRIPTION_EVENTS = ['issue.created', 'issue.status_changed'] as const;

export function normalizeIssueSubscriptionId(raw: unknown): string {
  const number = parseIssueReference(raw);
  if (!number) {
    throw new Error('issue resource ID is an issue number, like 12 or I-12');
  }
  return String(number);
}

export function normalizeIssuesScopeSubscriptionId(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (value === 'all' || value === 'profile') return value;
  if (/^repo:.+/.test(value) || /^topic:.+/.test(value)) return value;
  throw new Error('issues resource ID is all, profile, repo:<repository root> or topic:<topic id>');
}

/** The resource events one issue change makes: on the issue itself, its scope, and all issues. */
export function issueResourceEvents(event: IssueDomainEvent): ResourceEvent[] {
  const { issue, actor } = event;
  const reference = issueReference(issue.number);
  // Agents read these: "you" would be them.
  const who = actor.kind === 'user' ? 'The user' : actor.label || 'An agent chat';
  const content: Record<string, unknown> = {
    number: issue.number,
    reference,
    title: issue.title,
    status: issue.status,
    scope: issue.scope,
    createdBy: issue.createdBy,
    assignee: issue.assignee,
    actor,
    // The chat that made the change; it is not told about its own changes.
    actorChatId: actor.kind === 'chat' ? actor.id : null,
    updatedAt: issue.updatedAt,
  };
  const out: Array<{ type: ResourceSubscriptionEventType; scoped: boolean; summary: string; extra?: Record<string, unknown> }> = [];
  if (event.kind === 'created') {
    out.push({ type: 'issue.created', scoped: true, summary: `${who} logged ${reference}: ${issue.title}`, extra: { description: issue.description } });
  } else if (event.kind === 'comment') {
    out.push({
      type: 'issue.comment.created',
      scoped: false,
      summary: `${who} ${event.comment.replyTo ? 'replied' : 'commented'} on ${reference}.`,
      extra: { comment: event.comment },
    });
  } else {
    if (event.changed.includes('status')) {
      out.push({
        type: 'issue.status_changed',
        scoped: true,
        summary: `${who} moved ${reference} from ${ISSUE_STATUS_LABELS[event.previousStatus]} to ${ISSUE_STATUS_LABELS[issue.status]}.`,
        extra: { previousStatus: event.previousStatus },
      });
    }
    const other = event.changed.filter((kind) => kind !== 'status');
    if (other.length) {
      out.push({
        type: 'issue.updated',
        scoped: false,
        summary: `${who} changed the ${other.join(', ')} of ${reference}.`,
        extra: { changed: other, description: issue.description },
      });
    }
  }
  const events: ResourceEvent[] = [];
  for (const item of out) {
    const targets: Array<{ resourceType: 'issue' | 'issues'; resourceId: string }> = [];
    if (item.type !== 'issue.created') targets.push({ resourceType: 'issue', resourceId: String(issue.number) });
    if (item.scoped) {
      targets.push({ resourceType: 'issues', resourceId: issueScopeKey(issue.scope) });
      targets.push({ resourceType: 'issues', resourceId: 'all' });
    }
    const occurrence = crypto.randomUUID();
    for (const target of targets) {
      events.push({
        id: crypto.randomUUID(),
        providerEventId: `drone-hub:issue:${issue.number}:${item.type}:${target.resourceType}:${target.resourceId}:${occurrence}`,
        provider: 'drone-hub',
        resourceType: target.resourceType,
        resourceId: target.resourceId,
        parentResourceId: null,
        eventType: item.type,
        occurredAt: event.at,
        summary: item.summary,
        providerContent: { ...content, ...item.extra },
      });
    }
  }
  return events;
}
