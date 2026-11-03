import React from 'react';
import { create } from 'zustand';
import type {
  DiscussionCommentVersion,
  DiscussionThread,
  IssueEvent,
  IssueRecord,
  IssueScope,
  IssueStatus,
} from '@drone/hub-model';
import { requestJson } from '../http';
import { subscribeDesktopEvents } from '../app/desktop-events';

/** The Hub's Issues API (apps/drone/src/hub/issues/issue-routes.ts), as the user. */

export type IssueMention = {
  issueNumber: number;
  sourceKind: 'issue' | 'issue-comment' | 'channel' | 'change-request' | 'chat';
  sourceId: string;
  sourceLabel: string;
  source: Record<string, unknown>;
  at: string;
};

export type IssueDetail = {
  issue: IssueRecord;
  events: IssueEvent[];
  threads: DiscussionThread[];
  mentions: IssueMention[];
  home: { workspaceId: string; root: string };
};

export type IssueFilters = {
  statuses: IssueStatus[];
  /** Scope keys (issueScopeKey); empty: every scope. */
  scopes: string[];
  createdBy: string;
  assignee: string;
  query: string;
};

const post = <T>(url: string, body: unknown = {}) =>
  requestJson<T>(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const issuesApi = {
  list: (filters: IssueFilters, limit = 200) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (filters.statuses.length) params.set('status', filters.statuses.join(','));
    if (filters.scopes.length) params.set('scope', filters.scopes.join(','));
    if (filters.createdBy) params.set('createdBy', filters.createdBy);
    if (filters.assignee) params.set('assignee', filters.assignee);
    if (filters.query.trim()) params.set('q', filters.query.trim());
    return requestJson<{ issues: IssueRecord[]; total: number }>(`/api/issues?${params}`);
  },
  detail: (number: number) => requestJson<{ detail: IssueDetail }>(`/api/issues/${number}`).then((result) => result.detail),
  create: (input: { title: string; description?: string; scope?: IssueScope; assignee?: string }) =>
    post<{ issue: IssueRecord }>('/api/issues', input).then((result) => result.issue),
  update: (number: number, patch: { title?: string; description?: string; status?: IssueStatus; scope?: IssueScope; assignee?: string }) =>
    post<{ issue: IssueRecord }>(`/api/issues/${number}`, patch).then((result) => result.issue),
  updateMany: (numbers: number[], patch: { status?: IssueStatus; scope?: IssueScope; assignee?: string }) =>
    post<{ updated: IssueRecord[]; failed: Array<{ number: number; error: string }> }>('/api/issues/bulk', { numbers, ...patch }),
  remove: (numbers: number[]) => post<{ deleted: number[] }>('/api/issues/delete', { numbers }),
  comment: (number: number, body: string, replyTo: string | null = null) => post(`/api/issues/${number}/comments`, { body, replyTo }),
  editComment: (number: number, commentId: string, body: string) => post(`/api/issues/${number}/comments/${encodeURIComponent(commentId)}`, { body }),
  deleteComment: (number: number, commentId: string) => post(`/api/issues/${number}/comments/${encodeURIComponent(commentId)}/delete`),
  resolveThread: (number: number, threadId: string, resolved: boolean) =>
    post(`/api/issues/${number}/threads/${encodeURIComponent(threadId)}/resolve`, { resolved }),
  commentVersions: (number: number, commentId: string) =>
    requestJson<{ versions: DiscussionCommentVersion[] }>(`/api/issues/${number}/comments/${encodeURIComponent(commentId)}/versions`)
      .then((result) => result.versions),
  /** Saves a file into the issue's home and answers its name there. */
  upload: async (home: IssueDetail['home'], file: File) => {
    const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${new Date().toISOString().replace(/[:.]/g, '-')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    const result = await requestJson<{ path?: string }>(
      `/api/drones/${encodeURIComponent(home.workspaceId)}/fs/upload?path=${encodeURIComponent(home.root)}&name=${encodeURIComponent(name)}`,
      { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file },
    );
    const saved = String(result?.path ?? '');
    return saved ? saved.split('/').pop() || name : name;
  },
};

/** Where an issue's relative images and files load from: its home. */
export function issueMediaResolver(home: IssueDetail['home']): (src: string) => string | null {
  return (src) => {
    const value = String(src ?? '').trim();
    if (!value || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value)) return null;
    const relative = value.replace(/^\.?\//, '');
    const absolute = `${home.root.replace(/\/+$/, '')}/${relative}`;
    return `/api/drones/${encodeURIComponent(home.workspaceId)}/fs/media?path=${encodeURIComponent(absolute)}`;
  };
}

// ------------------------------------------------------------------------------------------------ change signal

/** Bumped when the Hub says issues changed, or this window changed one: open issue views read again. */
export const useIssuesRevision = create<{ revision: number }>()(() => ({ revision: 0 }));

export function announceIssuesChanged(): void {
  useIssuesRevision.setState((state) => ({ revision: state.revision + 1 }));
}

let listeners = 0;
let unsubscribe: (() => void) | null = null;

export function useIssuesLive(): number {
  React.useEffect(() => {
    listeners += 1;
    if (listeners === 1) {
      unsubscribe = subscribeDesktopEvents({
        handlers: { issues_changed: () => announceIssuesChanged() },
        onConnectedChange: (connected) => {
          if (connected) announceIssuesChanged();
        },
      });
    }
    return () => {
      listeners -= 1;
      if (listeners > 0) return;
      unsubscribe?.();
      unsubscribe = null;
    };
  }, []);
  return useIssuesRevision((state) => state.revision);
}
