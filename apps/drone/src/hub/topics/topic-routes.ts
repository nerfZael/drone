import type { HubRouteContext, HubRouter } from '../hub-router';
import type { CanvasTopicsActor } from '../canvas-topics';
import { TopicError, type TopicChatLocation, type TopicService } from './topic-service';
import type { TopicViews } from './topic-views';
import { listArchivedTopics } from './topic-archive';
import type { TopicOwnedKind } from '@drone/hub-model';

/**
 * Topics API, for the Hub's apps (acting as the user) and the DroneHub MCP server (acting as an agent chat, named in
 * `actor` or the actorChatId query). Plain canvas topic changes stay on /api/canvas/topics.
 */
export function registerTopicRoutes(
  router: HubRouter,
  deps: {
    service: TopicService;
    views: TopicViews;
    resolveChat: (chatId: string) => TopicChatLocation | null;
    related?: (chatId: string) => Promise<unknown>;
    relatedTo?: (kind: 'workspace' | 'channel' | 'change-request', id: string) => Promise<unknown>;
  },
): void {
  const { service, views } = deps;
  const handle =
    (run: (context: HubRouteContext & { body: any; actor: CanvasTopicsActor }) => Promise<unknown> | unknown) =>
    async (context: HubRouteContext) => {
      try {
        const body = context.method === 'GET' || context.method === 'DELETE' ? {} : ((await context.readJson<any>()) ?? {});
        const actor = readActor(body?.actor ?? actorFromQuery(context.url), deps.resolveChat);
        const result = await run({ ...context, body, actor });
        context.json(200, { ok: true, ...(result && typeof result === 'object' ? result : {}) });
      } catch (error: any) {
        const status = error instanceof TopicError ? error.status : typeof error?.status === 'number' ? error.status : 400;
        context.json(status, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    };
  const userOnly = (actor: CanvasTopicsActor, what: string) => {
    if (actor.kind !== 'user') throw new TopicError(403, `Only the user can ${what}.`);
  };
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((item) => String(item ?? '').trim()).filter(Boolean) : [];

  router.get('/api/topics/settings', handle(async () => ({ settings: await service.readSettings() })));
  router.post('/api/topics/settings', handle(async ({ actor, body }) => {
    userOnly(actor, 'change Topic settings');
    return { settings: await service.updateSettings(body ?? {}) };
  }));

  router.post('/api/topics', handle(async ({ actor, body }) => {
    userOnly(actor, 'create Topics');
    const topic = await service.createTopic({
      name: body?.name,
      full: body?.full !== false,
      chatIds: strings(body?.chatIds),
      fromChannelId: typeof body?.fromChannelId === 'string' ? body.fromChannelId : undefined,
      repoPath: typeof body?.repoPath === 'string' ? body.repoPath : undefined,
    });
    return { topic };
  }));

  // The agents' tools: the calling chat's Topics, and one of them.
  router.get('/api/topics/mine', handle(async ({ actor }) => {
    if (actor.kind !== 'chat') throw new TopicError(400, 'Name the chat whose Topics to list.');
    return { topics: await views.mine(actor.chatId) };
  }));
  router.get('/api/topics/for-agent/:ref', handle(async ({ actor, params }) => {
    if (actor.kind !== 'chat') throw new TopicError(400, 'Name the chat reading the Topic.');
    return { topic: await views.forAgent(decodeURIComponent(params.ref!), actor.chatId) };
  }));

  // A chat made by another chat, or cloned from one, joins that chat's home Topic.
  router.post('/api/topics/created-chat', handle(async ({ body }) => {
    const via = body?.via === 'cloned' ? 'cloned' : 'created';
    const topicId = await service.chatCreated({ fromChatId: String(body?.fromChatId ?? ''), chatId: String(body?.chatId ?? ''), via });
    return { topicId };
  }));

  router.post('/api/topics/move', handle(async ({ actor, body }) => {
    userOnly(actor, 'move things between Topics');
    const kind = body?.kind as TopicOwnedKind;
    if (kind !== 'chats' && kind !== 'channels' && kind !== 'workspaces') throw new TopicError(400, 'Say what moves: chats, channels or workspaces.');
    await service.moveToTopic(kind, String(body?.id ?? ''), String(body?.topicId ?? ''));
  }));

  router.post('/api/topics/home', handle(async ({ actor, body }) => {
    userOnly(actor, "set a chat's home Topic");
    await service.setHome(String(body?.chatId ?? ''), body?.topicId ? String(body.topicId) : null);
  }));

  router.get('/api/topics/related/:chatId', handle(async ({ params }) => {
    if (!deps.related) throw new TopicError(503, 'Related links are not available here.');
    return { related: await deps.related(decodeURIComponent(params.chatId!)) };
  }));
  router.get('/api/topics/related-to/:kind/:id', handle(async ({ params }) => {
    const kind = params.kind as 'workspace' | 'channel' | 'change-request';
    if (kind !== 'workspace' && kind !== 'channel' && kind !== 'change-request') throw new TopicError(400, 'Say what it is: workspace, channel or change-request.');
    if (!deps.relatedTo) throw new TopicError(503, 'Related links are not available here.');
    return { related: await deps.relatedTo(kind, decodeURIComponent(params.id!)) };
  }));
  router.get('/api/topics/archive', handle(async () => ({ topics: await listArchivedTopics() })));

  router.get('/api/topics/:id', handle(async ({ params }) => ({ detail: await views.detail(params.id!) })));
  router.get('/api/topics/:id/branches', handle(async ({ params }) => ({ branches: await views.branches(params.id!) })));
  router.get('/api/topics/:id/change-requests', handle(async ({ params }) => ({ requests: await views.changeRequests(params.id!) })));

  router.post('/api/topics/:id/trash', handle(async ({ actor, params, body }) => {
    userOnly(actor, 'delete topics');
    return await service.trashTopic(params.id!, { keepChats: body?.keepChats === true });
  }));
  router.post('/api/topics/:id/restore', handle(async ({ actor, params }) => {
    userOnly(actor, 'restore topics');
    await service.restoreTopic(params.id!);
  }));
  router.post('/api/topics/:id/delete-forever', handle(async ({ actor, params }) => {
    userOnly(actor, 'delete topics');
    await service.deleteForever(params.id!);
  }));

  router.post('/api/topics/:id/setup', handle(async ({ actor, params }) => {
    userOnly(actor, 'set up Topics');
    return { topic: await service.setUp(params.id!) };
  }));

  router.post('/api/topics/:id/members', handle(async ({ actor, params, body }) => {
    const topic = await service.addMembers(params.id!, strings(body?.chatIds), { owned: body?.owned === true }, actor);
    return { topic };
  }));
  router.delete('/api/topics/:id/members/:chatId', handle(async ({ actor, params }) => {
    await service.removeMember(params.id!, params.chatId!, actor);
  }));

  router.post('/api/topics/:id/pending-chats', handle(async ({ actor, params, body }) => {
    userOnly(actor, 'start agents in topics');
    const droneId = String(body?.droneId ?? '').trim();
    const chatName = String(body?.chatName ?? '').trim() || 'default';
    if (!droneId) throw new TopicError(400, 'Say which drone will make the chat.');
    await service.addPendingChat(params.id!, { droneId, chatName, channelId: typeof body?.channelId === 'string' ? body.channelId : undefined });
  }));

  router.post('/api/topics/:id/channels', handle(async ({ actor, params, body }) => {
    userOnly(actor, 'create channels');
    return { channel: await service.createChannel(params.id!, body?.name, strings(body?.chatIds)) };
  }));

  router.post('/api/topics/:id/workspaces', handle(async ({ actor, params, body }) => {
    userOnly(actor, 'create workspaces');
    return { workspace: await service.createWorkspace(params.id!, body?.name) };
  }));
  router.post('/api/topics/:id/linked-workspaces', handle(async ({ actor, params, body }) => {
    await service.linkWorkspace(params.id!, String(body?.workspaceId ?? ''), actor);
  }));
  router.delete('/api/topics/:id/linked-workspaces/:workspaceId', handle(async ({ actor, params }) => {
    userOnly(actor, 'unlink workspaces');
    await service.unlinkWorkspace(params.id!, params.workspaceId!);
  }));

  router.post('/api/topics/:id/access', handle(async ({ actor, params, body }) => {
    userOnly(actor, 'change what Topic members can reach');
    const level = body?.level === 'read' || body?.level === 'write' ? body.level : null;
    await service.setMemberAccess(params.id!, String(body?.chatId ?? ''), String(body?.workspaceId ?? ''), level);
  }));

  router.post('/api/topics/:id/status-document', handle(async ({ actor, params, body }) => {
    userOnly(actor, 'choose the status document');
    await service.setStatusDocument(params.id!, String(body?.link ?? ''));
  }));
}

function actorFromQuery(url: URL) {
  const chatId = url.searchParams.get('actorChatId');
  return chatId ? { chatId, droneId: url.searchParams.get('actorDroneId') } : undefined;
}

/** The acting chat must be one the Hub knows; without one, the request is the user's. */
function readActor(raw: any, resolveChat: (chatId: string) => TopicChatLocation | null): CanvasTopicsActor {
  if (raw === undefined || raw === null) return { kind: 'user' };
  const chatId = String(raw?.chatId ?? '').trim();
  const droneId = String(raw?.droneId ?? '').trim();
  if (!chatId || !droneId) throw new TopicError(400, 'Topic actions by an agent need its DroneHub conversation identity.');
  const location = resolveChat(chatId);
  if (!location || location.droneId !== droneId) throw new TopicError(403, 'Topic actions need an existing DroneHub conversation identity.');
  return { kind: 'chat', chatId, droneId, chatName: location.chatName };
}
