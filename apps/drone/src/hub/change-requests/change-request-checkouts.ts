import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { RunResult } from '../../host/dvm';
import { isHiddenDroneEntry } from '../hidden-drones';
import { ChangeRequestError } from './change-request-error';
import type { RunHostCommand } from './change-request-git';
import type {
  ChangeRequestCheckoutRef,
  ChangeRequestCheckoutView,
  ChangeRequestLocation,
} from './change-request-types';

export type ResolvedChangeRequestDrone =
  | { kind: 'real'; id: string; drone: any }
  | { kind: 'pending'; id: string; pending: any }
  | null;

export type ChangeRequestCheckoutDependencies = {
  runHostCommand: RunHostCommand;
  storagePath: (...segments: string[]) => string;
  /** A drone's lifecycle entry: name, runtime, container and paths, without its chats. */
  resolveDrone: (ref: string) => Promise<ResolvedChangeRequestDrone>;
  /** A drone entry with its chats, for the few reads that need a chat's id or worktree; slower than `resolveDrone`. */
  resolveDroneWithChats?: (ref: string) => Promise<ResolvedChangeRequestDrone>;
  /** Every registered drone entry; used to find the checkouts of a repository. */
  listDrones: () => Promise<Array<{ id: string; drone: any }>>;
  /** Runs a command in a drone's container without starting it. */
  runCommandInDrone?: (input: {
    containerName: string;
    command: string;
    args: string[];
    timeoutMs?: number;
  }) => Promise<RunResult>;
  copyToContainer?: (
    containerName: string,
    sourcePath: string,
    destinationPath: string,
    options?: { timeoutMs?: number; containerAlreadyReady?: boolean },
  ) => Promise<void>;
  copyFromContainer?: (
    containerName: string,
    sourcePath: string,
    destinationPath: string,
    options?: { timeoutMs?: number },
  ) => Promise<void>;
};

const GIT_TIMEOUT_MS = 120_000;
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

export function checkoutId(checkout: ChangeRequestCheckoutRef): string {
  return checkout.runtime === 'host'
    ? `host:${checkout.path}`
    : `drone:${checkout.droneId}:${checkout.path}`;
}

export function parseCheckoutId(raw: unknown): ChangeRequestCheckoutRef {
  const value = String(raw ?? '').trim();
  if (value.startsWith('host:')) {
    const checkoutPath = value.slice('host:'.length);
    if (path.isAbsolute(checkoutPath)) return { runtime: 'host', path: path.resolve(checkoutPath) };
  }
  const match = value.match(/^drone:([^:]+):(\/.*)$/);
  if (match) {
    return { runtime: 'container', droneId: match[1]!, path: path.posix.normalize(match[2]!) };
  }
  throw new ChangeRequestError(
    `Invalid checkout id: ${value || '(empty)'}. Use an id from list_repository_checkouts.`,
    400,
    'checkout_invalid',
  );
}

/** Short, ref-safe key for a checkout, used in review-store tracking refs. */
export function checkoutKey(checkout: ChangeRequestCheckoutRef): string {
  return crypto.createHash('sha256').update(checkoutId(checkout)).digest('hex').slice(0, 16);
}

export function locationKey(location: ChangeRequestLocation): string {
  return location.kind === 'origin' ? 'origin' : checkoutKey(location.checkout);
}

export function locationId(location: ChangeRequestLocation): string {
  return location.kind === 'origin' ? 'origin' : checkoutId(location.checkout);
}

export function parseLocation(raw: unknown): ChangeRequestLocation {
  const value = String(raw ?? '').trim();
  if (!value || value === 'origin') return { kind: 'origin' };
  return { kind: 'checkout', checkout: parseCheckoutId(value) };
}

export function sameLocation(left: ChangeRequestLocation, right: ChangeRequestLocation): boolean {
  return locationId(left) === locationId(right);
}

/** Git in one checkout, on the host or inside a drone container. */
export type CheckoutRuntime = {
  checkout: ChangeRequestCheckoutRef;
  label: string;
  /** Runs `git -C <checkout> ...`; never throws for a non-zero exit. */
  git(args: string[], options?: { timeoutMs?: number; env?: Record<string, string> }): Promise<RunResult>;
  /** Copies a host file into the runtime and returns its path there. */
  receiveFile(hostPath: string): Promise<string>;
  /** Copies a runtime file to the host. */
  sendFile(runtimePath: string, hostPath: string): Promise<void>;
  removeFile(runtimePath: string): Promise<void>;
  /** A path for a temporary file in the runtime; its folder exists. */
  tempFile(name: string): Promise<string>;
};

function unavailable(message: string, details: Record<string, unknown> = {}): ChangeRequestError {
  return new ChangeRequestError(message, 409, 'checkout_unavailable', details);
}

function looksLikeContainerUnavailable(text: string): boolean {
  const value = text.toLowerCase();
  return (
    value.includes('is not running') ||
    value.includes('no such container') ||
    (value.includes('container') && value.includes('not found'))
  );
}

export class ChangeRequestCheckouts {
  constructor(private readonly deps: ChangeRequestCheckoutDependencies) {}

  /** Canonical host root of the repository a drone works in. */
  async repositoryRootForDrone(
    droneRef: string,
    opts: { withChats?: boolean } = {},
  ): Promise<{ root: string; drone: any; droneId: string }> {
    const resolved = await this.realDrone(droneRef, opts.withChats);
    const repoPath = String(resolved.drone?.repoPath ?? '').trim();
    if (!repoPath) throw new ChangeRequestError('drone has no attached repository');
    return { root: await this.hostRepositoryRoot(repoPath), drone: resolved.drone, droneId: resolved.id };
  }

  /** The main checkout of a host path's repository, also for linked worktrees. */
  async hostRepositoryRoot(anyPath: string): Promise<string> {
    const result = await this.deps.runHostCommand('git', [
      '-C',
      anyPath,
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]);
    const commonDir = result.stdout.trim();
    if (result.code !== 0 || !commonDir) {
      throw new ChangeRequestError(`Not a Git repository: ${anyPath}`, 409, 'repository_missing');
    }
    const resolved = path.resolve(commonDir);
    return path.basename(resolved) === '.git' ? path.dirname(resolved) : resolved;
  }

  /**
   * The checkout a chat works in: the top of its reported worktree (which may
   * be any path inside it), else its drone's checkout.
   */
  async defaultCheckoutForChat(droneRef: string, chatName?: string): Promise<ChangeRequestCheckoutRef> {
    const resolved = await this.realDrone(droneRef, Boolean(chatName));
    const drone = resolved.drone;
    const chat = chatName ? drone?.chats?.[chatName] : null;
    const reported = String(chat?.currentWorktree?.path ?? '').trim();
    if (droneRuntime(drone) === 'host') {
      const start = path.resolve(reported || String(drone?.repoPath ?? '').trim());
      const top = await this.deps.runHostCommand('git', ['-C', start, 'rev-parse', '--show-toplevel']);
      return { runtime: 'host', path: top.code === 0 && top.stdout.trim() ? top.stdout.trim() : start };
    }
    const start = path.posix.normalize(reported || containerRepoPath(drone));
    const runtime = this.containerRuntime({ runtime: 'container', droneId: resolved.id, path: start }, drone);
    const top = await runtime.git(['rev-parse', '--show-toplevel']);
    return {
      runtime: 'container',
      droneId: resolved.id,
      path: top.code === 0 && top.stdout.trim() ? top.stdout.trim() : start,
    };
  }

  /**
   * Opens a checkout for Git commands after proving it is a top-level checkout
   * of the given repository. Throws checkout_unavailable for a stopped drone.
   */
  async open(checkout: ChangeRequestCheckoutRef, repoRoot: string): Promise<CheckoutRuntime> {
    const runtime = await this.runtime(checkout);
    const top = await runtime.git(['rev-parse', '--show-toplevel']);
    if (checkout.runtime === 'container' && top.code !== 0 && looksLikeContainerUnavailable(top.stderr)) {
      throw unavailable(`${runtime.label} is stopped. Start it to use this checkout.`, {
        droneId: checkout.droneId,
      });
    }
    const topLevel = top.stdout.trim();
    const expected =
      checkout.runtime === 'host'
        ? await fs.realpath(checkout.path).catch(() => path.resolve(checkout.path))
        : checkout.path;
    if (top.code !== 0 || !topLevel || topLevel !== expected) {
      throw unavailable(`${runtime.label} is not the top of a Git checkout.`);
    }
    if (checkout.runtime === 'host') {
      if ((await this.hostRepositoryRoot(checkout.path)) !== repoRoot) {
        throw new ChangeRequestError(
          `${runtime.label} belongs to a different repository.`,
          409,
          'checkout_repository_mismatch',
        );
      }
    } else {
      const { root, drone } = await this.repositoryRootForDrone(checkout.droneId);
      // The path must be the drone's own clone or one of its worktrees, not
      // some other repository that happens to live in the container.
      const mainPath = containerRepoPath(drone);
      const listed =
        checkout.path === mainPath
          ? null
          : await this.containerRuntime({ ...checkout, path: mainPath }, drone).git(['worktree', 'list', '--porcelain']);
      const inDroneRepo =
        listed === null || parseWorktreeList(listed.stdout).some((worktree) => worktree.path === checkout.path);
      if (root !== repoRoot || !inDroneRepo) {
        throw new ChangeRequestError(
          `${runtime.label} belongs to a different repository.`,
          409,
          'checkout_repository_mismatch',
        );
      }
    }
    return runtime;
  }

  async runtime(checkout: ChangeRequestCheckoutRef): Promise<CheckoutRuntime> {
    if (checkout.runtime === 'host') return this.hostRuntime(checkout);
    const resolved = await this.realDrone(checkout.droneId);
    if (droneRuntime(resolved.drone) === 'host') {
      throw new ChangeRequestError(
        `Drone ${checkout.droneId} runs on the host; use its host checkout id.`,
        409,
        'checkout_invalid',
      );
    }
    return this.containerRuntime(checkout, resolved.drone);
  }

  /** Every checkout of a repository: host worktrees plus each attached drone's checkouts. */
  /**
   * Every checkout of the repository: the host's worktrees, then each drone's. Git runs in up to
   * CHECKOUT_LIST_CONCURRENCY checkouts at once; one at a time took ~9 s with a hundred drones.
   * Change request agent containers are left out: they are the Hub's, not places to land work.
   */
  async list(repoRoot: string): Promise<ChangeRequestCheckoutView[]> {
    const hostDrones = new Map<string, { id: string; name: string }>();
    const drones = (await this.deps.listDrones()).filter((entry) => !isHiddenDroneEntry(entry.drone));
    // Drones of one repository share a path; resolve each path once.
    const roots = new Map<string, Promise<string | null>>();
    const rootOf = (repoPath: string) => {
      let root = roots.get(repoPath);
      if (!root) {
        root = this.hostRepositoryRoot(repoPath).catch(() => null);
        roots.set(repoPath, root);
      }
      return root;
    };
    const resolved = await mapWithConcurrency(drones, CHECKOUT_LIST_CONCURRENCY, async (entry) => {
      const repoPath = String(entry.drone?.repoPath ?? '').trim();
      return repoPath && (await rootOf(repoPath)) === repoRoot ? entry : null;
    });
    const attached: Array<{ id: string; drone: any }> = [];
    for (const entry of resolved) {
      if (!entry) continue;
      if (droneRuntime(entry.drone) === 'host') {
        hostDrones.set(path.resolve(String(entry.drone.repoPath).trim()), { id: entry.id, name: droneName(entry) });
      } else {
        attached.push(entry);
      }
    }
    const hostWorktrees = await this.deps.runHostCommand('git', [
      '-C',
      repoRoot,
      'worktree',
      'list',
      '--porcelain',
    ]);
    const hostViews = await mapWithConcurrency(
      parseWorktreeList(hostWorktrees.stdout).filter((worktree) => !worktree.bare),
      CHECKOUT_LIST_CONCURRENCY,
      async (worktree): Promise<ChangeRequestCheckoutView> => {
        const checkout: ChangeRequestCheckoutRef = { runtime: 'host', path: path.resolve(worktree.path) };
        const owner = hostDrones.get(checkout.path) ?? null;
        return {
          id: checkoutId(checkout),
          checkout,
          label: owner ? `${owner.name} (host)` : hostLabel(checkout.path, repoRoot),
          droneId: owner?.id ?? null,
          droneName: owner?.name ?? null,
          available: true,
          branch: worktree.branch,
          headSha: worktree.head,
          clean: await this.hostClean(checkout.path),
          isMainCheckout: checkout.path === repoRoot,
        };
      },
    );
    const droneViews = await mapWithConcurrency(attached, CHECKOUT_LIST_CONCURRENCY, (entry) =>
      this.containerCheckouts(entry),
    );
    return [...hostViews, ...droneViews.flat()];
  }

  /** A container drone's checkouts: its repository and the worktrees in it, or the repository marked unavailable. */
  private async containerCheckouts(entry: { id: string; drone: any }): Promise<ChangeRequestCheckoutView[]> {
    const name = droneName(entry);
    const mainPath = containerRepoPath(entry.drone);
    const runtime = this.containerRuntime({ runtime: 'container', droneId: entry.id, path: mainPath }, entry.drone);
    const listed = await runtime.git(['worktree', 'list', '--porcelain'], { timeoutMs: 15_000 });
    if (listed.code !== 0) {
      const checkout: ChangeRequestCheckoutRef = { runtime: 'container', droneId: entry.id, path: mainPath };
      return [
        {
          id: checkoutId(checkout),
          checkout,
          label: name,
          droneId: entry.id,
          droneName: name,
          available: false,
          branch: null,
          headSha: null,
          clean: null,
          isMainCheckout: true,
        },
      ];
    }
    const worktrees = parseWorktreeList(listed.stdout).filter(
      (worktree) => !worktree.bare && !worktree.path.includes('/.dronehub-change-request-reviews/'),
    );
    return await Promise.all(
      worktrees.map(async (worktree): Promise<ChangeRequestCheckoutView> => {
        const checkout: ChangeRequestCheckoutRef = { runtime: 'container', droneId: entry.id, path: worktree.path };
        const status = await this.containerRuntime(checkout, entry.drone).git(
          ['status', '--porcelain', '--untracked-files=no'],
          { timeoutMs: 15_000 },
        );
        return {
          id: checkoutId(checkout),
          checkout,
          label: worktree.path === mainPath ? name : `${name}: ${path.posix.basename(worktree.path)}`,
          droneId: entry.id,
          droneName: name,
          available: true,
          branch: worktree.branch,
          headSha: worktree.head,
          clean: status.code === 0 ? !status.stdout.trim() : null,
          isMainCheckout: worktree.path === mainPath,
        };
      }),
    );
  }

  async label(checkout: ChangeRequestCheckoutRef, repoRoot: string): Promise<string> {
    if (checkout.runtime === 'host') return hostLabel(checkout.path, repoRoot);
    const resolved = await this.deps.resolveDrone(checkout.droneId).catch(() => null);
    const name =
      resolved?.kind === 'real' ? String(resolved.drone?.name ?? resolved.id) : checkout.droneId;
    return resolved?.kind === 'real' && checkout.path !== containerRepoPath(resolved.drone)
      ? `${name}: ${path.posix.basename(checkout.path)}`
      : name;
  }

  private async realDrone(ref: string, withChats = false): Promise<{ id: string; drone: any }> {
    const droneRef = String(ref ?? '').trim();
    const resolve = (withChats && this.deps.resolveDroneWithChats) || this.deps.resolveDrone;
    const resolved = await resolve(droneRef);
    if (!resolved) throw new ChangeRequestError(`unknown drone: ${droneRef}`, 404, 'drone_not_found');
    if (resolved.kind !== 'real') {
      throw unavailable(`Drone ${droneRef} is still starting.`, { droneId: resolved.id });
    }
    return { id: resolved.id, drone: resolved.drone };
  }

  private async hostClean(checkoutPath: string): Promise<boolean | null> {
    const status = await this.deps.runHostCommand('git', [
      '-C',
      checkoutPath,
      'status',
      '--porcelain',
      '--untracked-files=no',
    ]);
    return status.code === 0 ? !status.stdout.trim() : null;
  }

  private hostRuntime(checkout: Extract<ChangeRequestCheckoutRef, { runtime: 'host' }>): CheckoutRuntime {
    const transferDir = this.deps.storagePath('change-request-transfers');
    return {
      checkout,
      label: `Host checkout ${checkout.path}`,
      git: async (args, options) =>
        await this.deps.runHostCommand('git', ['-C', checkout.path, ...args], {
          timeoutMs: options?.timeoutMs ?? GIT_TIMEOUT_MS,
          ...(options?.env ? { env: { ...process.env, ...options.env } } : {}),
        }),
      receiveFile: async (hostPath) => hostPath,
      sendFile: async (runtimePath, hostPath) => {
        if (path.resolve(runtimePath) !== path.resolve(hostPath)) await fs.copyFile(runtimePath, hostPath);
      },
      removeFile: async (runtimePath) => {
        await fs.rm(runtimePath, { force: true }).catch(() => {});
      },
      tempFile: async (name) => {
        await fs.mkdir(transferDir, { recursive: true });
        return path.join(transferDir, name);
      },
    };
  }

  private containerRuntime(
    checkout: Extract<ChangeRequestCheckoutRef, { runtime: 'container' }>,
    drone: any,
  ): CheckoutRuntime {
    const { runCommandInDrone, copyToContainer, copyFromContainer } = this.deps;
    if (!runCommandInDrone || !copyToContainer || !copyFromContainer) {
      throw new ChangeRequestError('Container checkouts are unavailable.', 503);
    }
    const containerName = String(drone?.containerName ?? drone?.name ?? checkout.droneId).trim();
    const label = `Drone ${String(drone?.name ?? checkout.droneId)}`;
    const tempDir = '/tmp/drone-hub/change-requests';
    const tempFile = async (name: string): Promise<string> => {
      const prepared = await runCommandInDrone({
        containerName,
        command: 'mkdir',
        args: ['-p', tempDir],
        timeoutMs: 30_000,
      });
      if (prepared.code !== 0) {
        throw looksLikeContainerUnavailable(prepared.stderr)
          ? unavailable(`${label} is stopped. Start it to use this checkout.`, { droneId: checkout.droneId })
          : new ChangeRequestError(prepared.stderr || 'Unable to prepare the drone for a transfer.', 409);
      }
      return `${tempDir}/${name}`;
    };
    return {
      checkout,
      label,
      git: async (args, options) => {
        const env = Object.entries(options?.env ?? {}).map(([key, value]) => `${key}=${value}`);
        return await runCommandInDrone({
          containerName,
          command: env.length > 0 ? 'env' : 'git',
          args: env.length > 0 ? [...env, 'git', '-C', checkout.path, ...args] : ['-C', checkout.path, ...args],
          timeoutMs: options?.timeoutMs ?? GIT_TIMEOUT_MS,
        });
      },
      receiveFile: async (hostPath) => {
        const target = await tempFile(path.basename(hostPath));
        await copyToContainer(containerName, hostPath, target, {
          timeoutMs: GIT_TIMEOUT_MS,
          containerAlreadyReady: true,
        });
        return target;
      },
      sendFile: async (runtimePath, hostPath) => {
        await fs.mkdir(path.dirname(hostPath), { recursive: true });
        await copyFromContainer(containerName, runtimePath, hostPath, { timeoutMs: GIT_TIMEOUT_MS });
      },
      removeFile: async (runtimePath) => {
        await runCommandInDrone({
          containerName,
          command: 'rm',
          args: ['-f', runtimePath],
          timeoutMs: 30_000,
        }).catch(() => null);
      },
      tempFile,
    };
  }
}

/** `git` arguments that run without repository hooks. */
export function gitWithoutHooks(args: string[]): string[] {
  return [...NO_HOOKS, ...args];
}

export function droneRuntime(drone: any): 'host' | 'container' {
  return String(drone?.runtime ?? 'container').trim().toLowerCase() === 'host' ? 'host' : 'container';
}

export function containerRepoPath(drone: any): string {
  return path.posix.normalize(String(drone?.repo?.dest ?? '/work/repo').trim() || '/work/repo');
}

function droneName(entry: { id: string; drone: any }): string {
  return String(entry.drone?.name ?? entry.id).trim() || entry.id;
}

function hostLabel(checkoutPath: string, repoRoot: string): string {
  return checkoutPath === repoRoot ? 'Host main checkout' : `Host worktree ${path.basename(checkoutPath)}`;
}

export function parseWorktreeList(output: string): Array<{
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
}> {
  return String(output ?? '')
    .split(/\r?\n\r?\n/)
    .map((block) => block.split(/\r?\n/).filter(Boolean))
    .filter((lines) => lines.length > 0)
    .flatMap((lines) => {
      const worktree = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
      if (!worktree) return [];
      const head = lines.find((line) => line.startsWith('HEAD '))?.slice('HEAD '.length) ?? '';
      const branch = lines.find((line) => line.startsWith('branch '))?.slice('branch '.length) ?? '';
      return [
        {
          path: worktree,
          head: /^[0-9a-f]{40}$/i.test(head) ? head.toLowerCase() : null,
          branch: branch.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : null,
          bare: lines.includes('bare'),
        },
      ];
    });
}

/** How many checkouts the list reads at once. */
const CHECKOUT_LIST_CONCURRENCY = 8;

/** Maps items with at most `limit` running at once, keeping their order. */
async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await map(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
