import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { RunResult } from '../../host/dvm';
import { checkoutKey, type CheckoutRuntime } from './change-request-checkouts';
import { ChangeRequestError } from './change-request-error';
import type { RunHostCommand } from './change-request-git';
import { ChangeRequestOperationLock } from './change-request-operation-lock';
import type { ChangeRequestLocation } from './change-request-types';

export type ChangeRequestReviewStoreDependencies = {
  runHostCommand: RunHostCommand;
  storagePath: (...segments: string[]) => string;
  operationLock?: ChangeRequestOperationLock;
};

export type ReviewStore = {
  repositoryId: string;
  repoRoot: string;
  path: string;
  originUrl: string | null;
};

const GIT_TIMEOUT_MS = 120_000;
const ORIGIN_RECHECK_MS = 30_000;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
/** Fixed identity for commits that only exist inside the review store. */
export const REVIEW_STORE_IDENTITY = {
  GIT_AUTHOR_NAME: 'DroneHub',
  GIT_AUTHOR_EMAIL: 'change-requests@dronehub.local',
  GIT_COMMITTER_NAME: 'DroneHub',
  GIT_COMMITTER_EMAIL: 'change-requests@dronehub.local',
};

export const reviewRefs = {
  source: (requestId: string, revision: number) => `refs/drone/cr/${requestId}/source/${revision}`,
  revision: (requestId: string, revision: number) => `refs/drone/cr/${requestId}/rev/${revision}`,
  landed: (requestId: string, landingId: string) => `refs/drone/cr/${requestId}/landed/${landingId}`,
  before: (landingId: string) => `refs/drone/history/${landingId}/before`,
  after: (landingId: string) => `refs/drone/history/${landingId}/after`,
  track: (location: ChangeRequestLocation, branch: string) =>
    `refs/drone/track/${location.kind === 'origin' ? 'origin' : checkoutKey(location.checkout)}/${branch}`,
  temporary: () => `refs/drone/tmp/${crypto.randomBytes(8).toString('hex')}`,
};

/**
 * One bare Git repository per registered repository. It holds every CR
 * revision under private refs, tracking copies of destination branches from
 * origin and from checkouts, and the before/after tips of every landing.
 */
export class ChangeRequestReviewStore {
  private readonly lock: ChangeRequestOperationLock;
  private readonly ready = new Map<string, Promise<ReviewStore>>();
  private readonly originCheckedAt = new Map<string, number>();

  constructor(private readonly deps: ChangeRequestReviewStoreDependencies) {
    this.lock = deps.operationLock ?? new ChangeRequestOperationLock();
  }

  async open(repositoryId: string, repoRoot: string): Promise<ReviewStore> {
    const key = `${repositoryId}\0${repoRoot}`;
    let pending = this.ready.get(key);
    if (!pending) {
      pending = this.initialize(repositoryId, repoRoot);
      this.ready.set(key, pending);
      this.originCheckedAt.set(key, Date.now());
      pending.catch(() => this.ready.delete(key));
    }
    const store = await pending;
    // The user may change the repository's remote at any time; follow it.
    if (Date.now() - (this.originCheckedAt.get(key) ?? 0) > ORIGIN_RECHECK_MS) {
      this.originCheckedAt.set(key, Date.now());
      await this.withStoreLock(store, () => this.syncOrigin(store));
    }
    return store;
  }

  async git(store: ReviewStore, args: string[], options: { timeoutMs?: number; env?: Record<string, string>; input?: string } = {}): Promise<RunResult> {
    const result = await this.raw(store, args, options);
    if (result.code !== 0) {
      throw new ChangeRequestError(
        String(result.stderr || result.stdout || `git ${args[0] ?? 'operation'} failed`).trim(),
        409,
        'git_failed',
      );
    }
    return result;
  }

  async raw(store: ReviewStore, args: string[], options: { timeoutMs?: number; env?: Record<string, string>; input?: string } = {}): Promise<RunResult> {
    return await this.deps.runHostCommand('git', ['-C', store.path, ...args], {
      timeoutMs: options.timeoutMs ?? GIT_TIMEOUT_MS,
      ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
      ...(options.input !== undefined ? { input: options.input } : {}),
    });
  }

  /** A file's bytes at a commit, or null when it is missing or larger than maxBytes. */
  async readBlob(store: ReviewStore, commit: string, filePath: string, maxBytes: number): Promise<Buffer | null> {
    const size = await this.raw(store, ['cat-file', '-s', `${commit}:${filePath}`]);
    if (size.code !== 0 || Number(size.stdout.trim()) > maxBytes) return null;
    return await new Promise((resolve) => {
      execFile(
        'git',
        ['-C', store.path, 'cat-file', 'blob', `${commit}:${filePath}`],
        { encoding: 'buffer', maxBuffer: maxBytes + 1, timeout: GIT_TIMEOUT_MS },
        (error, stdout) => resolve(error ? null : stdout),
      );
    });
  }

  async resolve(store: ReviewStore, ref: string): Promise<string | null> {
    const result = await this.raw(store, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    const sha = result.stdout.trim().toLowerCase();
    return result.code === 0 && SHA_PATTERN.test(sha) ? sha : null;
  }

  async hasCommit(store: ReviewStore, sha: string): Promise<boolean> {
    return (await this.raw(store, ['cat-file', '-e', `${sha}^{commit}`])).code === 0;
  }

  async isAncestor(store: ReviewStore, ancestor: string, descendant: string): Promise<boolean> {
    const result = await this.raw(store, ['merge-base', '--is-ancestor', ancestor, descendant]);
    if (result.code === 0) return true;
    if (result.code === 1) return false;
    throw new ChangeRequestError(result.stderr || 'Unable to compare commits.', 409, 'git_failed');
  }

  /** Creates refs that must not exist yet, all or none. */
  async createRefs(store: ReviewStore, refs: Array<{ ref: string; sha: string }>): Promise<void> {
    const input = [
      'start',
      ...refs.map(({ ref, sha }) => `create ${ref} ${sha}`),
      'prepare',
      'commit',
      '',
    ].join('\n');
    await this.withStoreLock(store, () => this.git(store, ['update-ref', '--stdin'], { input }));
  }

  async setRef(store: ReviewStore, ref: string, sha: string): Promise<void> {
    await this.withStoreLock(store, () => this.git(store, ['update-ref', ref, sha]));
  }

  async deleteRefsBestEffort(store: ReviewStore, refs: string[]): Promise<void> {
    for (const ref of refs) await this.raw(store, ['update-ref', '-d', ref]).catch(() => null);
  }

  /** Reads one origin branch into its tracking ref. Returns null when origin has no such branch. */
  async fetchOrigin(store: ReviewStore, branch: string): Promise<string | null> {
    if (!store.originUrl) {
      throw new ChangeRequestError('This repository has no origin remote.', 409, 'origin_missing');
    }
    const trackRef = reviewRefs.track({ kind: 'origin' }, branch);
    return await this.withStoreLock(store, async () => {
      const listed = await this.raw(store, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]);
      if (listed.code !== 0) {
        throw new ChangeRequestError(
          listed.stderr.trim() || 'Unable to read the origin remote.',
          409,
          'origin_unreachable',
        );
      }
      const remoteSha = listed.stdout.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      if (!SHA_PATTERN.test(remoteSha)) {
        await this.raw(store, ['update-ref', '-d', trackRef]).catch(() => null);
        return null;
      }
      if (!(await this.hasCommit(store, remoteSha))) {
        await this.git(store, ['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:${trackRef}`]);
      } else {
        await this.git(store, ['update-ref', trackRef, remoteSha]);
      }
      return remoteSha;
    });
  }

  /**
   * Copies one ref of a checkout into the store. Checks the tip first, so an
   * unchanged branch costs one Git command, and sends only new commits when it
   * can. Returns null when the checkout has no such ref.
   */
  async fetchFromCheckout(
    store: ReviewStore,
    runtime: CheckoutRuntime,
    input: { sourceRef: string; targetRef: string; prerequisites?: string[] },
  ): Promise<string | null> {
    const tip = await runtime.git(['rev-parse', '--verify', '--quiet', `${input.sourceRef}^{commit}`]);
    const sha = tip.stdout.trim().toLowerCase();
    if (tip.code !== 0 || !SHA_PATTERN.test(sha)) return null;
    return await this.withStoreLock(store, async () => {
      if (await this.hasCommit(store, sha)) {
        await this.git(store, ['update-ref', input.targetRef, sha]);
        return sha;
      }
      const exportRef = `refs/drone-hub/export-${crypto.randomBytes(6).toString('hex')}`;
      const fileName = `export-${crypto.randomBytes(6).toString('hex')}.bundle`;
      const runtimeBundle = await runtime.tempFile(fileName);
      const hostBundle = this.deps.storagePath('change-request-transfers', fileName);
      const created = await runtime.git(['update-ref', exportRef, sha]);
      if (created.code !== 0) {
        throw new ChangeRequestError(created.stderr || 'Unable to prepare the checkout export.', 409, 'git_failed');
      }
      try {
        const prerequisites = (input.prerequisites ?? []).filter((value) => SHA_PATTERN.test(value));
        let bundled = await this.createRuntimeBundle(runtime, runtimeBundle, exportRef, prerequisites);
        if (bundled.code !== 0 && prerequisites.length > 0) {
          bundled = await this.createRuntimeBundle(runtime, runtimeBundle, exportRef, []);
        }
        if (bundled.code !== 0) {
          throw new ChangeRequestError(
            bundled.stderr.trim() || 'Unable to export the checkout branch.',
            409,
            'checkout_export_failed',
          );
        }
        await fs.mkdir(path.dirname(hostBundle), { recursive: true });
        await runtime.sendFile(runtimeBundle, hostBundle);
        await this.git(store, ['bundle', 'verify', '--quiet', hostBundle]);
        await this.git(store, ['fetch', '--no-tags', hostBundle, `+${exportRef}:${input.targetRef}`]);
        const imported = await this.resolve(store, input.targetRef);
        if (imported !== sha) {
          throw new ChangeRequestError('The checkout changed while it was being read. Try again.', 409, 'source_changed');
        }
        return sha;
      } finally {
        await runtime.git(['update-ref', '-d', exportRef]).catch(() => null);
        if (runtime.checkout.runtime === 'container') await runtime.removeFile(runtimeBundle);
        await fs.rm(hostBundle, { force: true }).catch(() => {});
      }
    });
  }

  /**
   * Makes a store commit and its history available in a checkout without
   * moving any of the checkout's refs (the objects land behind FETCH_HEAD).
   */
  async sendCommitToCheckout(
    store: ReviewStore,
    runtime: CheckoutRuntime,
    sha: string,
    knownInCheckout: string[],
  ): Promise<void> {
    const present = await runtime.git(['cat-file', '-e', `${sha}^{commit}`]);
    if (present.code === 0) return;
    const ref = reviewRefs.temporary();
    const fileName = `send-${crypto.randomBytes(6).toString('hex')}.bundle`;
    const hostBundle = this.deps.storagePath('change-request-transfers', fileName);
    await fs.mkdir(path.dirname(hostBundle), { recursive: true });
    await this.git(store, ['update-ref', ref, sha]);
    let runtimeBundle = '';
    try {
      const prerequisites = knownInCheckout.filter((value) => SHA_PATTERN.test(value));
      let bundled = await this.raw(store, [
        'bundle',
        'create',
        hostBundle,
        ref,
        ...(prerequisites.length > 0 ? ['--not', ...prerequisites] : []),
      ]);
      if (bundled.code !== 0) bundled = await this.raw(store, ['bundle', 'create', hostBundle, ref]);
      if (bundled.code !== 0) {
        throw new ChangeRequestError(bundled.stderr || 'Unable to export the landing commit.', 409, 'git_failed');
      }
      runtimeBundle = await runtime.receiveFile(hostBundle);
      let fetched = await runtime.git(['fetch', '--no-tags', '--quiet', runtimeBundle, ref]);
      if (fetched.code !== 0 && prerequisites.length > 0) {
        // The checkout lacked a prerequisite; send everything instead.
        await this.git(store, ['bundle', 'create', hostBundle, ref]);
        if (runtime.checkout.runtime === 'container') await runtime.removeFile(runtimeBundle);
        runtimeBundle = await runtime.receiveFile(hostBundle);
        fetched = await runtime.git(['fetch', '--no-tags', '--quiet', runtimeBundle, ref]);
      }
      if (fetched.code !== 0) {
        throw new ChangeRequestError(
          fetched.stderr.trim() || 'Unable to send the landing commit to the checkout.',
          409,
          'checkout_import_failed',
        );
      }
    } finally {
      await this.raw(store, ['update-ref', '-d', ref]).catch(() => null);
      if (runtimeBundle && runtime.checkout.runtime === 'container') await runtime.removeFile(runtimeBundle);
      await fs.rm(hostBundle, { force: true }).catch(() => {});
    }
  }

  /** Tracking tips the checkout likely already has, to keep transfers small. */
  async knownTips(store: ReviewStore, location: ChangeRequestLocation): Promise<string[]> {
    const prefixes = ['refs/drone/track/origin/'];
    if (location.kind === 'checkout') prefixes.unshift(`refs/drone/track/${checkoutKey(location.checkout)}/`);
    const listed = await this.raw(store, ['for-each-ref', '--count=40', '--format=%(objectname)', ...prefixes]);
    return [...new Set(listed.stdout.split(/\s+/).filter((value) => SHA_PATTERN.test(value)))];
  }

  private async createRuntimeBundle(
    runtime: CheckoutRuntime,
    bundlePath: string,
    ref: string,
    prerequisites: string[],
  ): Promise<RunResult> {
    return await runtime.git([
      'bundle',
      'create',
      bundlePath,
      ref,
      ...(prerequisites.length > 0 ? ['--not', ...prerequisites] : []),
    ]);
  }

  private async withStoreLock<T>(store: ReviewStore, operation: () => Promise<T>): Promise<T> {
    return await this.lock.withLock(`store:${store.repositoryId}`, operation);
  }

  private async initialize(repositoryId: string, repoRoot: string): Promise<ReviewStore> {
    const storePath = this.deps.storagePath('change-requests', `${repositoryId}.git`);
    const bare = await this.deps
      .runHostCommand('git', ['-C', storePath, 'rev-parse', '--is-bare-repository'])
      .catch(() => null);
    if (!bare || bare.code !== 0 || bare.stdout.trim() !== 'true') {
      await fs.mkdir(path.dirname(storePath), { recursive: true });
      const init = await this.deps.runHostCommand('git', ['init', '--bare', '--quiet', storePath]);
      if (init.code !== 0) {
        throw new ChangeRequestError(init.stderr || 'Unable to create the review store.', 500, 'store_failed');
      }
    }
    const store: ReviewStore = { repositoryId, repoRoot, path: storePath, originUrl: null };
    await this.syncOrigin(store);
    for (const [key, value] of [
      ['core.hooksPath', '/dev/null'],
      ['gc.auto', '0'],
      ['maintenance.auto', 'false'],
      ['core.logAllRefUpdates', 'false'],
    ] as const) {
      await this.git(store, ['config', key, value]);
    }
    return store;
  }

  /** Mirrors the repository's origin URL into the store's own origin remote. */
  private async syncOrigin(store: ReviewStore): Promise<void> {
    const origin = await this.deps.runHostCommand('git', ['-C', store.repoRoot, 'remote', 'get-url', 'origin']);
    const originUrl = origin.code === 0 ? origin.stdout.trim() : '';
    const current = await this.raw(store, ['remote', 'get-url', 'origin']);
    if (originUrl) {
      if (current.code !== 0) await this.git(store, ['remote', 'add', 'origin', originUrl]);
      else if (current.stdout.trim() !== originUrl) await this.git(store, ['remote', 'set-url', 'origin', originUrl]);
    } else if (current.code === 0) {
      await this.git(store, ['remote', 'remove', 'origin']);
    }
    store.originUrl = originUrl || null;
  }
}
