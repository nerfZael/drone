import crypto from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { normalizeCanvasTopicItems, type CanvasTopic } from '@drone/hub-model';
import { topicsEnabledForAgents } from './topics/topic-hooks';

type RequestJson = (pathname: string, init?: RequestInit, timeoutMs?: number) => Promise<any>;
type ToolResult = (data: Record<string, unknown>) => any;
type ChatIdentity = { chatId: string; droneId: string; chatName: string };

/** A topic as an agent reads it: its items, without layout. */
function topicProjection(topic: CanvasTopic) {
  return { id: topic.id, name: topic.name, repoPath: topic.repoPath || null, items: topic.items };
}

const itemSchema = z.object({
  kind: z.enum(['drone', 'chat', 'drone-group', 'chat-group', 'workspace', 'file', 'worktree', 'change-request']),
  droneId: z.string().optional().describe('drone, chat, chat-group, worktree: the drone.'),
  withChats: z.boolean().optional().describe('drone: show every chat of the drone too (default true).'),
  chatName: z.string().optional().describe('chat: the chat.'),
  repoPath: z.string().optional().describe("drone-group: the repository the group's drones are of."),
  path: z.string().optional().describe('drone-group / chat-group: the group path ("Team/Web"); file: its absolute path in the workspace; worktree: its absolute path, as `git worktree list` shows it.'),
  browseId: z.string().optional().describe("workspace, file: the workspace's id: for a folder on this device, its id from list_workspaces; for a drone's container, the drone's id."),
  name: z.string().optional().describe('workspace: its name.'),
  directory: z.boolean().optional().describe('file: it is a folder.'),
  branch: z.string().optional().describe('worktree: the branch checked out there.'),
  requestId: z.string().optional().describe('change-request: its id.'),
  number: z.number().int().optional().describe('change-request: its number.'),
  title: z.string().optional().describe('change-request: its title.'),
});

/**
 * Topics (canvas topics): the user's pieces of work, each with its chats, channels, workspaces, files, worktrees and
 * change requests. Agents can read them and add to them; a Topic with channels and workspaces takes additions from
 * its members only. Chats with an identity also get their own Topics: list_my_topics and get_topic.
 */
export function registerCanvasTopicTools(
  server: McpServer,
  input: { requestJson: RequestJson; toolResult: ToolResult; chat?: () => ChatIdentity | null },
): void {
  const { requestJson, toolResult } = input;
  const actor = () => input.chat?.() ?? null;
  const actorQuery = (chat: ChatIdentity) => new URLSearchParams({ actorChatId: chat.chatId, actorDroneId: chat.droneId });
  const findTopic = (topics: CanvasTopic[], ref: string) => {
    const wanted = ref.trim();
    return topics.find((topic) => topic.id === wanted)
      ?? topics.find((topic) => topic.name.toLowerCase() === wanted.toLowerCase())
      ?? null;
  };

  server.registerTool(
    'list_canvas_topics',
    {
      title: 'List canvas topics',
      description: "List the user's canvas topics: boards for one piece of work, each with the drones, chats, groups, workspaces, files and worktrees on it.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const state = await requestJson('/api/canvas/topics', { method: 'GET' });
      const topics = (state?.topics ?? []) as CanvasTopic[];
      return toolResult({ ok: true, topics: topics.map(topicProjection) });
    },
  );

  server.registerTool(
    'add_to_canvas_topic',
    {
      title: 'Add to a canvas topic',
      description:
        "Put drones, chats, sidebar groups, workspaces, files or worktrees on one of the user's canvas topics, by the topic's id or name. With create: true a topic of that name is made when there is none. Items already on the topic are updated in place. Nothing is created or changed outside the topic.",
      inputSchema: {
        topic: z.string().describe('The topic id or name.'),
        create: z.boolean().optional().describe('Make the topic when no topic has this name.'),
        items: z.array(itemSchema).min(1).describe('What to add.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args: { topic: string; create?: boolean; items: unknown[] }) => {
      const items = normalizeCanvasTopicItems(args.items);
      if (items.length === 0) throw new Error('None of the items name anything: check each item has the fields its kind needs.');
      const state = await requestJson('/api/canvas/topics', { method: 'GET' });
      const found = findTopic((state?.topics ?? []) as CanvasTopic[], args.topic);
      if (!found && !args.create) throw new Error(`No canvas topic is called "${args.topic}". Pass create: true to make it.`);
      // A new topic gets its id here, so the items go to it in the same request.
      const topicId = found?.id ?? crypto.randomUUID();
      const changes = [
        ...(found ? [] : [{ type: 'create', id: topicId, name: args.topic, items: [] }]),
        { type: 'add-items', container: { topicId }, items },
      ];
      const chat = actor();
      const next = await requestJson('/api/canvas/topics', { method: 'POST', body: JSON.stringify({ changes, ...(chat ? { actor: chat } : {}) }) });
      const updated = ((next?.topics ?? []) as CanvasTopic[]).find((topic) => topic.id === topicId);
      return toolResult({ ok: true, topic: updated ? topicProjection(updated) : null });
    },
  );

  // A chat's own Topics only while Topics are on in Settings.
  if (!input.chat?.() || !topicsEnabledForAgents) return;

  server.registerTool(
    'list_my_topics',
    {
      title: 'List my Topics',
      description:
        "List the Topics this chat is in. A Topic groups the chats, channels, workspaces and branches of one piece of work; your home Topic is marked. Use get_topic for one Topic's members, channels, workspaces and change requests.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const chat = actor();
      if (!chat) throw new Error('This tool needs a DroneHub chat identity.');
      const result = await requestJson(`/api/topics/mine?${actorQuery(chat)}`, { method: 'GET' });
      return toolResult({ ok: true, topics: result?.topics ?? [] });
    },
  );

  server.registerTool(
    'get_topic',
    {
      title: 'Get a Topic',
      description:
        "One of this chat's Topics, by id or name: its members (chats, owned by the Topic or linked), its channels (the default one marked, and whether you are in each), its workspaces with your access, its change requests, and its Visual and status: index.html and status.md at the root of its default workspace (pageWorkspaceId), shown on the Topic's overview. Read-only.",
      inputSchema: { topic: z.string().min(1).describe('The Topic id or name.') },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args: { topic: string }) => {
      const chat = actor();
      if (!chat) throw new Error('This tool needs a DroneHub chat identity.');
      const result = await requestJson(`/api/topics/for-agent/${encodeURIComponent(args.topic)}?${actorQuery(chat)}`, { method: 'GET' });
      return toolResult({ ok: true, topic: result?.topic ?? null });
    },
  );
}
