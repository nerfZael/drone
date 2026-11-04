import { readAgentAttachments } from '../message-files/agent-attachments';
import type { HubRouter } from '../hub-router';
import type { AgentChat, AgentChatWorkspaces } from '../assistant/chat-agent-workspaces';
import { resolveCanonicalDroneOrPendingForReadRef } from '../drone-lifecycle-service';
import { readChatMetadataFromStore } from '../transcript-store';

/** Lists the chat's workspaces; every other tool name is one of blip's workspace tools. */
export const AGENT_CHAT_WORKSPACE_LIST_TOOL = 'list_workspaces';

/**
 * An agent chat's workspaces: the picker reads and saves the selection, and the DroneHub MCP server runs the chat's
 * workspace tools here, so every call is checked against the selection as it is now.
 */
export function registerChatWorkspaceRoutes(
  router: HubRouter,
  workspaces: Pick<AgentChatWorkspaces, 'catalog' | 'save' | 'list' | 'run' | 'grant' | 'home' | 'readFile'> & Partial<Pick<AgentChatWorkspaces, 'grantsFor'>>,
  resolveChat: (params: Readonly<Record<string, string>>) => Promise<AgentChat> = resolveStoredChat,
) {
  const statusOf = (error: any) => (typeof error?.status === 'number' ? error.status : 400);

  router.get('/api/drones/:drone/chats/:chat/workspaces', async ({ params, url, json, fail }) => {
    try {
      const chat = await resolveChat(params);
      const [catalog, grants] = await Promise.all([
        workspaces.catalog(chat, url.searchParams.get('deviceId') || undefined),
        workspaces.grantsFor?.(chat) ?? Promise.resolve({}),
      ]);
      // Who gave the chat each workspace it was given, for the picker.
      json(200, Object.keys(grants).length ? { ...catalog, grants } : catalog);
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // The chat's home folder (the composer's Home pill), made on first ask like the rest of its first selection.
  router.get('/api/drones/:drone/chats/:chat/workspaces/home', async ({ params, json, fail }) => {
    try {
      const chat = await resolveChat(params);
      json(200, { ok: true, home: await workspaces.home(chat) });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  router.post('/api/drones/:drone/chats/:chat/workspaces', async ({ params, readJson, json, fail }) => {
    try {
      const body = await readJson<{ access?: unknown; revision?: unknown }>();
      const chat = await resolveChat(params);
      json(200, await workspaces.save(chat, body?.access, String(body?.revision ?? '')));
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // One chat gives another access it holds (the grant_workspace_access tool). Like a tool, a refusal answers 200.
  router.post('/api/drones/:drone/chats/:chat/workspaces/grant', async ({ params, readJson, json, fail }) => {
    const body = await readJson<{
      to?: { drone?: unknown; chat?: unknown };
      workspace?: unknown;
      read?: unknown;
      write?: unknown;
      execute?: unknown;
    }>();
    let from: AgentChat;
    try {
      from = await resolveChat(params);
    } catch (error: any) {
      return fail(statusOf(error), error?.message ?? String(error));
    }
    try {
      const to = await resolveChat({ drone: String(body?.to?.drone ?? ''), chat: String(body?.to?.chat ?? '') });
      const result = await workspaces.grant(from, to, {
        workspace: String(body?.workspace ?? ''),
        read: body?.read === true,
        write: body?.write === true,
        execute: body?.execute === true,
      });
      json(200, { ok: true, result: { ...result, drone: to.droneId, chat: to.chatName } });
    } catch (error: any) {
      json(200, { ok: true, error: error?.message ?? String(error) });
    }
  });

  // Files a chat attaches to a message it sends another chat (send_message), read with its own access: as the
  // attachments a prompt carries. A file it cannot read refuses them all.
  router.post('/api/drones/:drone/chats/:chat/workspaces/attachments', async ({ params, readJson, json, fail }) => {
    try {
      const body = await readJson<{ files?: unknown }>();
      const chat = await resolveChat(params);
      const refs = Array.isArray(body?.files) ? body.files : [];
      json(200, { ok: true, attachments: await readAgentAttachments(refs, (file, maxBytes) => workspaces.readFile(chat, file, maxBytes)) });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // A tool that fails answers 200 with its error, so the agent sees the reason rather than an HTTP failure.
  router.post(
    '/api/drones/:drone/chats/:chat/workspaces/tools/:tool',
    async ({ params, res, readJson, json, fail }) => {
      const body = await readJson<{ args?: Record<string, unknown> }>();
      let chat: AgentChat;
      try {
        chat = await resolveChat(params);
      } catch (error: any) {
        return fail(statusOf(error), error?.message ?? String(error));
      }
      const args = body?.args && typeof body.args === 'object' ? body.args : {};
      const aborted = new AbortController();
      res.on('close', () => {
        if (!res.writableFinished) aborted.abort();
      });
      try {
        const result =
          params.tool === AGENT_CHAT_WORKSPACE_LIST_TOOL
            ? await workspaces.list(chat)
            : await workspaces.run(chat, params.tool, args, aborted.signal);
        json(200, { ok: true, result });
      } catch (error: any) {
        // Nobody is waiting for an answer to a cancelled call. (A request whose body was read reports destroyed.)
        if (aborted.signal.aborted) return;
        json(200, { ok: true, error: error?.message ?? String(error) });
      }
    },
  );
}

async function resolveStoredChat(params: Readonly<Record<string, string>>): Promise<AgentChat> {
  const resolved = await resolveCanonicalDroneOrPendingForReadRef(params.drone);
  if (!resolved) throw Object.assign(new Error(`unknown drone: ${params.drone}`), { status: 404 });
  if (resolved.kind === 'pending')
    throw Object.assign(new Error(`drone "${params.drone}" is still starting`), { status: 409 });
  const chatName = params.chat || 'default';
  if (!readChatMetadataFromStore({ droneId: resolved.id, chatName }).chat)
    throw Object.assign(new Error(`unknown chat: ${chatName}`), { status: 404 });
  return { droneId: resolved.id, chatName };
}
