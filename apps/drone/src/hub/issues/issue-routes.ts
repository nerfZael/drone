import { ISSUE_STATUSES, type IssueActor, type IssueStatus } from '@drone/hub-model';
import type { HubRouteContext, HubRouter } from '../hub-router';
import { IssueError, type IssueService } from './issue-service';
import { actorKey } from './issue-repository';
import type { IssueHomes } from './issue-homes';
import { withFiles } from '../message-files/home-files';
import { forgetMessageLinks, recordMessageLinks } from '../message-files/message-link-hooks';
import { prepareChatMentions } from '../mentions/chat-mention-hooks';

const MAX_READ_BYTES = 512 * 1024;

/**
 * Issues API, for the Hub's apps (as the user) and the DroneHub MCP server (as an agent chat, named in `actor` or the
 * actorChatId query).
 */
export function registerIssueRoutes(
  router: HubRouter,
  deps: {
    service: IssueService;
    homes: IssueHomes;
    /** Files a chat attaches, saved into the issue's home: the Markdown that shows them. */
    attachFiles?: (chatId: string, refs: unknown[], root: string) => Promise<string>;
  },
): void {
  const { service } = deps;
  const handle =
    (run: (context: HubRouteContext & { body: any; actor: IssueActor }) => Promise<unknown> | unknown) =>
    async (context: HubRouteContext) => {
      try {
        const body = context.method === 'GET' || context.method === 'DELETE' ? {} : ((await context.readJson<any>()) ?? {});
        const chatId = String(body?.actor?.chatId ?? context.url.searchParams.get('actorChatId') ?? '').trim();
        const actor = service.actorFor(chatId || null);
        const result = await run({ ...context, body, actor });
        context.json(200, { ok: true, ...(result && typeof result === 'object' ? result : {}) });
      } catch (error: any) {
        const status = error instanceof IssueError ? error.status : typeof error?.status === 'number' ? error.status : 400;
        context.json(status, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    };
  const number = (raw: string | undefined) => {
    const value = Number(String(raw ?? '').replace(/^I-/i, ''));
    if (!Number.isSafeInteger(value) || value <= 0) throw new IssueError(400, 'Name the issue by its number.');
    return value;
  };
  const numbers = (raw: unknown) => (Array.isArray(raw) ? raw.map((item) => number(String(item))) : []);
  const who = (raw: string | null, actor: IssueActor) => {
    const value = String(raw ?? '').trim();
    if (!value) return undefined;
    if (value === 'me') return actorKey(actor);
    if (value === 'user') return 'user';
    return value.startsWith('chat:') ? value : `chat:${value}`;
  };

  // Files a chat attaches go into the issue's home; the text gets an image or link for each. The user's are pasted
  // or dropped into the home by the UI before sending.
  const attached = async (issueNumber: number, body: unknown, refs: unknown, actor: IssueActor): Promise<string> => {
    const text = String(body ?? '');
    if (!Array.isArray(refs) || refs.length === 0) return text;
    if (actor.kind !== 'chat' || !deps.attachFiles) throw new IssueError(400, 'Attachments are files from a chat\'s workspaces.');
    return withFiles(text, await deps.attachFiles(actor.id, refs, await deps.homes.ensure(issueNumber)));
  };

  router.get('/api/issues', handle(({ url, actor }) => {
    const params = url.searchParams;
    const statuses = String(params.get('status') ?? '').split(',').filter((value): value is IssueStatus => (ISSUE_STATUSES as readonly string[]).includes(value));
    const scopes = String(params.get('scope') ?? '').split(',').map((value) => value.trim()).filter(Boolean);
    return service.list({
      statuses,
      scopes,
      createdBy: who(params.get('createdBy'), actor),
      assignee: who(params.get('assignee'), actor),
      query: params.get('q') ?? undefined,
      limit: Number(params.get('limit') ?? 100) || 100,
      offset: Number(params.get('offset') ?? 0) || 0,
    });
  }));

  // Workspace files a description or comment links are recorded with a copy each, as channel messages' are.
  const links = async (issueNumber: number, messageId: string, text: unknown, actor: IssueActor) => {
    const notes = await recordMessageLinks(`issue:${issueNumber}`, messageId, actor.kind === 'chat' ? actor.id : null, String(text ?? ''));
    return notes.length ? { notes } : {};
  };

  const authorChatId = (actor: IssueActor) => (actor.kind === 'chat' ? actor.id : null);

  router.post('/api/issues', handle(async ({ body, actor }) => {
    // Mentions become links to their chats before it is made.
    const written = body?.description === undefined ? undefined : await prepareChatMentions(String(body.description), null, authorChatId(actor));
    let issue = await service.create({ title: body?.title, description: written, scope: body?.scope, assignee: body?.assignee }, actor);
    if (Array.isArray(body?.attachments) && body.attachments.length) {
      // The files go into the new issue's home, then into its description.
      issue = await service.update(issue.number, { description: await attached(issue.number, written, body.attachments, actor) }, actor);
    }
    return { issue, ...(await links(issue.number, 'description', issue.description, actor)) };
  }));

  router.post('/api/issues/bulk', handle(async ({ body, actor }) => {
    if (actor.kind !== 'user') throw new IssueError(403, 'Only the user changes several issues at once.');
    const patch: Record<string, unknown> = {};
    for (const field of ['status', 'scope', 'assignee'] as const) if (body?.[field] !== undefined) patch[field] = body[field];
    return await service.updateMany(numbers(body?.numbers), patch, actor);
  }));

  router.post('/api/issues/delete', handle(async ({ body, actor }) => {
    const deleted = await service.remove(numbers(body?.numbers), actor);
    // Their comments' linked files go with them.
    for (const removed of deleted) await forgetMessageLinks(`issue:${removed}`);
    return { deleted };
  }));

  router.get('/api/issues/:number', handle(async ({ params }) => {
    const detail = service.detail(number(params.number));
    // Its home exists once the issue is looked at, so files can be added to it and it opens as a workspace.
    await deps.homes.ensure(detail.issue.number);
    return { detail };
  }));

  router.post('/api/issues/:number', handle(async ({ params, body, actor }) => {
    const patch: Record<string, unknown> = {};
    for (const field of ['title', 'description', 'status', 'scope', 'assignee'] as const) if (body?.[field] !== undefined) patch[field] = body[field];
    if (typeof patch.description === 'string') {
      patch.description = await prepareChatMentions(patch.description, null, authorChatId(actor));
    }
    const issue = await service.update(number(params.number), patch, actor);
    return { issue, ...(body?.description !== undefined ? await links(issue.number, 'description', issue.description, actor) : {}) };
  }));

  router.post('/api/issues/:number/comments', handle(async ({ params, body, actor }) => {
    const text = await prepareChatMentions(
      await attached(number(params.number), body?.body, body?.attachments, actor),
      { kind: 'issue', number: number(params.number) },
      authorChatId(actor),
    );
    const result = await service.comment(number(params.number), { body: text, replyTo: body?.replyTo ?? null }, actor);
    return { ...result, ...(await links(number(params.number), result.commentId, text, actor)) };
  }));
  router.post('/api/issues/:number/comments/:commentId', handle(async ({ params, body, actor }) => {
    // Issue comment edits are not announced, so mentions an edit adds are links only.
    const text = await prepareChatMentions(String(body?.body ?? ''), null, authorChatId(actor));
    await service.editComment(number(params.number), String(params.commentId), text, actor);
    await links(number(params.number), String(params.commentId), text, actor);
  }));
  router.post('/api/issues/:number/comments/:commentId/delete', handle(async ({ params, actor }) => {
    await service.deleteComment(number(params.number), String(params.commentId), actor);
    // Nothing links from it any more.
    await recordMessageLinks(`issue:${number(params.number)}`, String(params.commentId), null, '');
  }));
  router.get('/api/issues/:number/comments/:commentId/versions', handle(({ params }) => ({
    versions: service.commentVersions(number(params.number), String(params.commentId)),
  })));
  router.post('/api/issues/:number/threads/:threadId/resolve', handle(async ({ params, body, actor }) => {
    await service.resolveThread(number(params.number), String(params.threadId), body?.resolved !== false, actor);
  }));

  // Any agent may read an issue's home (write access is the creator's and assignee's, through their workspaces).
  router.get('/api/issues/:number/file', handle(async ({ params, url }) => {
    const issueNumber = number(params.number);
    service.require(issueNumber);
    const result = await deps.homes.read(issueNumber, String(url.searchParams.get('path') ?? ''), MAX_READ_BYTES);
    if (result.kind === 'outside') throw new IssueError(403, 'That path is outside the issue’s home.');
    if (result.kind === 'missing') throw new IssueError(404, `No ${result.path} in I-${issueNumber}'s home.`);
    const { kind: _kind, ...rest } = result;
    return rest;
  }));
}
