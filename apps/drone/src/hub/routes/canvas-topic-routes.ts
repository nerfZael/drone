import type { HubRouter } from '../hub-router';
import type { CanvasTopics, CanvasTopicsActor } from '../canvas-topics';

/**
 * The canvas's topics, shared by every window and device. GET reads them; POST applies a list of changes in order
 * (see `CanvasTopicsChange` in @drone/hub-model) and answers with the state after them. An agent's request names its
 * chat in `actor`: Topics then hold it to what an agent may do (topics/topic-service.ts).
 */
export function registerCanvasTopicRoutes(
  router: HubRouter,
  deps: { topics: CanvasTopics; resolveChat?: (chatId: string) => { droneId: string; chatName: string } | null },
) {
  const statusOf = (error: any) => (typeof error?.status === 'number' ? error.status : 400);

  router.get('/api/canvas/topics', async ({ json, fail }) => {
    try {
      json(200, { ok: true, ...(await deps.topics.state()) });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  router.post('/api/canvas/topics', async ({ readJson, json, fail }) => {
    try {
      const body = (await readJson<{ changes?: unknown; actor?: any }>()) ?? {};
      const changes = Array.isArray(body.changes) ? body.changes : [];
      json(200, { ok: true, ...(await deps.topics.apply(changes, readActor(body.actor, deps.resolveChat))) });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });
}

function readActor(
  raw: any,
  resolveChat: ((chatId: string) => { droneId: string; chatName: string } | null) | undefined,
): CanvasTopicsActor {
  if (raw === undefined || raw === null) return { kind: 'user' };
  const chatId = String(raw?.chatId ?? '').trim();
  const droneId = String(raw?.droneId ?? '').trim();
  const location = chatId && resolveChat ? resolveChat(chatId) : null;
  if (!location || location.droneId !== droneId) {
    throw Object.assign(new Error('Topic changes by an agent need an existing DroneHub conversation identity.'), { status: 403 });
  }
  return { kind: 'chat', chatId, droneId, chatName: location.chatName };
}
