import path from 'node:path';

import { ShortLivedSingleFlightCache } from './repo-changes-scan-cache';

/** A checkout of a drone's repository, as `git worktree list` reports it. The first one is the main checkout. */
export type RepoWorktree = {
  path: string;
  /** Short branch name; null when HEAD is detached. */
  branch: string | null;
  head: string | null;
  main: boolean;
};

/** The worktree a chat said it works in, as kept on the chat entry. */
export type ChatCurrentWorktree = {
  path: string;
  branch: string | null;
  reportedAt: string;
};

type GitResult = { code: number; stdout: string; stderr: string };

/** Where a drone's repository is and how to run git there, for its runtime. */
export type DroneRepoGit = {
  runtime: 'host' | 'container';
  /** The checkout the drone was given; the Changes explorer shows it unless asked for another worktree. */
  mainPath: () => Promise<string>;
  run: (cwd: string, args: string[]) => Promise<GitResult>;
};

export function parseGitWorktreeList(porcelain: string): RepoWorktree[] {
  const worktrees: RepoWorktree[] = [];
  for (const block of porcelain.split(/\n\s*\n/)) {
    let worktreePath = '';
    let branch: string | null = null;
    let head: string | null = null;
    let bare = false;
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) worktreePath = line.slice('worktree '.length).trim();
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim() || null;
      else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '') || null;
      else if (line.trim() === 'bare') bare = true;
    }
    // A bare repository has no files to show.
    if (!worktreePath || bare) continue;
    worktrees.push({ path: worktreePath, branch, head, main: worktrees.length === 0 });
  }
  return worktrees;
}

export function normalizeWorktreePath(runtime: 'host' | 'container', raw: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (runtime === 'host') return path.resolve(text);
  const normalized = path.posix.normalize(text.startsWith('/') ? text : `/${text}`);
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

function statusError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

/**
 * The worktrees of drones' repositories. The Changes explorer may show any of them, but only ones git lists for the
 * drone's repository, so a request cannot point the repository routes at an arbitrary folder.
 */
export class RepoWorktrees {
  private readonly cache = new ShortLivedSingleFlightCache<RepoWorktree[]>(3_000);

  constructor(private readonly gitFor: (drone: any) => DroneRepoGit) {}

  async list(droneId: string, drone: any): Promise<RepoWorktree[]> {
    const git = this.gitFor(drone);
    const mainPath = await git.mainPath();
    return await this.cache.getOrLoad(`${git.runtime}\0${droneId}\0${mainPath}`, async () => {
      const result = await git.run(mainPath, ['worktree', 'list', '--porcelain']);
      if (result.code !== 0) {
        throw new Error(String(result.stderr || result.stdout || 'git worktree list failed').trim());
      }
      const listed = parseGitWorktreeList(result.stdout).map((worktree) => ({
        ...worktree,
        path: normalizeWorktreePath(git.runtime, worktree.path),
      }));
      // The drone's checkout is the main one here even when it is itself a linked worktree.
      const main = normalizeWorktreePath(git.runtime, mainPath);
      const ordered = [
        ...listed.filter((worktree) => worktree.path === main),
        ...listed.filter((worktree) => worktree.path !== main),
      ];
      if (ordered[0]?.path !== main) ordered.unshift({ path: main, branch: null, head: null, main: true });
      return ordered.map((worktree, index) => ({ ...worktree, main: index === 0 }));
    });
  }

  /** The listed worktree at exactly this path; throws when there is none. */
  async require(droneId: string, drone: any, requestedPath: string): Promise<RepoWorktree> {
    const git = this.gitFor(drone);
    const wanted = normalizeWorktreePath(git.runtime, requestedPath);
    const worktree = (await this.list(droneId, drone)).find((candidate) => candidate.path === wanted);
    if (!worktree) throw statusError(`not a worktree of this drone's repository: ${requestedPath}`, 404);
    return worktree;
  }

  /**
   * The worktree an agent means: by branch, or by any path inside a worktree (it may report the folder it is in).
   * The Hub's list is read fresh, since the agent has usually just created the worktree.
   */
  async find(droneId: string, drone: any, input: { path?: string; branch?: string }): Promise<RepoWorktree> {
    const git = this.gitFor(drone);
    this.cache.invalidate();
    const worktrees = await this.list(droneId, drone);
    const branch = String(input.branch ?? '').trim().replace(/^refs\/heads\//, '');
    if (branch) {
      const match = worktrees.find((worktree) => worktree.branch === branch);
      if (!match) throw statusError(`no worktree of this drone's repository has branch "${branch}" checked out`, 404);
      return match;
    }
    const requested = normalizeWorktreePath(git.runtime, String(input.path ?? ''));
    if (!requested) throw statusError('give the worktree path or its branch', 400);
    const direct = worktrees.find((worktree) => worktree.path === requested);
    if (direct) return direct;
    const topLevel = await git.run(requested, ['rev-parse', '--show-toplevel']).catch(() => null);
    const root = topLevel?.code === 0 ? normalizeWorktreePath(git.runtime, topLevel.stdout) : '';
    const match = root ? worktrees.find((worktree) => worktree.path === root) : undefined;
    if (!match) {
      throw statusError(
        `${input.path} is not in a worktree of this drone's repository. Worktrees: ${worktrees.map((worktree) => worktree.path).join(', ')}`,
        404,
      );
    }
    return match;
  }

  /**
   * A new worktree with a new branch made from `base` (a branch, a commit, or another worktree's path, which means its
   * HEAD). It goes beside the drone's checkout unless `path` says where.
   */
  async create(droneId: string, drone: any, input: { base?: string; branch: string; path?: string }): Promise<RepoWorktree> {
    const git = this.gitFor(drone);
    const mainPath = await git.mainPath();
    const branch = cleanBranchName(input.branch);
    if (!branch) throw statusError('give the new branch a name', 400);
    const exists = await git.run(mainPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    if (exists.code === 0) throw statusError(`a branch named "${branch}" already exists`, 409);
    let base = String(input.base ?? '').trim();
    const worktrees = await this.list(droneId, drone);
    const baseWorktree = base ? worktrees.find((worktree) => worktree.path === normalizeWorktreePath(git.runtime, base)) : undefined;
    if (baseWorktree) base = baseWorktree.head ?? baseWorktree.branch ?? '';
    if (!base) base = 'HEAD';
    const join = git.runtime === 'host' ? path.join : path.posix.join;
    const dirname = git.runtime === 'host' ? path.dirname : path.posix.dirname;
    const basename = git.runtime === 'host' ? path.basename : path.posix.basename;
    let target = String(input.path ?? '').trim();
    if (!target) {
      const main = normalizeWorktreePath(git.runtime, mainPath);
      target = join(dirname(main), `${basename(main)}-${branch.replace(/\//g, '-')}`);
    }
    target = normalizeWorktreePath(git.runtime, target);
    const added = await git.run(mainPath, ['worktree', 'add', '-b', branch, target, base]);
    if (added.code !== 0) throw gitError(added, 'git worktree add failed');
    this.cache.invalidate();
    return await this.require(droneId, drone, target);
  }

  /** Renames the branch checked out in a worktree; its folder stays where it is. */
  async renameBranch(droneId: string, drone: any, input: { path: string; branch: string }): Promise<RepoWorktree> {
    const git = this.gitFor(drone);
    const worktree = await this.require(droneId, drone, input.path);
    if (!worktree.branch) throw statusError('the worktree has no branch checked out', 400);
    const branch = cleanBranchName(input.branch);
    if (!branch) throw statusError('give the branch a name', 400);
    if (branch === worktree.branch) return worktree;
    const renamed = await git.run(worktree.path, ['branch', '-m', worktree.branch, branch]);
    if (renamed.code !== 0) throw gitError(renamed, 'git branch -m failed');
    this.cache.invalidate();
    return await this.require(droneId, drone, worktree.path);
  }

  async checkRemoval(droneId: string, drone: any, worktreePath: string): Promise<WorktreeRemovalCheck> {
    const git = this.gitFor(drone);
    this.cache.invalidate();
    const worktree = await this.require(droneId, drone, worktreePath);
    const mainPath = await git.mainPath();
    const status = await git.run(worktree.path, ['status', '--porcelain']);
    const uncommitted = status.code === 0 ? status.stdout.split('\n').filter((line) => line.trim()).length : 0;
    let unsharedCommits = 0;
    if (worktree.branch) {
      const counted = await git.run(mainPath, [
        'rev-list', '--count', `refs/heads/${worktree.branch}`, '--not', `--exclude=${worktree.branch}`, '--branches', '--remotes',
      ]);
      unsharedCommits = counted.code === 0 ? Number.parseInt(counted.stdout.trim(), 10) || 0 : 0;
    }
    const others = worktree.branch
      ? (await this.list(droneId, drone)).filter((other) => other.path !== worktree.path && other.branch === worktree.branch).map((other) => other.path)
      : [];
    return { path: worktree.path, branch: worktree.branch, main: worktree.main, uncommitted, unsharedCommits, checkedOutElsewhere: others };
  }

  /**
   * Removes a worktree and, with `deleteBranch`, its branch. Refuses to lose work unless `force`: uncommitted files, or
   * commits only this branch has. The main checkout is never removed.
   */
  async remove(droneId: string, drone: any, input: { path: string; deleteBranch: boolean; force: boolean }): Promise<WorktreeRemovalCheck> {
    const git = this.gitFor(drone);
    const check = await this.checkRemoval(droneId, drone, input.path);
    if (check.main) throw statusError("the drone's own checkout cannot be removed", 400);
    if (!input.force && check.uncommitted > 0) throw statusError(`${check.uncommitted} uncommitted change${check.uncommitted === 1 ? '' : 's'} would be lost`, 409);
    if (input.deleteBranch && check.branch && !input.force && check.unsharedCommits > 0) {
      throw statusError(`${check.unsharedCommits} commit${check.unsharedCommits === 1 ? '' : 's'} on "${check.branch}" ${check.unsharedCommits === 1 ? 'is' : 'are'} on no other branch or remote`, 409);
    }
    const mainPath = await git.mainPath();
    const removed = await git.run(mainPath, ['worktree', 'remove', ...(input.force ? ['--force'] : []), check.path]);
    if (removed.code !== 0) throw gitError(removed, 'git worktree remove failed');
    this.cache.invalidate();
    if (input.deleteBranch && check.branch && check.checkedOutElsewhere.length === 0) {
      const deleted = await git.run(mainPath, ['branch', '-D', check.branch]);
      if (deleted.code !== 0) throw gitError(deleted, `the worktree is gone, but its branch "${check.branch}" was not deleted`);
    }
    return check;
  }
}

/** What removing a worktree would lose, for the confirmation that comes before it. */
export type WorktreeRemovalCheck = {
  path: string;
  branch: string | null;
  main: boolean;
  /** Files changed and not committed, as `git status --porcelain` lists them. */
  uncommitted: number;
  /** Commits on the branch that no other branch or remote has. */
  unsharedCommits: number;
  /** Other worktrees with the same branch checked out: the branch cannot be deleted then. */
  checkedOutElsewhere: string[];
};

function gitError(result: GitResult, fallback: string): Error & { status: number } {
  return statusError(String(result.stderr || result.stdout || fallback).trim(), 409);
}

/** A branch name git accepts, from what the user typed. */
export function cleanBranchName(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[~^:?*[\\\x00-\x1f\x7f]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/\/{2,}/g, '/')
    .replace(/^[-./]+|[./]+$/g, '')
    .replace(/\.lock$/i, '');
}

/** The drone entry as the repository routes should see it when they read the given worktree. */
export function droneEntryForWorktree(drone: any, runtime: 'host' | 'container', worktreePath: string): any {
  if (runtime === 'host') {
    return {
      ...drone,
      repoPath: worktreePath,
      ...(drone?.repo?.dest ? { repo: { ...drone.repo, dest: worktreePath } } : {}),
    };
  }
  return { ...drone, repo: { ...(drone?.repo ?? {}), dest: worktreePath } };
}

export function normalizeChatCurrentWorktree(value: unknown): ChatCurrentWorktree | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const worktreePath = typeof record.path === 'string' ? record.path.trim() : '';
  if (!worktreePath) return null;
  return {
    path: worktreePath,
    branch: typeof record.branch === 'string' && record.branch.trim() ? record.branch.trim() : null,
    reportedAt: typeof record.reportedAt === 'string' ? record.reportedAt : '',
  };
}
