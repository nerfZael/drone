import { attachmentsSchema } from '../message-files/attachment-schema';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { McpTokenIdentity } from '../mcp-tokens';

type ChangeRequestMcpContext = {
  principal: McpTokenIdentity;
  allowedWriteDroneRefs?: string[];
};

type ChangeRequestMcpDependencies = {
  context: ChangeRequestMcpContext;
  requestJson: (pathname: string, init?: RequestInit, timeoutMs?: number) => Promise<any>;
  toolResult: (value: Record<string, unknown>) => any;
  /** Subscribes the calling chat to comments, merge and close of a request it created. */
  subscribeCreator?: (requestNumber: unknown, subscribe: boolean | undefined) => Promise<Record<string, unknown>>;
};

const sha = z.string().regex(/^[0-9a-fA-F]{40}$/);
const LINK_INSTRUCTION = (number: unknown) => {
  const requestNumber = Number(number);
  const reference =
    Number.isSafeInteger(requestNumber) && requestNumber > 0 ? `CR #${requestNumber}` : 'CR #<number>';
  return `Write ${reference} in your chat response (no URL is needed) so DroneHub renders the change request as an interactive card.`;
};

export function registerChangeRequestMcpTools(
  server: McpServer,
  dependencies: ChangeRequestMcpDependencies,
): void {
  const { context, requestJson, toolResult, subscribeCreator } = dependencies;
  const requestPath = (requestNumber: number, suffix = '') =>
    `/api/change-requests/${encodeURIComponent(requestNumber)}${suffix}`;

  server.registerTool(
    'list_repository_checkouts',
    {
      title: 'List repository checkouts',
      description:
        "List every checkout of this chat's repository: the host main checkout and worktrees, and each drone's checkout and worktrees, with their current branch and whether they are running. Use the returned ids as source, destinationLocation or checkout in the change-request tools.",
      inputSchema: { drone: z.string().optional() },
    },
    async (args) => {
      const droneId = contextDroneId(context, args.drone);
      const response = await requestJson(
        `/api/change-requests/checkouts?droneId=${encodeURIComponent(droneId)}`,
        { method: 'GET' },
        60_000,
      );
      return toolResult({ ok: true, checkouts: response?.checkouts ?? [] });
    },
  );

  server.registerTool(
    'get_change_request',
    {
      title: 'Get change request',
      description:
        "Read a native DroneHub change request by integer requestNumber, with its destination's latest state, the ways it can land, and its landing history. stackedOn and stackedBelow give the requests it is stacked on and that are stacked on it, landingNotes says what landing it also does, and sourceAhead means its source branch has commits it doesn't include yet, listed in sourceNewCommits (add them with update_change_request refreshSnapshot). This is public, read-only review access.",
      inputSchema: { requestNumber: z.number().int().positive() },
    },
    async (args) => {
      const response = await requestJson(`${requestPath(args.requestNumber)}?refresh=1`, { method: 'GET' }, 120_000);
      return toolResult({ ok: true, request: reviewRequest(response?.request) });
    },
  );

  server.registerTool(
    'read_change_request_home_file',
    {
      title: 'Read a change request home file',
      description:
        "Read the change request's home: a folder beside the change for screenshots and notes that aren't part of it (workspace host:change-request-home-<number>). With no path, lists its top folder; a folder path lists that folder; a file path answers its text (up to 512 KB). Relative images in the request's description and comments load from the revision's files first, then from this home. Its author chat writes there with the workspace file tools while the request is open; everyone reads it. A month after the request lands or closes the home goes to the archive, and is still read here.",
      inputSchema: { requestNumber: z.number().int().positive(), path: z.string().optional() },
    },
    async (args) => {
      const response = await requestJson(
        `${requestPath(args.requestNumber, '/home-file')}?path=${encodeURIComponent(args.path ?? '')}`,
        { method: 'GET' },
      );
      const { ok: _ok, ...rest } = response ?? {};
      return toolResult({ ok: true, ...rest });
    },
  );

  server.registerTool(
    'list_change_request_revisions',
    {
      title: 'List change request revisions',
      description:
        'List the immutable retained revisions and source commits for a native DroneHub change request. This is public, read-only review access.',
      inputSchema: { requestNumber: z.number().int().positive() },
    },
    async (args) => {
      const response = await requestJson(requestPath(args.requestNumber, '/revisions'), { method: 'GET' });
      return toolResult({ ok: true, revisions: response?.revisions ?? [] });
    },
  );

  server.registerTool(
    'get_change_request_changes',
    {
      title: 'Get change request changes',
      description:
        'List files and line counts in an immutable change-request revision. Omit revision for the current revision. This is public, read-only review access.',
      inputSchema: {
        requestNumber: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
      },
    },
    async (args) => {
      const query = args.revision ? `?revision=${encodeURIComponent(args.revision)}` : '';
      const response = await requestJson(requestPath(args.requestNumber, `/changes${query}`), { method: 'GET' });
      return toolResult({
        ok: true,
        request: reviewRequest(response?.request),
        revision: response?.revision,
        counts: response?.counts,
        entries: response?.entries ?? [],
      });
    },
  );

  server.registerTool(
    'get_change_request_diff',
    {
      title: 'Get change request file diff',
      description:
        'Read the revision-pinned diff for one repository-relative file in a native change request. This is public, read-only review access.',
      inputSchema: {
        requestNumber: z.number().int().positive(),
        path: z.string(),
        revision: z.number().int().positive().optional(),
        contextLines: z.number().int().min(0).max(200).optional(),
      },
    },
    async (args) => {
      const query = new URLSearchParams({ path: args.path });
      if (args.revision) query.set('revision', String(args.revision));
      if (args.contextLines !== undefined) query.set('contextLines', String(args.contextLines));
      const response = await requestJson(requestPath(args.requestNumber, `/diff?${query.toString()}`), {
        method: 'GET',
      });
      return toolResult({
        ok: true,
        revision: response?.revision,
        baseSha: response?.baseSha,
        headSha: response?.headSha,
        path: response?.path,
        diff: response?.diff ?? '',
        truncated: response?.truncated === true,
        isBinary: response?.isBinary === true,
      });
    },
  );

  server.registerTool(
    'prepare_change_request_review',
    {
      title: 'Prepare change request review',
      description:
        'Create or reuse an isolated worktree containing an exact change-request revision squash-merged onto the latest destination (an origin branch or a branch in a checkout). Use the returned path to inspect full code and run builds or tests. This never edits or lands the change request. Container chats automatically review in their own drone.',
      inputSchema: {
        requestNumber: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
        drone: z.string().optional(),
      },
    },
    async (args) => {
      const response = await requestJson(
        requestPath(args.requestNumber, '/review-workspace'),
        {
          method: 'POST',
          body: JSON.stringify({ revision: args.revision, reviewerDroneRef: reviewDroneRef(context, args.drone) }),
        },
        180_000,
      );
      return toolResult({
        ok: true,
        workspace: response?.workspace,
        instructions:
          'Review the exact code at workspace.path. Inspect repository guidance first, then run the relevant build and tests there. Bind your conclusion to workspace.revision, workspace.destinationSha and workspace.candidateTreeSha, and pass those as expectedRevision, expectedDestinationSha and expectedCandidateTreeSha when landing. Do not claim the current change request was reviewed when workspace.isCurrentRevision is false. If fixes are needed, edit workspace.path, commit every change there, and call update_change_request_from_review with requestNumber and workspace.workspaceId; do not use refreshSnapshot for those edits.',
      });
    },
  );

  server.registerTool(
    'create_change_request',
    {
      title: 'Create change request',
      description:
        "Capture committed work as a native DroneHub change request. sourceCheckout is a checkout id from list_repository_checkouts; it defaults to this chat's current worktree (set_current_worktree) or its drone's checkout, which must be clean and on a branch. Both destinationBranch and destinationLocation are required: the destination is destinationBranch at destinationLocation, which is 'origin' or a checkout id, so a branch inside another drone or on the host works too. If the user hasn't said where the change should land, ask them; don't guess. A checkout destination lands only by commit or stage in that checkout, and nothing is pushed; to merge on origin or publish a pull request, use an origin destination. If the destination branch doesn't exist yet, pass createFrom to create it from that branch when landing. To build on another open change request, target its source branch and checkout (or that branch on origin, when the source tracks it): the requests are stacked. This one then shows only its own changes; landing it updates the other request, and if the other lands first this one moves onto its destination. The description is Markdown; an image with a repository-relative path, such as ![screen](docs/screen.png), shows that file as this request proposes it (or, when the change doesn't have it, the file of that name in the request's home, homeWorkspaceId in the result, where this chat can put screenshots; an index.html at the root of that home is shown as the request's Index, a tab beside its description), and the same syntax with a video file (.mp4, .webm, .mov) shows a player. This does not create a GitHub pull request. After creation, reference the returned number as CR #<number> in chat so DroneHub renders a linked change-request card.",
      inputSchema: {
        title: z.string(),
        description: z.string().optional(),
        // Not named `source`: the MCP authorizer reads that argument as a drone name.
        sourceCheckout: z.string().optional(),
        destinationBranch: z.string().min(1),
        destinationLocation: z.string().min(1).describe("'origin' or a checkout id from list_repository_checkouts."),
        createFrom: z.string().optional(),
        drone: z.string().optional(),
        chat: z.string().optional(),
        subscribe: z
          .boolean()
          .optional()
          .describe(
            'Default true: this chat is subscribed to comments on the request and to its merge or close. Pass false to opt out.',
          ),
      },
    },
    async (args) => {
      const principal = chatPrincipal(context);
      const droneRef = principal?.droneId ?? cleanString(args.drone);
      if (!droneRef) throw new Error('drone is required');
      const response = await requestJson(
        '/api/change-requests',
        {
          method: 'POST',
          body: JSON.stringify({
            droneRef,
            chatName: (principal?.chatName ?? cleanString(args.chat)) || 'default',
            chatId: principal?.chatId ?? null,
            title: args.title,
            description: args.description,
            source: args.sourceCheckout,
            destinationBranch: args.destinationBranch,
            destinationLocation: args.destinationLocation,
            createFrom: args.createFrom,
            actor: changeRequestActor(context),
          }),
        },
        180_000,
      );
      return toolResult({
        ...response,
        request: reviewRequest(response?.request),
        // Its home: this chat writes screenshots and notes there (workspace file tools); relative images in the
        // description and comments that aren't in the change load from it.
        ...(response?.request?.number ? { homeWorkspaceId: `host:change-request-home-${response.request.number}` } : {}),
        ...((await subscribeCreator?.(response?.request?.number, args.subscribe)) ?? {}),
        instructions: LINK_INSTRUCTION(response?.request?.number),
      });
    },
  );

  server.registerTool(
    'update_change_request',
    {
      title: 'Update change request',
      description:
        "Update any open native DroneHub change request by integer requestNumber. Title and description edits don't touch its code. Changing destinationBranch, destinationLocation or createFrom retargets it: a new revision is built from the retained source. refreshSnapshot: true recaptures its source checkout (which must still be on the same branch). This never lands it.",
      inputSchema: {
        requestNumber: z.number().int().positive(),
        title: z.string().optional(),
        description: z.string().optional(),
        destinationBranch: z.string().optional(),
        destinationLocation: z.string().optional(),
        createFrom: z.string().optional(),
        refreshSnapshot: z.boolean().optional(),
      },
    },
    async (args) => {
      const response = await requestJson(
        requestPath(args.requestNumber),
        {
          method: 'PATCH',
          body: JSON.stringify({
            title: args.title,
            description: args.description,
            destinationBranch: args.destinationBranch,
            destinationLocation: args.destinationLocation,
            createFrom: args.createFrom,
            refreshSnapshot: args.refreshSnapshot === true,
            actor: changeRequestActor(context),
          }),
        },
        180_000,
      );
      return toolResult({ ok: true, request: reviewRequest(response?.request) });
    },
  );

  server.registerTool(
    'update_change_request_from_review',
    {
      title: 'Update change request from review',
      description:
        'Publish committed code changes from a prepared review workspace as a new immutable revision of its change request. The workspace must be clean and committed, descend from its prepared candidate, and match the current revision and destination. Container chats automatically use their own drone.',
      inputSchema: {
        requestNumber: z.number().int().positive(),
        workspaceId: z.string().min(1),
        drone: z.string().optional(),
      },
    },
    async (args) => {
      const response = await requestJson(
        requestPath(args.requestNumber, '/review-workspace/promote'),
        {
          method: 'POST',
          body: JSON.stringify({
            workspaceId: args.workspaceId,
            reviewerDroneRef: reviewDroneRef(context, args.drone),
            actor: changeRequestActor(context),
          }),
        },
        180_000,
      );
      return toolResult({
        ok: true,
        request: reviewRequest(response?.request),
        instructions:
          'A new immutable change-request revision was created. Prepare a fresh review workspace for the new revision before reporting it safe to land.',
      });
    },
  );

  server.registerTool(
    'land_change_request',
    {
      title: 'Commit or stage a change request in a checkout',
      description:
        "Land a change request's squash result in a checkout from list_repository_checkouts. method 'commit' adds one squash commit to branch (default: the destination branch) in checkout (default: the destination checkout), with message; it moves only that local branch, never pushes, and completes the request when it is the request's destination. method 'stage' puts the result in the checkout's index and working tree on its current branch without committing; unrelated local changes stay. Needs this chat's write access to that checkout's workspace. Never starts a stopped drone: if it returns checkout_unavailable, tell the user instead of retrying.",
      inputSchema: {
        requestNumber: z.number().int().positive(),
        method: z.enum(['commit', 'stage']),
        checkout: z.string().optional(),
        branch: z.string().optional(),
        message: z.string().optional(),
        expectedRevision: z.number().int().positive().optional(),
        expectedDestinationSha: sha.optional(),
        expectedCandidateTreeSha: sha.optional(),
      },
    },
    async (args) =>
      toolResult(
        await requestJson(
          requestPath(args.requestNumber, '/land'),
          {
            method: 'POST',
            body: JSON.stringify({
              method: args.method,
              checkout: args.checkout,
              branch: args.branch,
              message: args.message,
              pins: reviewPins(args),
              actor: changeRequestActor(context),
              chat: chatIdentity(context),
            }),
          },
          300_000,
        ),
      ),
  );

  server.registerTool(
    'merge_change_request',
    {
      title: 'Merge change request to origin',
      description:
        "Squash-merge a change request whose destination is an origin branch and push it as an ordinary fast-forward (never forced). Protected branches are never merged this way, and the repository's safety gate must be open. Pass the revision, destinationSha and candidateTreeSha from prepare_change_request_review as the expected fields; a changed candidate is rejected.",
      inputSchema: {
        requestNumber: z.number().int().positive(),
        message: z.string().optional(),
        expectedRevision: z.number().int().positive(),
        expectedDestinationSha: sha,
        expectedCandidateTreeSha: sha,
      },
    },
    async (args) =>
      toolResult(
        await requestJson(
          requestPath(args.requestNumber, '/land'),
          {
            method: 'POST',
            body: JSON.stringify({
              method: 'merge',
              message: args.message,
              pins: reviewPins(args),
              actor: changeRequestActor(context),
            }),
          },
          300_000,
        ),
      ),
  );

  server.registerTool(
    'publish_change_request',
    {
      title: 'Publish change request as a pull request',
      description:
        "Open a GitHub pull request for a change request whose destination is an origin branch, or push its current revision to the pull request it already has. Returns the pull request's URL to include in your reply. Merging the pull request stays with the user.",
      inputSchema: {
        requestNumber: z.number().int().positive(),
        draft: z.boolean().optional(),
      },
    },
    async (args) => {
      const response = await requestJson(
        requestPath(args.requestNumber, '/github/publish'),
        {
          method: 'POST',
          body: JSON.stringify({ draft: args.draft === true, actor: changeRequestActor(context) }),
        },
        180_000,
      );
      return toolResult({
        ok: true,
        request: reviewRequest(response?.request),
        url: response?.request?.githubMirror?.htmlUrl ?? null,
      });
    },
  );

  server.registerTool(
    'revert_change_request',
    {
      title: 'Revert change request',
      description:
        'Open a new change request that undoes a merged one on top of its destination as it is now. It is reviewed and landed like any other change request; nothing is reset.',
      inputSchema: {
        requestNumber: z.number().int().positive(),
        subscribe: z
          .boolean()
          .optional()
          .describe('Default true: subscribe this chat to comments on the revert and to its merge or close.'),
      },
    },
    async (args) => {
      const response = await requestJson(
        requestPath(args.requestNumber, '/revert'),
        { method: 'POST', body: JSON.stringify({ actor: changeRequestActor(context) }) },
        180_000,
      );
      return toolResult({
        ...response,
        request: reviewRequest(response?.request),
        ...((await subscribeCreator?.(response?.request?.number, args.subscribe)) ?? {}),
        instructions: LINK_INSTRUCTION(response?.request?.number),
      });
    },
  );

  server.registerTool(
    'list_change_request_comments',
    {
      title: 'List change request comments',
      description:
        "List a change request's comment threads with their comments. Each thread says where it is attached (the whole request, a file, or lines on the 'new' or 'old' side of the diff), its position on the viewed revision (current, with current line numbers, or outdated because the lines changed), and whether it is resolved. Omit revision for the current revision.",
      inputSchema: {
        requestNumber: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
        includeResolved: z.boolean().optional(),
        includeOutdated: z.boolean().optional(),
      },
    },
    async (args) => {
      const query = new URLSearchParams();
      if (args.revision) query.set('revision', String(args.revision));
      if (args.includeResolved === false) query.set('includeResolved', '0');
      if (args.includeOutdated === false) query.set('includeOutdated', '0');
      const suffix = query.toString() ? `?${query.toString()}` : '';
      const response = await requestJson(requestPath(args.requestNumber, `/comments${suffix}`), { method: 'GET' });
      return toolResult({ ok: true, threads: response?.threads ?? [] });
    },
  );

  server.registerTool(
    'comment_on_change_request',
    {
      title: 'Comment on a change request',
      description:
        "Start a comment thread on a change request, or reply with replyTo (a thread or comment id). Without path the comment is on the whole request; with path only, on that file; with startLine (and endLine for a range), on those lines of the 'new' side (the proposed file, default) or the 'old' side (the file before the change), numbered as in that revision's file. The path must be one the revision changes. Comments notify no one directly; chats that subscribe to change_request.comment.created hear about them, and a chat you mention as @drone/chat (its drone and chat name, as list_chats shows them) hears about the comment.",
      inputSchema: {
        requestNumber: z.number().int().positive(),
        body: z.string().min(1),
        path: z.string().optional(),
        side: z.enum(['new', 'old']).optional(),
        startLine: z.number().int().positive().optional(),
        endLine: z.number().int().positive().optional(),
        revision: z.number().int().positive().optional(),
        replyTo: z.string().optional(),
        attachments: attachmentsSchema.describe('Files from your workspaces to copy into the request\'s home; the comment shows each (images inline).'),
      },
    },
    async (args) => {
      const { requestNumber, ...comment } = args;
      return toolResult(
        await requestJson(requestPath(requestNumber, '/comments'), {
          method: 'POST',
          body: JSON.stringify({ ...comment, actor: changeRequestActor(context) }),
        }, 60_000),
      );
    },
  );

  server.registerTool(
    'resolve_change_request_thread',
    {
      title: 'Resolve change request thread',
      description: 'Resolve a comment thread on a change request, or reopen it with resolved: false.',
      inputSchema: {
        requestNumber: z.number().int().positive(),
        threadId: z.string().min(1),
        resolved: z.boolean().optional(),
      },
    },
    async (args) =>
      toolResult(
        await requestJson(
          requestPath(args.requestNumber, `/threads/${encodeURIComponent(args.threadId)}/resolve`),
          {
            method: 'POST',
            body: JSON.stringify({ resolved: args.resolved !== false, actor: changeRequestActor(context) }),
          },
        ),
      ),
  );

  server.registerTool(
    'edit_change_request_comment',
    {
      title: 'Edit change request comment',
      description: 'Change the text of a comment this chat wrote. The earlier text is kept as a version, and chats subscribed to change_request.comment.edited are told.',
      inputSchema: {
        requestNumber: z.number().int().positive(),
        commentId: z.string().min(1),
        body: z.string().min(1),
      },
    },
    async (args) =>
      toolResult(
        await requestJson(requestPath(args.requestNumber, `/comments/${encodeURIComponent(args.commentId)}`), {
          method: 'PATCH',
          body: JSON.stringify({
            body: args.body,
            actor: changeRequestActor(context),
            ...(chatPrincipal(context)?.changeRequestAgent ? { refuseAfterReplies: true } : {}),
          }),
        }),
      ),
  );

  server.registerTool(
    'delete_change_request_comment',
    {
      title: 'Delete change request comment',
      description: 'Delete a comment this chat wrote. Replies to it stay.',
      inputSchema: {
        requestNumber: z.number().int().positive(),
        commentId: z.string().min(1),
      },
    },
    async (args) =>
      toolResult(
        await requestJson(requestPath(args.requestNumber, `/comments/${encodeURIComponent(args.commentId)}`), {
          method: 'PATCH',
          body: JSON.stringify({ deleted: true, actor: changeRequestActor(context) }),
        }),
      ),
  );

  server.registerTool(
    'close_change_request',
    {
      title: 'Close change request',
      description:
        'Close a native DroneHub change request, identified by its integer requestNumber, without landing it.',
      inputSchema: { requestNumber: z.number().int().positive() },
    },
    async (args) => {
      await requireOwnedChangeRequest(context, requestJson, args.requestNumber);
      return toolResult(
        await requestJson(requestPath(args.requestNumber, '/close'), {
          method: 'POST',
          body: JSON.stringify({ actor: changeRequestActor(context) }),
        }),
      );
    },
  );
}

function reviewPins(args: {
  expectedRevision?: number;
  expectedDestinationSha?: string;
  expectedCandidateTreeSha?: string;
}) {
  const given = [args.expectedRevision, args.expectedDestinationSha, args.expectedCandidateTreeSha];
  if (given.every((value) => value === undefined)) return undefined;
  if (given.some((value) => value === undefined)) {
    throw new Error(
      'Pass expectedRevision, expectedDestinationSha and expectedCandidateTreeSha together, or none of them.',
    );
  }
  return {
    revision: args.expectedRevision,
    destinationSha: args.expectedDestinationSha!.toLowerCase(),
    candidateTreeSha: args.expectedCandidateTreeSha!.toLowerCase(),
  };
}

function chatPrincipal(
  context: ChangeRequestMcpContext,
): Extract<McpTokenIdentity, { kind: 'chat' }> | null {
  return context.principal.kind === 'chat' ? context.principal : null;
}

function chatIdentity(context: ChangeRequestMcpContext) {
  const principal = chatPrincipal(context);
  return principal ? { droneId: principal.droneId, chatName: principal.chatName } : undefined;
}

function changeRequestActor(context: ChangeRequestMcpContext) {
  const principal = chatPrincipal(context);
  if (principal) {
    return {
      kind: 'chat' as const,
      id: principal.chatId,
      // A change request's own agents go by their chat name; their drone is hidden and short-lived.
      label: principal.changeRequestAgent
        ? principal.chatName
        : `${principal.chatName} · ${principal.droneName ?? principal.droneId}`,
    };
  }
  return {
    kind: 'user' as const,
    id: context.principal.tokenId,
    label: context.principal.name,
  };
}

async function requireOwnedChangeRequest(
  context: ChangeRequestMcpContext,
  requestJson: ChangeRequestMcpDependencies['requestJson'],
  requestNumberRaw: unknown,
): Promise<void> {
  const requestNumber = Number(requestNumberRaw);
  if (!Number.isSafeInteger(requestNumber) || requestNumber <= 0) {
    throw new Error('requestNumber must be a positive integer');
  }
  const response = await requestJson(`/api/change-requests/${encodeURIComponent(requestNumber)}`, {
    method: 'GET',
  });
  const request = response?.request;
  if (!request) throw new Error(`unknown change request: #${requestNumber}`);
  const principal = chatPrincipal(context);
  if (principal && !changeRequestBelongsToChat(request, principal)) {
    throw new Error('This chat can only close change requests that it created.');
  }
  if (!principal && !changeRequestIsWithinWriteScope(request, context.allowedWriteDroneRefs)) {
    throw new Error('This assistant can only manage change requests in its write scope.');
  }
}

export function changeRequestBelongsToChat(
  request: { droneId?: unknown; chatId?: unknown; chatName?: unknown },
  principal: Extract<McpTokenIdentity, { kind: 'chat' }>,
): boolean {
  if (cleanString(request.droneId) !== principal.droneId) return false;
  const requestChatId = cleanString(request.chatId);
  return requestChatId
    ? requestChatId === principal.chatId
    : cleanString(request.chatName) === principal.chatName;
}

export function changeRequestIsWithinWriteScope(
  request: { droneId?: unknown; droneName?: unknown },
  allowedWriteDroneRefs?: string[],
): boolean {
  if (allowedWriteDroneRefs === undefined) return true;
  const allowed = new Set(allowedWriteDroneRefs.map(cleanString).filter(Boolean));
  return allowed.has(cleanString(request.droneId)) || allowed.has(cleanString(request.droneName));
}

function cleanString(value: unknown): string {
  return String(value ?? '').trim();
}

function contextDroneId(context: ChangeRequestMcpContext, requestedDrone: unknown): string {
  if (context.principal.kind === 'chat') return context.principal.droneId;
  if (context.principal.kind === 'drone' && context.principal.droneId) return context.principal.droneId;
  const drone = cleanString(requestedDrone);
  if (!drone) throw new Error('drone is required outside a drone chat');
  return drone;
}

function reviewDroneRef(context: ChangeRequestMcpContext, requestedDrone: unknown): string {
  return contextDroneId(context, requestedDrone);
}

function reviewRequest(value: any): any {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { repoRoot: _repoRoot, ...request } = value;
  return request;
}
