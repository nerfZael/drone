import { chatMentionIds } from '../mentions/chat-mentions';
import {
  ISSUE_STATUS_LABELS,
  isIssueStatus,
  issueReference,
  issueReferencesIn,
  parseIssueScope,
  type DiscussionCommentVersion,
  type DiscussionThread,
  type IssueActor,
  type IssueEvent,
  type IssueRecord,
  type IssueScope,
  type IssueStatus,
} from '@drone/hub-model';
import { hubChangeEvents } from '../hub-change-events';
import { DiscussionError, type DiscussionStore } from '../discussions/discussion-store';
import { issueHomeTargetId, type IssueHomes } from './issue-homes';
import { actorKey, type IssueListFilters, type IssueMention, type IssueRepository } from './issue-repository';

export class IssueError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export type IssueChat = { chatId: string; droneId: string; chatName: string };

/** Write access to an issue's home, through the chat's Workspaces selection. */
export type IssueHomeAccessPort = {
  grantWrite(chat: IssueChat, targetId: string): Promise<void>;
  revokeWrite(chat: IssueChat, targetId: string): Promise<void>;
};

export type IssueServiceDependencies = {
  repository: IssueRepository;
  discussions: DiscussionStore;
  homes: IssueHomes;
  access?: IssueHomeAccessPort;
  /** A chat by its stable id, while it exists. */
  resolveChat: (chatId: string) => IssueChat | null;
  /** The scope an agent's new issue gets when it names none: its home Topic, else its drone's repository, else the profile. */
  defaultScopeFor?: (chat: IssueChat) => IssueScope | Promise<IssueScope>;
  /** A scope as people read it: "Profile", the repository's folder name, the Topic's name. */
  scopeLabel?: (scope: IssueScope) => string;
  /** Scopes whose issues are hidden for now: Topics in trash. */
  hiddenScopes?: () => string[];
  /** Tells subscriptions what happened (issue and issues resources). Never wakes anyone itself; failures are logged. */
  publish?: (event: IssueDomainEvent) => Promise<void> | void;
  now?: () => string;
  log?: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
};

/** What happened to an issue, for event subscriptions. */
export type IssueDomainEvent =
  | { kind: 'created'; issue: IssueRecord; actor: IssueActor; at: string }
  | { kind: 'updated'; issue: IssueRecord; actor: IssueActor; at: string; changed: string[]; previousStatus: IssueStatus }
  | {
      kind: 'comment';
      issue: IssueRecord;
      actor: IssueActor;
      at: string;
      comment: { commentId: string; threadId: string; body: string; replyTo: string | null; mentionedChatIds?: string[] };
    };

const MAX_TITLE = 300;
const MAX_DESCRIPTION = 50_000;

export const USER_ACTOR: IssueActor = { kind: 'user', id: null, label: 'You' };

export type IssueDetail = {
  issue: IssueRecord;
  events: IssueEvent[];
  threads: DiscussionThread[];
  mentions: IssueMention[];
  home: { workspaceId: string; root: string };
};

function cleanTitle(raw: unknown): string {
  const title = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!title) throw new IssueError(400, 'Give the issue a title.');
  if (title.length > MAX_TITLE) throw new IssueError(400, `Keep the title under ${MAX_TITLE} characters.`);
  return title;
}

function cleanDescription(raw: unknown): string {
  const description = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (description.length > MAX_DESCRIPTION) throw new IssueError(400, 'The description is too long.');
  return description;
}

/**
 * Issues: work logged for later by the user or agents. The user may do anything; an agent may create issues (in the
 * default scope, or one it names), change their status, title, description and assignee, and comment, but not change
 * scopes or delete. Nothing here wakes an agent: assigning an issue only records it.
 */
export class IssueService {
  private readonly now: () => string;

  constructor(private readonly deps: IssueServiceDependencies) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  // ------------------------------------------------------------------------------------------------ actors

  /** An actor from a request: the user, or an agent chat the Hub knows. */
  actorFor(chatId: string | null | undefined): IssueActor {
    if (!chatId) return USER_ACTOR;
    const chat = this.deps.resolveChat(chatId);
    if (!chat) throw new IssueError(403, 'Issue actions need an existing DroneHub chat identity.');
    return { kind: 'chat', id: chat.chatId, label: chat.chatName };
  }

  /** 'user', 'me' (with the acting chat), or a chat id, as an assignee. */
  assigneeFrom(raw: unknown, actor: IssueActor): IssueActor {
    const value = String(raw ?? '').trim();
    if (!value || value === 'user') return USER_ACTOR;
    if (value === 'me') return actor;
    const chat = this.deps.resolveChat(value);
    if (!chat) throw new IssueError(404, `No chat “${value}” to assign it to.`);
    return { kind: 'chat', id: chat.chatId, label: chat.chatName };
  }

  private actorLabel = (actor: IssueActor): string => {
    if (actor.kind === 'user') return 'You';
    return this.deps.resolveChat(actor.id)?.chatName ?? actor.label ?? 'a deleted chat';
  };

  readonly scopeLabel = (scope: IssueScope): string => {
    if (this.deps.scopeLabel) return this.deps.scopeLabel(scope);
    return scope.kind === 'profile' ? 'Profile' : scope.kind === 'repo' ? scope.repoRoot : `Topic ${scope.topicId}`;
  };

  // ------------------------------------------------------------------------------------------------ issues

  async create(
    input: { title: unknown; description?: unknown; scope?: unknown; assignee?: unknown },
    actor: IssueActor,
  ): Promise<IssueRecord> {
    const title = cleanTitle(input.title);
    const description = cleanDescription(input.description);
    let scope = input.scope === undefined || input.scope === null ? null : parseIssueScope(input.scope);
    if (input.scope && !scope) throw new IssueError(400, 'That scope is not one an issue can have.');
    if (!scope) {
      const chat = actor.kind === 'chat' ? this.deps.resolveChat(actor.id) : null;
      scope = chat && this.deps.defaultScopeFor ? await this.deps.defaultScopeFor(chat) : { kind: 'profile' };
    }
    const assignee = this.assigneeFrom(input.assignee, actor);
    const issue = await this.deps.repository.create({ title, description, scope, createdBy: actor, assignee, at: this.now() });
    await this.grantHome(issue.number, [issue.createdBy, issue.assignee]);
    await this.recordMentions(`${title}\n${description}`, { sourceKind: 'issue', sourceId: String(issue.number), sourceLabel: issueReference(issue.number), source: { number: issue.number } }, issue.number);
    this.changed();
    await this.publish({ kind: 'created', issue, actor, at: issue.createdAt });
    return issue;
  }

  list(filters: IssueListFilters): { issues: IssueRecord[]; total: number } {
    return this.deps.repository.list({ ...filters, hiddenScopes: this.deps.hiddenScopes?.() ?? [] });
  }

  /** Every issue of one scope moves to another (a Topic deleted for good leaves its issues in the profile). */
  async moveScope(fromKey: string, to: IssueScope): Promise<number> {
    let moved = 0;
    for (;;) {
      const { issues } = this.deps.repository.list({ scopes: [fromKey], limit: 200 });
      if (issues.length === 0) break;
      for (const issue of issues) {
        const at = this.now();
        const { issue: after, changed } = await this.deps.repository.update(issue.number, { scope: to }, USER_ACTOR, at, { scope: this.scopeLabel, actor: this.actorLabel });
        if (changed.length) await this.publish({ kind: 'updated', issue: after, actor: USER_ACTOR, at, changed, previousStatus: issue.status });
        moved += 1;
      }
    }
    if (moved) this.changed();
    return moved;
  }

  /** Topic scopes that issues have, for finding Topics deleted while the Hub was down. */
  topicScopeKeys(): string[] {
    return this.deps.repository.scopeKeys('topic');
  }

  /** An issue while it exists (not deleted), or null. */
  find(number: number): IssueRecord | null {
    return this.deps.repository.get(number);
  }

  require(number: number): IssueRecord {
    const issue = this.deps.repository.get(number);
    if (!issue) throw new IssueError(404, `No issue ${issueReference(number)}.`);
    return issue;
  }

  detail(number: number): IssueDetail {
    const issue = this.require(number);
    return {
      issue,
      events: this.deps.repository.events(number),
      threads: this.deps.discussions.list({ kind: 'issue', id: issue.id }),
      mentions: this.deps.repository.mentions(number),
      home: { workspaceId: issueHomeTargetId(number), root: this.deps.homes.root(number) },
    };
  }

  /** Changes one issue. Agents may not change its scope. */
  async update(
    number: number,
    patch: { title?: unknown; description?: unknown; status?: unknown; scope?: unknown; assignee?: unknown },
    actor: IssueActor,
  ): Promise<IssueRecord> {
    const issue = await this.applyUpdate(number, patch, actor);
    this.changed();
    return issue;
  }

  /** The same change to several issues (the user's multi-select). Answers the ones changed and the ones refused. */
  async updateMany(numbers: number[], patch: { status?: unknown; scope?: unknown; assignee?: unknown }, actor: IssueActor) {
    const updated: IssueRecord[] = [];
    const failed: Array<{ number: number; error: string }> = [];
    for (const number of [...new Set(numbers)]) {
      try {
        updated.push(await this.applyUpdate(number, patch, actor));
      } catch (error: any) {
        failed.push({ number, error: String(error?.message ?? error) });
      }
    }
    this.changed();
    return { updated, failed };
  }

  private async applyUpdate(
    number: number,
    patch: { title?: unknown; description?: unknown; status?: unknown; scope?: unknown; assignee?: unknown },
    actor: IssueActor,
  ): Promise<IssueRecord> {
    const before = this.require(number);
    const next: { title?: string; description?: string; status?: IssueStatus; scope?: IssueScope; assignee?: IssueActor } = {};
    if (patch.title !== undefined) next.title = cleanTitle(patch.title);
    if (patch.description !== undefined) next.description = cleanDescription(patch.description);
    if (patch.status !== undefined) {
      if (!isIssueStatus(patch.status)) throw new IssueError(400, `Status is one of ${Object.keys(ISSUE_STATUS_LABELS).join(', ')}.`);
      next.status = patch.status;
    }
    if (patch.scope !== undefined) {
      if (actor.kind !== 'user') throw new IssueError(403, 'Only the user moves issues between scopes.');
      const scope = parseIssueScope(patch.scope);
      if (!scope) throw new IssueError(400, 'That scope is not one an issue can have.');
      next.scope = scope;
    }
    if (patch.assignee !== undefined) next.assignee = this.assigneeFrom(patch.assignee, actor);
    const at = this.now();
    const { issue, changed } = await this.deps.repository.update(number, next, actor, at, { scope: this.scopeLabel, actor: this.actorLabel });
    if (changed.includes('assignee')) {
      await this.grantHome(number, [issue.assignee]);
      // The one it was assigned to keeps writing only if it created the issue.
      if (before.assignee.kind === 'chat' && actorKey(before.assignee) !== actorKey(issue.createdBy)) {
        await this.revokeHome(number, before.assignee);
      }
    }
    if (changed.includes('description') || changed.includes('title')) {
      await this.recordMentions(`${issue.title}\n${issue.description}`, { sourceKind: 'issue', sourceId: String(number), sourceLabel: issueReference(number), source: { number } }, number);
    }
    if (changed.length) await this.publish({ kind: 'updated', issue, actor, at, changed, previousStatus: before.status });
    return issue;
  }

  /** The user deletes issues: they leave every list, their homes go into the archive; their numbers are not reused. */
  async remove(numbers: number[], actor: IssueActor): Promise<number[]> {
    if (actor.kind !== 'user') throw new IssueError(403, 'Only the user deletes issues.');
    const removed: number[] = [];
    for (const number of [...new Set(numbers)]) {
      const issue = this.deps.repository.get(number);
      if (!issue) continue;
      if (await this.deps.repository.remove(number, actor, this.now())) {
        removed.push(number);
        await this.revokeHome(number, issue.createdBy).catch(() => undefined);
        await this.revokeHome(number, issue.assignee).catch(() => undefined);
        await this.deps.homes.archive(number).catch((error) =>
          this.deps.log?.('warn', 'a deleted issue’s home could not be archived', { number, error: String(error?.message ?? error) }));
      }
    }
    this.changed();
    return removed;
  }

  // ------------------------------------------------------------------------------------------------ comments

  async comment(number: number, input: { body: unknown; replyTo?: string | null }, actor: IssueActor) {
    const issue = this.require(number);
    const result = await this.discussion(() => this.deps.discussions.add({ kind: 'issue', id: issue.id }, input, actor));
    await this.deps.repository.touch(number, this.now());
    await this.recordMentions(String(input.body ?? ''), {
      sourceKind: 'issue-comment',
      sourceId: result.commentId,
      sourceLabel: `${issueReference(number)} comment`,
      source: { number, commentId: result.commentId },
    }, number);
    this.changed();
    const replyTo = input.replyTo ? String(input.replyTo) : null;
    await this.publish({
      kind: 'comment',
      issue: this.require(number),
      actor,
      at: this.now(),
      comment: {
        commentId: result.commentId,
        threadId: result.threadId,
        body: String(input.body ?? '').trim(),
        replyTo,
        mentionedChatIds: chatMentionIds(String(input.body ?? '')),
      },
    });
    return result;
  }

  async editComment(number: number, commentId: string, body: unknown, actor: IssueActor): Promise<void> {
    const issue = this.require(number);
    await this.discussion(() => this.deps.discussions.edit({ kind: 'issue', id: issue.id }, commentId, body, actor));
    this.changed();
  }

  async deleteComment(number: number, commentId: string, actor: IssueActor): Promise<void> {
    const issue = this.require(number);
    await this.discussion(() => this.deps.discussions.remove({ kind: 'issue', id: issue.id }, commentId, actor));
    this.changed();
  }

  async resolveThread(number: number, threadId: string, resolved: boolean, actor: IssueActor): Promise<void> {
    const issue = this.require(number);
    await this.discussion(() => this.deps.discussions.resolve({ kind: 'issue', id: issue.id }, threadId, resolved, actor));
    this.changed();
  }

  commentVersions(number: number, commentId: string): DiscussionCommentVersion[] {
    const issue = this.require(number);
    try {
      return this.deps.discussions.versions({ kind: 'issue', id: issue.id }, commentId);
    } catch (error) {
      throw error instanceof DiscussionError ? new IssueError(error.status, error.message) : error;
    }
  }

  private async discussion<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw error instanceof DiscussionError ? new IssueError(error.status, error.message) : error;
    }
  }

  // ------------------------------------------------------------------------------------------------ mentions

  /**
   * Records where issues are mentioned (`I-12` in text being saved): a channel message, a change request comment, a chat
   * message, or another issue. `self` is left out (an issue mentioning itself).
   */
  async recordMentions(text: string, mention: Omit<IssueMention, 'issueNumber' | 'at'>, self?: number): Promise<number[]> {
    const numbers = issueReferencesIn(text).filter((number) => number !== self);
    if (numbers.length === 0) return [];
    const existing = this.deps.repository.existing(numbers);
    const found = numbers.filter((number) => existing.has(number));
    if (found.length === 0) return [];
    await this.deps.repository.recordMentions(found, { ...mention, at: this.now() });
    hubChangeEvents.emitIssuesChange();
    return found;
  }

  /** A source of mentions is gone (a deleted channel message): it leaves the backlinks. */
  async forgetMentions(sourceKind: string, sourceId: string): Promise<void> {
    if (await this.deps.repository.forgetMentions(sourceKind, sourceId)) hubChangeEvents.emitIssuesChange();
  }

  // ------------------------------------------------------------------------------------------------ homes

  /** Tells subscriptions what happened; a failure is logged, never the caller's. */
  private async publish(event: IssueDomainEvent): Promise<void> {
    if (!this.deps.publish) return;
    try {
      await this.deps.publish(event);
    } catch (error: any) {
      this.deps.log?.('warn', 'an issue event could not be published', { number: event.issue.number, kind: event.kind, error: String(error?.message ?? error) });
    }
  }

  /** The issue's creator and assignee write to its home (agents get it through their Workspaces selection). */
  private async grantHome(number: number, actors: IssueActor[]): Promise<void> {
    const chats = actors.flatMap((actor) => (actor.kind === 'chat' ? [actor.id] : []));
    if (chats.length === 0 || !this.deps.access) return;
    await this.deps.homes.ensure(number);
    for (const chatId of new Set(chats)) {
      const chat = this.deps.resolveChat(chatId);
      if (!chat) continue;
      await this.deps.access.grantWrite(chat, issueHomeTargetId(number)).catch((error) =>
        this.deps.log?.('warn', 'an issue home could not be granted', { number, chatId, error: String(error?.message ?? error) }));
    }
  }

  private async revokeHome(number: number, actor: IssueActor): Promise<void> {
    if (actor.kind !== 'chat' || !this.deps.access) return;
    const chat = this.deps.resolveChat(actor.id);
    if (!chat) return;
    await this.deps.access.revokeWrite(chat, issueHomeTargetId(number)).catch((error) =>
      this.deps.log?.('warn', 'an issue home grant could not be taken back', { number, chatId: actor.id, error: String(error?.message ?? error) }));
  }

  private changed(): void {
    hubChangeEvents.emitIssuesChange();
  }
}
