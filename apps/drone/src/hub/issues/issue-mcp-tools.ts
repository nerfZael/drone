import { attachmentsSchema } from '../message-files/attachment-schema';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

type RequestJson = (pathname: string, init?: RequestInit, timeoutMs?: number) => Promise<any>;
type ToolResult = (data: Record<string, unknown>) => any;
type ChatIdentity = { chatId: string; droneId: string; chatName: string };

export const ISSUE_MCP_TOOL_NAMES = ['create_issue', 'list_issues', 'get_issue', 'update_issue', 'comment_on_issue', 'read_issue_file'] as const;

const issueRef = z.union([z.number().int().positive(), z.string().min(1)]).describe('The issue: I-12, or 12.');
const statusSchema = z.enum(['open', 'in_progress', 'done', 'dropped']);
const scopeSchema = z.union([
  z.object({ kind: z.literal('profile') }),
  z.object({ kind: z.literal('repo'), repoRoot: z.string().min(1).describe("The repository's main checkout path.") }),
  z.object({ kind: z.literal('topic'), topicId: z.string().min(1) }),
]);

function issueNumber(ref: number | string): number {
  const text = String(ref).trim().replace(/^#/, '').replace(/^I-/i, '');
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Not an issue: ${ref}. Use I-12 or 12.`);
  return value;
}

/**
 * Issues for agent chats: log work that shouldn't be done now, find issues assigned to you, change their status and
 * comment. Every call acts as the calling chat. Agents can't delete issues or move them between scopes; only the user
 * does that.
 */
export function registerIssueMcpTools(
  server: McpServer,
  input: { chat: () => ChatIdentity; requestJson: RequestJson; toolResult: ToolResult },
): void {
  const { requestJson, toolResult } = input;
  const actor = () => input.chat();
  const query = (extra: Record<string, string> = {}) =>
    new URLSearchParams({ actorChatId: actor().chatId, ...extra });
  const post = (path: string, body: Record<string, unknown>) =>
    requestJson(path, { method: 'POST', body: JSON.stringify({ ...body, actor: actor() }) });

  server.registerTool(
    'create_issue',
    {
      title: 'Create issue',
      description:
        "Log work for later as a DroneHub issue (I-12): something you found that shouldn't be done now, a follow-up, a bug. Prefer this to doing it now or noting it in the repository. The scope defaults to your home Topic, else your drone's repository, else the user's profile. It is assigned to the user unless you name an assignee ('me' for you, or a chat id). Images and files for it go in its home (see get_issue): write them there if you created it or it is assigned to you, and reference them as ![](file.png) in the description. An index.html at the root of its home is shown as the issue's Index, a tab beside its description: write one when a visual page explains the issue better.",
      inputSchema: {
        title: z.string().min(1).max(300),
        description: z.string().max(50_000).optional().describe('Markdown. Mention other issues as I-12.'),
        scope: scopeSchema.optional(),
        assignee: z.string().optional().describe("'user' (the default), 'me', or a chat id."),
        attachments: attachmentsSchema.describe('Files from your workspaces to copy into the issue\'s home; the description shows each (images inline).'),
      },
    },
    async (args) => toolResult(await post('/api/issues', args)),
  );

  server.registerTool(
    'list_issues',
    {
      title: 'List issues',
      description:
        "DroneHub issues, newest change first. Filter by status (open, in_progress, done, dropped), scope ('profile', 'repo:<repoRoot>', 'topic:<topicId>'), assignee or createdBy ('me', 'user', or a chat id), and text.",
      inputSchema: {
        status: z.array(statusSchema).optional(),
        scope: z.array(z.string()).optional(),
        assignee: z.string().optional(),
        createdBy: z.string().optional(),
        query: z.string().optional().describe('Words in the title or description, or an issue number.'),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      const params = query({
        ...(args.status?.length ? { status: args.status.join(',') } : {}),
        ...(args.scope?.length ? { scope: args.scope.join(',') } : {}),
        ...(args.assignee ? { assignee: args.assignee } : {}),
        ...(args.createdBy ? { createdBy: args.createdBy } : {}),
        ...(args.query ? { q: args.query } : {}),
        limit: String(args.limit ?? 50),
        offset: String(args.offset ?? 0),
      });
      return toolResult(await requestJson(`/api/issues?${params}`, { method: 'GET' }));
    },
  );

  server.registerTool(
    'get_issue',
    {
      title: 'Get issue',
      description:
        "One issue: title, description, status, scope, creator, assignee, its history, its comment threads, where it is mentioned, and its home (homeWorkspaceId: use it with the workspace file tools if you may write there; read it with read_issue_file).",
      inputSchema: { issue: issueRef },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      const result = await requestJson(`/api/issues/${issueNumber(args.issue)}?${query()}`, { method: 'GET' });
      const detail = result?.detail ?? {};
      return toolResult({ ok: true, ...detail, homeWorkspaceId: detail.home?.workspaceId ?? null });
    },
  );

  server.registerTool(
    'update_issue',
    {
      title: 'Update issue',
      description:
        "Change an issue's status (open, in_progress, done, dropped: dropped means closed without doing it, e.g. not needed or already fixed), title, description or assignee ('user', 'me', or a chat id). Moving issues between scopes and deleting them is for the user.",
      inputSchema: {
        issue: issueRef,
        status: statusSchema.optional(),
        title: z.string().min(1).max(300).optional(),
        description: z.string().max(50_000).optional(),
        assignee: z.string().optional(),
      },
    },
    async (args) => {
      const { issue, ...patch } = args;
      return toolResult(await post(`/api/issues/${issueNumber(issue)}`, patch));
    },
  );

  server.registerTool(
    'comment_on_issue',
    {
      title: 'Comment on issue',
      description:
        'Add a comment to an issue: a new thread, or (replyTo: a thread or comment id from get_issue) a reply. Mention a chat as @drone/chat (its drone and chat name, as list_chats shows them): it hears about the comment. With edit (a comment id) it changes your own comment instead; with resolve (a thread id) it resolves or reopens that thread.',
      inputSchema: {
        issue: issueRef,
        body: z.string().max(20_000).optional(),
        replyTo: z.string().optional(),
        edit: z.string().optional().describe('Your comment to change, by id.'),
        resolve: z.string().optional().describe('A thread to resolve, by id.'),
        resolved: z.boolean().optional().describe('With resolve: false reopens the thread.'),
        attachments: attachmentsSchema.describe('Files from your workspaces to copy into the issue\'s home; the comment shows each (images inline).'),
      },
    },
    async (args) => {
      const number = issueNumber(args.issue);
      if (args.resolve) return toolResult(await post(`/api/issues/${number}/threads/${encodeURIComponent(args.resolve)}/resolve`, { resolved: args.resolved !== false }));
      if (args.edit) return toolResult(await post(`/api/issues/${number}/comments/${encodeURIComponent(args.edit)}`, { body: args.body }));
      return toolResult(await post(`/api/issues/${number}/comments`, { body: args.body, replyTo: args.replyTo ?? null, ...(args.attachments?.length ? { attachments: args.attachments } : {}) }));
    },
  );

  server.registerTool(
    'read_issue_file',
    {
      title: 'Read issue file',
      description: "Read a file in an issue's home, or list a folder there (path '' is the home itself). Any chat can read any issue's home.",
      inputSchema: { issue: issueRef, path: z.string().optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => toolResult(await requestJson(`/api/issues/${issueNumber(args.issue)}/file?${query({ path: args.path ?? '' })}`, { method: 'GET' })),
  );
}
