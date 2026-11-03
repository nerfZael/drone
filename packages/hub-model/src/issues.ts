/**
 * Issues: work logged for later by the user or an agent chat, browsed and searched in the Issues window and through the
 * DroneHub MCP server. Each has a number (`I-12`), a status, a scope, who created it and who it is assigned to, a
 * home folder, a history, and comment threads (discussions, shared with other kinds of things).
 */

export const ISSUE_STATUSES = ['open', 'in_progress', 'done', 'dropped'] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export const ISSUE_STATUS_LABELS: Record<IssueStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  done: 'Done',
  dropped: 'Dropped',
};

export function isIssueStatus(value: unknown): value is IssueStatus {
  return (ISSUE_STATUSES as readonly unknown[]).includes(value);
}

/** Where an issue belongs: everywhere (the profile), one repository (its main checkout), or one Topic. */
export type IssueScope =
  | { kind: 'profile' }
  | { kind: 'repo'; repoRoot: string }
  | { kind: 'topic'; topicId: string };

export function issueScopeKey(scope: IssueScope): string {
  return scope.kind === 'profile' ? 'profile' : scope.kind === 'repo' ? `repo:${scope.repoRoot}` : `topic:${scope.topicId}`;
}

/** A scope from its key (profile, repo:<root>, topic:<id>). */
export function issueScopeFromKey(key: string): IssueScope | null {
  const value = String(key ?? '').trim();
  if (value === 'profile') return { kind: 'profile' };
  if (value.startsWith('repo:') && value.length > 5) return { kind: 'repo', repoRoot: value.slice(5) };
  if (value.startsWith('topic:') && value.length > 6) return { kind: 'topic', topicId: value.slice(6) };
  return null;
}

export function parseIssueScope(value: unknown): IssueScope | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (raw.kind === 'profile') return { kind: 'profile' };
  if (raw.kind === 'repo' && typeof raw.repoRoot === 'string' && raw.repoRoot.trim()) return { kind: 'repo', repoRoot: raw.repoRoot.trim() };
  if (raw.kind === 'topic' && typeof raw.topicId === 'string' && raw.topicId.trim()) return { kind: 'topic', topicId: raw.topicId.trim() };
  return null;
}

/** Who did something: the user, or an agent chat by its stable id (`label` is its name when it acted). */
export type IssueActor = { kind: 'user'; id: null; label: string } | { kind: 'chat'; id: string; label: string };

export type IssueRecord = {
  id: string;
  number: number;
  title: string;
  description: string;
  status: IssueStatus;
  scope: IssueScope;
  createdBy: IssueActor;
  /** Who works on it: the user by default, or an agent chat. */
  assignee: IssueActor;
  createdAt: string;
  updatedAt: string;
  /** When it last became Done or Dropped; null while open. */
  closedAt: string | null;
};

export type IssueEventKind = 'created' | 'status' | 'title' | 'description' | 'scope' | 'assignee' | 'deleted';

/** One change in an issue's history. `before`/`after` are the field's values as text (a scope or actor as its label). */
export type IssueEvent = {
  id: string;
  issueNumber: number;
  kind: IssueEventKind;
  actor: IssueActor;
  before: string | null;
  after: string | null;
  at: string;
};

/** The reference form of an issue number in text: `I-12`. */
export function issueReference(number: number): string {
  return `I-${number}`;
}

/** `I-12`, `i-12`, `#I-12`, `12` or `issue://12` as a number, or null. */
export function parseIssueReference(value: unknown): number | null {
  const text = String(value ?? '').trim().replace(/^#/, '');
  const match = /^(?:issue:\/\/|I-|i-)?(\d{1,9})$/.exec(text);
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** Every `I-12` (and `issue://12`) in a text, once each, in order. */
export function issueReferencesIn(text: string): number[] {
  const out: number[] = [];
  const pattern = /(?<![\w/-])(?:I-|issue:\/\/)(\d{1,9})(?!\w)/g;
  for (const match of String(text ?? '').matchAll(pattern)) {
    const number = Number(match[1]);
    if (number > 0 && !out.includes(number)) out.push(number);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ discussions

/**
 * Comment threads on anything that has them (an issue for now): a thread starts with a comment and holds its replies;
 * any participant can resolve it; only a comment's author edits or deletes it, and every edit keeps the text before.
 */
export type DiscussionSubject = { kind: 'issue'; id: string };

export type DiscussionComment = {
  id: string;
  threadId: string;
  /** The comment it answers; null for the thread's first. */
  replyTo: string | null;
  body: string;
  author: IssueActor;
  createdAt: string;
  editedAt: string | null;
  /** How many earlier texts it has (edits and the deletion). */
  editCount: number;
  deleted: boolean;
};

export type DiscussionThread = {
  threadId: string;
  resolved: boolean;
  resolvedBy: IssueActor | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  comments: DiscussionComment[];
};

export type DiscussionCommentVersion = { body: string; writtenAt: string; replacedAt: string | null };
