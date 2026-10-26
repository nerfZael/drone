import type { HubRouter } from '../hub-router';
import type { CanvasTopics } from '../canvas-topics';

/**
 * The canvas's topics, shared by every window and device. GET reads them; POST applies a list of changes in order
 * (see `CanvasTopicsChange` in @drone/hub-model) and answers with the state after them.
 */
export function registerCanvasTopicRoutes(router: HubRouter, deps: { topics: CanvasTopics }) {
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
      const body = (await readJson<{ changes?: unknown }>()) ?? {};
      const changes = Array.isArray(body.changes) ? body.changes : [];
      json(200, { ok: true, ...(await deps.topics.apply(changes)) });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });
}
