import type { ServerResponse } from 'node:http';

import fs from 'node:fs/promises';
import { ChangeRequestError } from '../change-requests/change-request-error';
import { changeRequestHomes, changeRequestHomeTargetId } from '../change-requests/change-request-homes';
import { withFiles } from '../message-files/home-files';
import { recordMessageLinks } from '../message-files/message-link-hooks';
import { prepareChatMentions } from '../mentions/chat-mention-hooks';
import { guessImageMimeType, guessVideoMimeType } from '../filesystem-media';
import type { ChangeRequestGithubMirrorService } from '../change-requests/change-request-github-mirror-service';
import type { ChangeRequestService } from '../change-requests/change-request-service';
import type {
  ChangeRequestActor,
  ChangeRequestStatus,
  ChangeRequestView,
} from '../change-requests/change-request-types';
import type { ChangeRequestDomainEvent } from '../change-requests/change-request-events';
import type { HubRouteHandler, HubRouter } from '../hub-router';
import { openHubSseStream } from './hub-sse-stream';

type ChangeRequestRouteDependencies = {
  service: ChangeRequestService | null;
  githubMirrorService: ChangeRequestGithubMirrorService | null;
  writeSseEvent: (res: ServerResponse, event: string, data: unknown) => void;
  nowIso: () => string;
  subscribeToChanges?: (observer: (event: ChangeRequestDomainEvent) => void) => () => void;
  /** Subscribes the request's own chat to its comments, merge and close. */
  subscribeAuthorChat?: (request: ChangeRequestView) => Promise<void>;
  /** Gives the request's own chat its home before the request is answered, so it can write there at once. */
  grantAuthorHome?: (request: ChangeRequestView) => Promise<void>;
  /** Files a chat attaches to a comment, saved into the request's home: the Markdown that shows them. */
  attachFiles?: (chatId: string, refs: unknown[], root: string) => Promise<string>;
};

export function registerChangeRequestRoutes(
  apiRouter: HubRouter,
  deps: ChangeRequestRouteDependencies,
): void {
  const service = () => {
    if (!deps.service) {
      throw new ChangeRequestError(
        'Change requests are unavailable because the Hub database is unavailable.',
        503,
      );
    }
    return deps.service;
  };
  const githubMirrorService = () => {
    if (!deps.githubMirrorService) {
      throw new ChangeRequestError(
        'GitHub mirroring is unavailable because the Hub database is unavailable.',
        503,
      );
    }
    return deps.githubMirrorService;
  };
  const route = changeRequestRouter(apiRouter);

  route.get('/api/change-requests', async ({ url, json }) => {
    const requests = await service().list({
      droneId: url.searchParams.get('droneId')?.trim() || undefined,
      chatName: url.searchParams.get('chatName')?.trim() || undefined,
      status: statusFilter(url.searchParams.get('status')),
    });
    json(200, { ok: true, requests });
  });

  route.get('/api/change-requests/count', async ({ url, json }) => {
    const droneId = url.searchParams.get('droneId')?.trim();
    if (!droneId) throw new ChangeRequestError('droneId is required');
    const count = await service().countForDrone(droneId, statusFilter(url.searchParams.get('status')) ?? 'open');
    json(200, { ok: true, count });
  });

  route.get('/api/change-requests/events', async ({ req, res, url }) => {
    const droneId = url.searchParams.get('droneId')?.trim();
    if (!droneId) throw new ChangeRequestError('droneId is required');
    const { repositoryId } = await service().repositoryForDrone(droneId);
    openHubSseStream({
      request: req,
      response: res,
      writeEvent: deps.writeSseEvent,
      connectedData: { ok: true, droneId, at: deps.nowIso() },
      subscribe: () =>
        deps.subscribeToChanges?.((event) => {
          if (event.request.repositoryId !== repositoryId || res.destroyed || res.writableEnded) {
            return;
          }
          deps.writeSseEvent(res, 'change_request_changed', {
            droneId: event.request.droneId,
            requestNumber: event.requestNumber,
            stateVersion: event.stateVersion,
            status: event.request.status,
            updatedAt: event.request.updatedAt,
          });
        }),
    });
  });

  route.get('/api/change-requests/checkouts', async ({ url, json }) => {
    const checkouts = await service().checkoutsForDrone(url.searchParams.get('droneId'));
    json(200, { ok: true, checkouts });
  });

  route.get('/api/change-requests/policy', async ({ url, json }) => {
    const policy = await service().policyFor(policyScope(url));
    json(200, { ok: true, policy });
  });

  route.patch('/api/change-requests/policy', async ({ url, readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    const policy = await service().updatePolicy(policyScope(url), {
      protectedOriginBranches: body.protectedOriginBranches,
      acceptRisk: body.acceptRisk,
      deployKey: body.deployKey,
    });
    json(200, { ok: true, policy });
  });

  route.post('/api/change-requests', async ({ readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    const actor = requestActor(body.actor);
    // Mentions become links to their chats before it is made.
    const description = typeof body.description === 'string'
      ? await prepareChatMentions(body.description, null, actor.kind === 'chat' ? actor.id : null)
      : body.description;
    const request = await service().create({
      droneRef: String(body.droneRef ?? body.droneId ?? ''),
      chatName: optionalString(body.chatName),
      chatId: typeof body.chatId === 'string' ? body.chatId : null,
      title: String(body.title ?? ''),
      description: optionalString(description),
      source: optionalString(body.source),
      destinationBranch: optionalString(body.destinationBranch),
      destinationLocation: optionalString(body.destinationLocation),
      createFrom: optionalString(body.createFrom),
      actor: requestActor(body.actor),
    });
    await deps.grantAuthorHome?.(request);
    const notes = await recordMessageLinks(`change-request:${request.number}`, 'description', actor.kind === 'chat' ? actor.id : null, request.description ?? '');
    // Made from the Hub UI for one of a drone's chats: that chat hears about comments, as if it had made it.
    let subscriptionWarning: string | undefined;
    if (body.subscribeChat === true && deps.subscribeAuthorChat) {
      await deps.subscribeAuthorChat(request).catch((error: unknown) => {
        subscriptionWarning = `The change request was created, but its chat is not subscribed to its comments: ${
          error instanceof Error ? error.message : String(error)
        }`;
      });
    }
    json(201, { ok: true, request, ...(subscriptionWarning ? { subscriptionWarning } : {}), ...(notes.length ? { notes } : {}) });
  });

  route.get('/api/change-requests/:requestNumber', async ({ params, url, json }) => {
    const droneId = url.searchParams.get('droneId');
    const refresh = url.searchParams.get('refresh') === '1';
    const request = droneId
      ? await service().getForDrone(params.requestNumber, droneId, { refresh })
      : await service().get(params.requestNumber, { refresh });
    const homes = changeRequestHomes();
    json(200, {
      ok: true,
      request,
      // Its home: screenshots and notes beside the change. Made when first used.
      home: { workspaceId: changeRequestHomeTargetId(request.number), root: homes.root(request.number) },
    });
  });

  route.get('/api/change-requests/:requestNumber/home', async ({ params, json }) => {
    const number = Number(params.requestNumber);
    if (!Number.isSafeInteger(number) || number <= 0) throw new ChangeRequestError('A change request number is required.');
    // Only that it exists: the full view can mean git work.
    const record = service().record(number);
    const homes = changeRequestHomes();
    // An archived home (a month after the request ended) isn't made again: it is history now.
    if (record.status !== 'open' && !(await homes.exists(number)) && (await homes.archivedRoot(number))) {
      json(200, { ok: true, home: null, archived: true });
      return;
    }
    // Made when asked for, so an older request's home can take files too (it is a workspace once it exists).
    const root = await homes.ensure(number);
    json(200, { ok: true, home: { workspaceId: changeRequestHomeTargetId(number), root } });
  });

  // Reads the request's home: a folder's entries, or a text file. Anyone may read it.
  route.get('/api/change-requests/:requestNumber/home-file', async ({ params, url, json }) => {
    const request = service().record(params.requestNumber);
    const homes = changeRequestHomes();
    // After the home went to the archive it is read there.
    const archived = (await homes.exists(request.number)) ? null : await homes.archivedRoot(request.number);
    const result = await homes.read(request.number, String(url.searchParams.get('path') ?? ''), HOME_READ_BYTES, archived ?? undefined);
    if (result.kind === 'outside') throw new ChangeRequestError('That path is outside the change request’s home.', 403);
    if (result.kind === 'missing') throw new ChangeRequestError(`No ${result.path} in change request #${request.number}'s home.`, 404);
    const { kind: _kind, ...rest } = result;
    json(200, { ok: true, workspaceId: changeRequestHomeTargetId(request.number), ...rest });
  });

  route.get('/api/change-requests/:requestNumber/revisions', async ({ params, json }) => {
    const revisions = await service().revisions(params.requestNumber);
    json(200, { ok: true, revisions });
  });

  route.post(
    '/api/change-requests/:requestNumber/review-workspace',
    async ({ params, readJson, json }) => {
      const body = await readJson<Record<string, unknown>>();
      const workspace = await service().prepareReviewWorkspace({
        requestNumber: params.requestNumber,
        revision: body.revision,
        reviewerDroneRef: String(body.reviewerDroneRef ?? body.drone ?? ''),
      });
      json(201, { ok: true, workspace });
    },
  );

  route.post(
    '/api/change-requests/:requestNumber/review-workspace/promote',
    async ({ params, readJson, json }) => {
      const body = await readJson<Record<string, unknown>>();
      const request = await service().updateFromReviewWorkspace({
        requestNumber: params.requestNumber,
        workspaceId: String(body.workspaceId ?? ''),
        reviewerDroneRef: String(body.reviewerDroneRef ?? body.drone ?? ''),
        actor: requestActor(body.actor),
      });
      json(200, { ok: true, request });
    },
  );

  route.post('/api/change-requests/:requestNumber/refresh-assessment', async ({ params, json }) => {
    const request = await service().refreshAssessment(params.requestNumber);
    json(200, { ok: true, request });
  });

  route.patch('/api/change-requests/:requestNumber', async ({ params, readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    if (typeof body.description === 'string') {
      const editor = requestActor(body.actor);
      body.description = await prepareChatMentions(body.description, null, editor.kind === 'chat' ? editor.id : null);
    }
    const request = await service().update(params.requestNumber, {
      title: optionalString(body.title),
      description: optionalString(body.description),
      destinationBranch: optionalString(body.destinationBranch),
      destinationLocation: optionalString(body.destinationLocation),
      createFrom:
        body.createFrom === null ? null : typeof body.createFrom === 'string' ? body.createFrom : undefined,
      refreshSnapshot: typeof body.refreshSnapshot === 'boolean' ? body.refreshSnapshot : undefined,
      actor: requestActor(body.actor),
    });
    const actor = requestActor(body.actor);
    const notes = body.description !== undefined
      ? await recordMessageLinks(`change-request:${request.number}`, 'description', actor.kind === 'chat' ? actor.id : null, request.description ?? '')
      : [];
    json(200, { ok: true, request, ...(notes.length ? { notes } : {}) });
  });

  route.post('/api/change-requests/:requestNumber/close', async ({ params, readJson, json }) => {
    const body = (await readJson<Record<string, unknown>>().catch(() => null)) ?? {};
    const request = await service().close(params.requestNumber, body.actor ? requestActor(body.actor) : undefined);
    json(200, { ok: true, request });
  });

  // The change reached the destination without DroneHub (for instance a local commit pushed by hand).
  route.post('/api/change-requests/:requestNumber/mark-merged', async ({ params, readJson, json }) => {
    const body = (await readJson<Record<string, unknown>>().catch(() => null)) ?? {};
    const request = await service().markMerged(params.requestNumber, requestActor(body.actor));
    json(200, { ok: true, request });
  });

  route.patch('/api/change-requests/:requestNumber/follow-source', async ({ params, readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    const request = await service().setFollowSource(
      params.requestNumber,
      body.enabled === true,
      body.actor ? requestActor(body.actor) : undefined,
    );
    json(200, { ok: true, request });
  });

  route.get('/api/change-requests/:requestNumber/activity', async ({ params, json }) => {
    json(200, { ok: true, activity: service().activity(params.requestNumber) });
  });

  route.post('/api/change-requests/:requestNumber/land', async ({ params, readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    const method = body.method;
    if (method !== 'merge' && method !== 'commit' && method !== 'stage') {
      throw new ChangeRequestError('method must be merge, commit or stage');
    }
    const pins = body.pins && typeof body.pins === 'object' ? (body.pins as Record<string, unknown>) : null;
    const result = await service().land(params.requestNumber, {
      method,
      checkout: optionalString(body.checkout),
      branch: optionalString(body.branch),
      message: optionalString(body.message),
      pins: pins
        ? {
            revision: Number(pins.revision),
            destinationSha: String(pins.destinationSha ?? ''),
            candidateTreeSha: String(pins.candidateTreeSha ?? ''),
          }
        : undefined,
      actor: requestActor(body.actor),
      chat: requestChat(body.chat),
      startDrone: body.startDrone === true,
    });
    json(200, { ok: true, ...result });
  });

  route.get('/api/change-requests/:requestNumber/media', async ({ req, params, url, res }) => {
    let media: { bytes: Buffer; contentType: string };
    try {
      media = await service().revisionMedia(
        params.requestNumber,
        url.searchParams.get('revision') || undefined,
        url.searchParams.get('path'),
      );
    } catch (error) {
      // Not in the revision: the request's home may have it (a screenshot that isn't part of the change).
      if (!(error instanceof ChangeRequestError) || error.code !== 'file_not_found') throw error;
      const fromHome = await homeMedia(Number(params.requestNumber), String(url.searchParams.get('path') ?? ''));
      if (!fromHome) throw error;
      media = fromHome;
    }
    const { bytes, contentType } = media;
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      // SVGs may carry scripts; opened directly they must not run.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=300',
    };
    // Video players seek with byte ranges.
    const range = byteRange(req.headers.range, bytes.length);
    if (range === 'unsatisfiable') {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${bytes.length}` });
      res.end();
      return;
    }
    if (range) {
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${range.start}-${range.end}/${bytes.length}`,
        'Content-Length': String(range.end - range.start + 1),
      });
      res.end(bytes.subarray(range.start, range.end + 1));
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': String(bytes.length) });
    res.end(bytes);
  });

  route.get('/api/change-requests/:requestNumber/comments', async ({ params, url, json }) => {
    const threads = await service().listComments(params.requestNumber, {
      revision: url.searchParams.get('revision') || undefined,
      includeResolved: url.searchParams.get('includeResolved') !== '0',
      includeOutdated: url.searchParams.get('includeOutdated') !== '0',
    });
    json(200, { ok: true, threads });
  });

  route.post('/api/change-requests/:requestNumber/comments', async ({ params, readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    const actor = requestActor(body.actor);
    const requestNumber = service().record(params.requestNumber).number;
    // Mentions become links to their chats; a mentioned chat hears about mentions here.
    let text = await prepareChatMentions(String(body.body ?? ''), { kind: 'change-request', number: requestNumber }, actor.kind === 'chat' ? actor.id : null);
    // Files a chat attaches go into the request's home; the comment gets an image or link for each.
    if (Array.isArray(body.attachments) && body.attachments.length) {
      if (actor.kind !== 'chat' || !actor.id || !deps.attachFiles) {
        throw new ChangeRequestError('Attachments are files from a chat\'s workspaces.');
      }
      const record = service().record(params.requestNumber);
      const homes = changeRequestHomes();
      if (record.status !== 'open' && !(await homes.exists(record.number)) && (await homes.archivedRoot(record.number))) {
        throw new ChangeRequestError('This request\'s home is archived; link the files instead of attaching them.');
      }
      text = withFiles(text, await deps.attachFiles(actor.id, body.attachments, await homes.ensure(record.number)));
    }
    const result = await service().addComment(
      params.requestNumber,
      {
        body: text,
        path: optionalString(body.path),
        side: body.side === 'old' ? 'old' : body.side === 'new' ? 'new' : undefined,
        startLine: typeof body.startLine === 'number' ? body.startLine : undefined,
        endLine: typeof body.endLine === 'number' ? body.endLine : undefined,
        revision: typeof body.revision === 'number' ? body.revision : undefined,
        replyTo: optionalString(body.replyTo),
      },
      actor,
    );
    // Workspace files the comment links are recorded with a copy each, as channel messages' are.
    const comment = [...(result.thread?.comments ?? [])].reverse().find((item: { author?: { id?: string | null } }) => (item.author?.id ?? null) === actor.id);
    const notes = comment ? await recordMessageLinks(`change-request:${result.thread.requestNumber ?? Number(params.requestNumber)}`, comment.id, actor.kind === 'chat' ? actor.id : null, text) : [];
    json(201, { ok: true, ...result, ...(notes.length ? { notes } : {}) });
  });

  route.patch(
    '/api/change-requests/:requestNumber/comments/:commentId',
    async ({ params, readJson, json }) => {
      const body = await readJson<Record<string, unknown>>();
      if (body.deleted === true) {
        await service().deleteComment(params.requestNumber, params.commentId, requestActor(body.actor));
        // Nothing links from it any more.
        await recordMessageLinks(`change-request:${service().record(params.requestNumber).number}`, String(params.commentId), null, '');
      } else {
        const editor = requestActor(body.actor);
        body.body = await prepareChatMentions(
          String(body.body ?? ''),
          { kind: 'change-request', number: service().record(params.requestNumber).number },
          editor.kind === 'chat' ? editor.id : null,
        );
        await service().editComment(
          params.requestNumber,
          params.commentId,
          String(body.body ?? ''),
          editor,
          // Change request agents: once someone answered, a new finding goes in a reply, where the thread keeps it.
          { refuseAfterReplies: body.refuseAfterReplies === true },
        );
        await recordMessageLinks(
          `change-request:${service().record(params.requestNumber).number}`,
          String(params.commentId),
          editor.kind === 'chat' ? editor.id : null,
          String(body.body ?? ''),
        );
      }
      json(200, { ok: true });
    },
  );

  route.get(
    '/api/change-requests/:requestNumber/comments/:commentId/versions',
    async ({ params, json }) => {
      json(200, { ok: true, versions: service().commentVersions(params.requestNumber, params.commentId) });
    },
  );

  route.post(
    '/api/change-requests/:requestNumber/threads/:threadId/resolve',
    async ({ params, readJson, json }) => {
      const body = await readJson<Record<string, unknown>>();
      await service().resolveThread(
        params.requestNumber,
        params.threadId,
        body.resolved !== false,
        requestActor(body.actor),
      );
      json(200, { ok: true });
    },
  );

  route.post('/api/change-requests/:requestNumber/revert', async ({ params, readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    const request = await service().createRevert(params.requestNumber, requestActor(body.actor));
    json(201, { ok: true, request });
  });

  route.post(
    '/api/change-requests/:requestNumber/github/publish',
    async ({ params, readJson, json }) => {
      const body = await readJson<Record<string, unknown>>();
      const current = await service().get(params.requestNumber);
      if (current.githubMirror?.state === 'open') {
        await githubMirrorService().sync(params.requestNumber);
      } else {
        await githubMirrorService().publish(params.requestNumber, {
          merge: body.merge === true,
          mergeMethod: mergeMethod(body.mergeMethod),
          draft: body.draft === true,
          actor: requestActor(body.actor),
        });
      }
      const request = await service().get(params.requestNumber);
      json(201, { ok: true, request });
    },
  );

  route.post('/api/change-requests/:requestNumber/github/sync', async ({ params, json }) => {
    await githubMirrorService().sync(params.requestNumber);
    const request = await service().get(params.requestNumber);
    json(200, { ok: true, request });
  });

  route.post('/api/change-requests/:requestNumber/github/refresh', async ({ params, json }) => {
    await githubMirrorService().refresh(params.requestNumber);
    const request = await service().get(params.requestNumber);
    json(200, { ok: true, request });
  });

  route.patch('/api/change-requests/:requestNumber/github', async ({ params, readJson, json }) => {
    const body = await readJson<Record<string, unknown>>();
    if (typeof body.autoUpdate !== 'boolean') {
      throw new ChangeRequestError('autoUpdate must be a boolean');
    }
    await githubMirrorService().setAutoUpdate(params.requestNumber, body.autoUpdate);
    const request = await service().get(params.requestNumber);
    json(200, { ok: true, request });
  });

  route.post(
    '/api/change-requests/:requestNumber/github/merge',
    async ({ params, readJson, json }) => {
      const body = await readJson<Record<string, unknown>>();
      await githubMirrorService().merge(params.requestNumber, mergeMethod(body.method));
      const request = await service().get(params.requestNumber);
      json(200, { ok: true, request });
    },
  );

  route.post('/api/change-requests/:requestNumber/github/close', async ({ params, json }) => {
    await githubMirrorService().close(params.requestNumber);
    const request = await service().get(params.requestNumber);
    json(200, { ok: true, request });
  });

  route.get('/api/change-requests/:requestNumber/changes', async ({ params, url, json }) => {
    const changes = await service().changes(params.requestNumber, url.searchParams.get('revision'));
    const request = changes.request;
    json(200, {
      ok: true,
      id: request.droneId,
      name: request.droneName,
      repoRoot: request.repoRoot,
      reviewScopeId: `change-request:${request.number}:${changes.revision.number}`,
      baseSha: changes.revision.baseSha,
      headSha: changes.revision.snapshotSha,
      counts: changes.counts,
      entries: changes.entries,
      revision: changes.revision,
      mode: 'change-request',
      branchContext: {
        hostCurrent: request.destinationBranch,
        droneCurrent: request.source?.branch ?? null,
        droneConfigured: null,
        droneFromRef: request.destinationBranch,
      },
      request,
    });
  });

  route.get('/api/change-requests/:requestNumber/diff', async ({ params, url, json }) => {
    const result = await service().diff(
      params.requestNumber,
      url.searchParams.get('path') ?? '',
      Number(url.searchParams.get('contextLines')),
      url.searchParams.get('revision'),
    );
    json(200, {
      ok: true,
      id: result.request.droneId,
      name: result.request.droneName,
      repoRoot: result.request.repoRoot,
      baseSha: result.revision.baseSha,
      headSha: result.revision.snapshotSha,
      revision: result.revision,
      path: result.path,
      diff: result.diff,
      truncated: result.truncated,
      isBinary: false,
    });
  });
}

/** Routes whose ChangeRequestErrors become JSON errors with their status and code. */
export function changeRequestRouter(apiRouter: HubRouter) {
  const wrap =
    (handler: HubRouteHandler): HubRouteHandler =>
    async (context) => {
      try {
        await handler(context);
      } catch (error) {
        if (!(error instanceof ChangeRequestError)) throw error;
        context.json(error.statusCode, {
          ok: false,
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
          ...error.details,
        });
      }
    };
  return {
    get: (path: string, handler: HubRouteHandler) => apiRouter.get(path, wrap(handler)),
    patch: (path: string, handler: HubRouteHandler) => apiRouter.patch(path, wrap(handler)),
    post: (path: string, handler: HubRouteHandler) => apiRouter.post(path, wrap(handler)),
    delete: (path: string, handler: HubRouteHandler) => apiRouter.delete(path, wrap(handler)),
  };
}

function policyScope(url: URL): { droneId?: string; repoPath?: string } {
  return {
    droneId: url.searchParams.get('droneId')?.trim() || undefined,
    repoPath: url.searchParams.get('repoPath')?.trim() || undefined,
  };
}

function requestChat(value: unknown): { droneId: string; chatName: string } | undefined {
  const input = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const droneId = typeof input.droneId === 'string' ? input.droneId.trim() : '';
  const chatName = typeof input.chatName === 'string' ? input.chatName.trim() : '';
  return droneId && chatName ? { droneId, chatName } : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function requestActor(value: unknown): ChangeRequestActor {
  const input = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    kind: input.kind === 'chat' || input.kind === 'system' ? input.kind : 'user',
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : null,
    label: String(input.label ?? '').trim() || 'DroneHub user',
  };
}

const HOME_READ_BYTES = 512 * 1024;
const HOME_MEDIA_BYTES = 200 * 1024 * 1024;

/** An image or video from a change request's home, or null. */
async function homeMedia(requestNumber: number, relativeRaw: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!Number.isSafeInteger(requestNumber) || requestNumber <= 0) return null;
  const relative = relativeRaw.trim().replace(/^\.\//, '').replace(/^\/+/, '');
  if (!relative) return null;
  // Inside the home (or where it was archived), links followed: a link out of it serves nothing.
  const homes = changeRequestHomes();
  const archived = (await homes.exists(requestNumber)) ? null : await homes.archivedRoot(requestNumber);
  const target = await homes.resolveInside(requestNumber, relative, archived ?? undefined);
  if (!target) return null;
  const image = guessImageMimeType(target);
  const contentType = image.startsWith('image/') ? image : guessVideoMimeType(target);
  if (!contentType.startsWith('image/') && !contentType.startsWith('video/')) return null;
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > HOME_MEDIA_BYTES) return null;
    return { bytes: await fs.readFile(target), contentType };
  } catch {
    return null;
  }
}

/** A single "bytes=start-end" range; anything else is served whole. */
export function byteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (start >= size || end < start) return 'unsatisfiable';
  return { start, end };
}

function statusFilter(value: string | null): ChangeRequestStatus | undefined {
  return value === 'open' || value === 'merged' || value === 'closed' ? value : undefined;
}

function mergeMethod(value: unknown): 'merge' | 'rebase' | 'squash' {
  return value === 'merge' || value === 'rebase' || value === 'squash' ? value : 'squash';
}
