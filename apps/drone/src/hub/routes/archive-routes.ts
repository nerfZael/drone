import type { HubRouter } from '../hub-router';
import type { ArchiveBackfill } from '../archive/archive-backfill';
import { readArchiveSettings, updateArchiveSettings } from '../archive/archive-recorder';
import type { ArchiveStore } from '../archive/archive-store';

/** Settings → Archive and the archive browser: read what deleted chats left behind, never restore them. */
export function registerArchiveRoutes(
  router: HubRouter,
  deps: { archive: () => ArchiveStore; backfill: ArchiveBackfill },
): void {
  const overview = () => ({
    ok: true,
    settings: readArchiveSettings(),
    storage: deps.archive().storage(),
    backfill: { ...deps.backfill.status(), running: deps.backfill.isRunning },
  });

  router.get('/api/archive', ({ json }) => {
    json(200, overview());
  });

  router.post('/api/settings/archive', async ({ readJson, fail, json }) => {
    const body = await readJson<any>();
    if (body?.keepChatHomes !== undefined && typeof body.keepChatHomes !== 'boolean') {
      return fail(400, 'keepChatHomes must be true or false');
    }
    await updateArchiveSettings({ keepChatHomes: body?.keepChatHomes });
    json(200, overview());
  });

  router.post('/api/archive/homes/purge', async ({ json }) => {
    const freed = await deps.archive().purgeHomes();
    json(200, { ...overview(), freed });
  });

  // Deleted channels: what was said and sent there. Their files can be purged; their messages stay.
  router.get('/api/archive/channels', ({ json }) => {
    json(200, { ok: true, channels: deps.archive().listChannels() });
  });
  router.get('/api/archive/channels/:id', ({ params, fail, json }) => {
    const channel = deps.archive().readChannel(String(params.id ?? ''));
    if (!channel) return fail(404, 'no archived channel with that id');
    json(200, { ok: true, channel });
  });
  router.post('/api/archive/channels/purge-files', async ({ json }) => {
    const freed = await deps.archive().purgeChannelFiles();
    json(200, { ...overview(), freed });
  });

  router.post('/api/archive/backfill', ({ json }) => {
    void deps.backfill.start().catch((error) => console.warn('[archive] backfill failed', error));
    json(202, overview());
  });

  router.get('/api/archive/chats', ({ url, json }) => {
    json(200, {
      ok: true,
      ...deps.archive().listChats({
        query: url.searchParams.get('q') ?? '',
        droneId: url.searchParams.get('drone') ?? undefined,
        limit: Number(url.searchParams.get('limit') ?? 50),
        offset: Number(url.searchParams.get('offset') ?? 0),
      }),
    });
  });

  router.get('/api/archive/chats/:id', ({ params, url, fail, json }) => {
    const id = Number(params.id);
    if (!Number.isSafeInteger(id)) return fail(400, 'archive id must be a number');
    const limit = url.searchParams.get('limit');
    const read = deps.archive().readChat(id, {
      offset: Number(url.searchParams.get('offset') ?? 0),
      limit: limit === null ? undefined : Number(limit),
    });
    if (!read) return fail(404, `no archived chat ${id}`);
    json(200, { ok: true, ...read });
  });

  router.get('/api/archive/chats/:id/home', ({ params, url, fail, json }) => {
    const id = Number(params.id);
    if (!Number.isSafeInteger(id)) return fail(400, 'archive id must be a number');
    const chatId = deps.archive().readChatSummary(id)?.chatId;
    if (!chatId) return fail(404, `no archived home for chat ${id}`);
    let entry;
    try {
      entry = deps.archive().readHome(chatId, url.searchParams.get('path') ?? '');
    } catch (error) {
      return fail(400, error instanceof Error ? error.message : String(error));
    }
    if (!entry) return fail(404, 'not in the archived home');
    json(200, { ok: true, ...entry });
  });

  router.get('/api/archive/drones', ({ json }) => {
    json(200, { ok: true, drones: deps.archive().listDrones() });
  });
}
