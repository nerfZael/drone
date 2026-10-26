import type { HubRouter } from '../hub-router';
import type { ResolvedDrone } from '../drone-lifecycle-service';
import {
  normalizeChatCurrentWorktree,
  normalizeWorktreePath,
  type ChatCurrentWorktree,
  type RepoWorktree,
  type RepoWorktrees,
} from '../repo-worktrees';

type ChatRef = { droneId: string; chatName: string };

export type RepoWorktreeRouteDependencies = {
  worktrees: Pick<RepoWorktrees, 'list' | 'find' | 'create' | 'checkRemoval' | 'remove' | 'renameBranch'>;
  /** The drone with a repository attached; throws an error with `status` otherwise. */
  resolveRepoDrone: (ref: string) => Promise<ResolvedDrone & { runtime: 'host' | 'container' }>;
  readChatWorktree: (chat: ChatRef) => Promise<unknown>;
  /** Throws an error with `status` 404 when the chat does not exist. */
  writeChatWorktree: (chat: ChatRef, worktree: ChatCurrentWorktree | null) => Promise<void>;
  now?: () => string;
};

/**
 * The worktrees of a drone's repository, and the one each chat says it works in. Agents report theirs through the
 * DroneHub MCP server; the Changes explorer lists the worktrees and follows the chat it is shown with.
 */
export function registerRepoWorktreeRoutes(router: HubRouter, deps: RepoWorktreeRouteDependencies) {
  const statusOf = (error: any) => (typeof error?.status === 'number' ? error.status : 400);
  const now = deps.now ?? (() => new Date().toISOString());

  /** The chat's worktree as the explorer should use it: null when it is gone or is the main checkout. */
  const chatWorktreeIn = (
    runtime: 'host' | 'container',
    worktrees: RepoWorktree[],
    stored: ChatCurrentWorktree | null,
  ) => {
    if (!stored) return null;
    const wanted = normalizeWorktreePath(runtime, stored.path);
    const listed = worktrees.find((worktree) => worktree.path === wanted) ?? null;
    return { ...stored, available: Boolean(listed), main: Boolean(listed?.main), branch: listed?.branch ?? stored.branch };
  };

  // GET /api/drones/:drone/repo/worktrees?chat=<name>
  router.get('/api/drones/:drone/repo/worktrees', async ({ params, url, json, fail }) => {
    try {
      const resolved = await deps.resolveRepoDrone(params.drone);
      const worktrees = await deps.worktrees.list(resolved.id, resolved.drone);
      const chatName = url.searchParams.get('chat')?.trim() || '';
      const stored = chatName
        ? normalizeChatCurrentWorktree(await deps.readChatWorktree({ droneId: resolved.id, chatName }).catch(() => null))
        : null;
      json(200, {
        ok: true,
        id: resolved.id,
        runtime: resolved.runtime,
        worktrees,
        chatWorktree: chatWorktreeIn(resolved.runtime, worktrees, stored),
      });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // POST /api/drones/:drone/repo/worktrees  { branch: string, base?: string, path?: string }
  router.post('/api/drones/:drone/repo/worktrees', async ({ params, readJson, json, fail }) => {
    try {
      const body = (await readJson<{ branch?: unknown; base?: unknown; path?: unknown }>()) ?? {};
      const resolved = await deps.resolveRepoDrone(params.drone);
      const worktree = await deps.worktrees.create(resolved.id, resolved.drone, {
        branch: typeof body.branch === 'string' ? body.branch : '',
        ...(typeof body.base === 'string' ? { base: body.base } : {}),
        ...(typeof body.path === 'string' ? { path: body.path } : {}),
      });
      json(200, { ok: true, worktree });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // POST /api/drones/:drone/repo/worktrees/branch  { path: string, branch: string }: renames the worktree's branch.
  router.post('/api/drones/:drone/repo/worktrees/branch', async ({ params, readJson, json, fail }) => {
    try {
      const body = (await readJson<{ path?: unknown; branch?: unknown }>()) ?? {};
      const resolved = await deps.resolveRepoDrone(params.drone);
      const worktree = await deps.worktrees.renameBranch(resolved.id, resolved.drone, {
        path: typeof body.path === 'string' ? body.path : '',
        branch: typeof body.branch === 'string' ? body.branch : '',
      });
      json(200, { ok: true, worktree });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // GET /api/drones/:drone/repo/worktrees/check?path=<path>: what removing it would lose.
  router.get('/api/drones/:drone/repo/worktrees/check', async ({ params, url, json, fail }) => {
    try {
      const resolved = await deps.resolveRepoDrone(params.drone);
      json(200, { ok: true, check: await deps.worktrees.checkRemoval(resolved.id, resolved.drone, url.searchParams.get('path') ?? '') });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // POST /api/drones/:drone/repo/worktrees/remove  { path: string, deleteBranch?: boolean, force?: boolean }
  router.post('/api/drones/:drone/repo/worktrees/remove', async ({ params, readJson, json, fail }) => {
    try {
      const body = (await readJson<{ path?: unknown; deleteBranch?: unknown; force?: unknown }>()) ?? {};
      const resolved = await deps.resolveRepoDrone(params.drone);
      const removed = await deps.worktrees.remove(resolved.id, resolved.drone, {
        path: typeof body.path === 'string' ? body.path : '',
        deleteBranch: body.deleteBranch === true,
        force: body.force === true,
      });
      json(200, { ok: true, removed });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // GET /api/drones/:drone/chats/:chat/worktree
  router.get('/api/drones/:drone/chats/:chat/worktree', async ({ params, json, fail }) => {
    try {
      const resolved = await deps.resolveRepoDrone(params.drone);
      const stored = normalizeChatCurrentWorktree(
        await deps.readChatWorktree({ droneId: resolved.id, chatName: params.chat || 'default' }),
      );
      const worktrees = await deps.worktrees.list(resolved.id, resolved.drone);
      json(200, { ok: true, worktree: chatWorktreeIn(resolved.runtime, worktrees, stored) });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });

  // POST /api/drones/:drone/chats/:chat/worktree  { path?: string, branch?: string, clear?: boolean }
  router.post('/api/drones/:drone/chats/:chat/worktree', async ({ params, readJson, json, fail }) => {
    try {
      const body = (await readJson<{ path?: unknown; branch?: unknown; clear?: unknown }>()) ?? {};
      const resolved = await deps.resolveRepoDrone(params.drone);
      const chat = { droneId: resolved.id, chatName: params.chat || 'default' };
      const requestedPath = typeof body.path === 'string' ? body.path.trim() : '';
      const requestedBranch = typeof body.branch === 'string' ? body.branch.trim() : '';
      if (body.clear === true || (!requestedPath && !requestedBranch)) {
        await deps.writeChatWorktree(chat, null);
        json(200, { ok: true, worktree: null, main: true });
        return;
      }
      const worktree = await deps.worktrees.find(resolved.id, resolved.drone, {
        ...(requestedPath ? { path: requestedPath } : {}),
        ...(requestedBranch ? { branch: requestedBranch } : {}),
      });
      // The main checkout is what everyone sees anyway; reporting it clears the chat's worktree.
      const stored = worktree.main ? null : { path: worktree.path, branch: worktree.branch, reportedAt: now() };
      await deps.writeChatWorktree(chat, stored);
      json(200, { ok: true, worktree: stored, main: worktree.main, path: worktree.path, branch: worktree.branch });
    } catch (error: any) {
      fail(statusOf(error), error?.message ?? String(error));
    }
  });
}
