import fs from 'node:fs/promises';
import path from 'node:path';
import { ISSUE_STATUSES, type IssueActor, type IssueStatus } from '@drone/hub-model';
import type { HubRouteContext, HubRouter } from '../hub-router';
import { IssueError, type IssueService } from './issue-service';
import { actorKey } from './issue-repository';
import type { IssueHomes } from './issue-homes';

const MAX_READ_BYTES = 512 * 1024;

/**
 * Issues API, for the Hub's apps (as the user) and the DroneHub MCP server (as an agent chat, named in `actor` or the
 * actorChatId query).
 */
export function registerIssueRoutes(router: HubRouter, deps: { service: IssueService; homes: IssueHomes }): void {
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

  router.post('/api/issues', handle(async ({ body, actor }) => ({
    issue: await service.create({ title: body?.title, description: body?.description, scope: body?.scope, assignee: body?.assignee }, actor),
  })));

  router.post('/api/issues/bulk', handle(async ({ body, actor }) => {
    if (actor.kind !== 'user') throw new IssueError(403, 'Only the user changes several issues at once.');
    const patch: Record<string, unknown> = {};
    for (const field of ['status', 'scope', 'assignee'] as const) if (body?.[field] !== undefined) patch[field] = body[field];
    return await service.updateMany(numbers(body?.numbers), patch, actor);
  }));

  router.post('/api/issues/delete', handle(async ({ body, actor }) => ({ deleted: await service.remove(numbers(body?.numbers), actor) })));

  router.get('/api/issues/:number', handle(async ({ params }) => {
    const detail = service.detail(number(params.number));
    // Its home exists once the issue is looked at, so files can be added to it and it opens as a workspace.
    await deps.homes.ensure(detail.issue.number);
    return { detail };
  }));

  router.post('/api/issues/:number', handle(async ({ params, body, actor }) => {
    const patch: Record<string, unknown> = {};
    for (const field of ['title', 'description', 'status', 'scope', 'assignee'] as const) if (body?.[field] !== undefined) patch[field] = body[field];
    return { issue: await service.update(number(params.number), patch, actor) };
  }));

  router.post('/api/issues/:number/comments', handle(async ({ params, body, actor }) =>
    await service.comment(number(params.number), { body: body?.body, replyTo: body?.replyTo ?? null }, actor)));
  router.post('/api/issues/:number/comments/:commentId', handle(async ({ params, body, actor }) => {
    await service.editComment(number(params.number), String(params.commentId), body?.body, actor);
  }));
  router.post('/api/issues/:number/comments/:commentId/delete', handle(async ({ params, actor }) => {
    await service.deleteComment(number(params.number), String(params.commentId), actor);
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
    const root = deps.homes.root(issueNumber);
    const relative = String(url.searchParams.get('path') ?? '').replace(/^\/+/, '');
    const target = path.resolve(root, relative);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) throw new IssueError(403, 'That path is outside the issue’s home.');
    let stat;
    try {
      stat = await fs.stat(target);
    } catch {
      if (!relative) return { path: '', entries: [] };
      throw new IssueError(404, `No ${relative} in I-${issueNumber}'s home.`);
    }
    if (stat.isDirectory()) {
      const entries = await fs.readdir(target, { withFileTypes: true });
      return { path: relative, entries: entries.map((entry) => ({ name: entry.name, directory: entry.isDirectory() })) };
    }
    if (stat.size > MAX_READ_BYTES) return { path: relative, size: stat.size, truncated: true, content: null };
    const content = await fs.readFile(target, 'utf8');
    return { path: relative, size: stat.size, content };
  }));
}
