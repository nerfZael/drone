import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { ChangeRequestError } from './change-request-error';
import type { RunHostCommand } from './change-request-git';
import type { ChangeRequestRepository, ChangeRequestStoredPolicy } from './change-request-repository';
import type { ReviewStore } from './change-request-review-store';
import type { ChangeRequestGate, ChangeRequestPolicyView } from './change-request-types';

export type ChangeRequestPolicyDependencies = {
  repository: ChangeRequestRepository;
  runHostCommand: RunHostCommand;
  storagePath: (...segments: string[]) => string;
  now: () => string;
  /** GET a GitHub REST API path as the user; throws on HTTP errors. */
  githubApi?: (apiPath: string) => Promise<any>;
};

const GATE_CACHE_MS = 60_000;

type GithubRule = { type?: string; ruleset_id?: number };
type GithubRuleset = {
  bypass_actors?: Array<{ actor_type?: string }>;
  current_user_can_bypass?: string;
  enforcement?: string;
};

export function githubRepositoryFromUrl(url: string | null): { owner: string; repo: string } | null {
  const match = String(url ?? '')
    .trim()
    .match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  return match ? { owner: match[1]!, repo: match[2]! } : null;
}

/**
 * Protected origin branches and the safety gate for direct merges. Direct
 * merge to origin is possible only when GitHub confirms the protected branches
 * block force pushes and deletions for the identity DroneHub pushes with, or
 * when the user explicitly accepted the risk for the current setup.
 */
export class ChangeRequestPolicy {
  private readonly gateCache = new Map<string, { at: number; gate: ChangeRequestGate }>();

  constructor(private readonly deps: ChangeRequestPolicyDependencies) {}

  async view(store: ReviewStore): Promise<ChangeRequestPolicyView> {
    const stored = await this.stored(store);
    const gate = await this.gate(store);
    return {
      repositoryId: store.repositoryId,
      repoRoot: store.repoRoot,
      protectedOriginBranches: stored.protectedOriginBranches ?? [],
      directMergeAllowed: gate.state === 'verified' || gate.state === 'risk-accepted',
      gate,
      acceptRisk: stored.acceptedRiskFingerprint === this.fingerprint(store, stored),
      deployKey: stored.deployKey
        ? { publicKey: stored.deployKey.publicKey, createdAt: stored.deployKey.createdAt }
        : null,
      githubRepository: githubRepositoryFromUrl(store.originUrl),
    };
  }

  async protectedBranches(store: ReviewStore): Promise<string[]> {
    return (await this.stored(store)).protectedOriginBranches ?? [];
  }

  async isProtected(store: ReviewStore, branch: string): Promise<boolean> {
    return (await this.protectedBranches(store)).includes(branch);
  }

  async setProtectedBranches(store: ReviewStore, branchesRaw: unknown): Promise<void> {
    if (!Array.isArray(branchesRaw)) throw new ChangeRequestError('protectedOriginBranches must be a list');
    const branches = [...new Set(branchesRaw.map((value) => String(value ?? '').trim()).filter(Boolean))];
    for (const branch of branches) {
      const valid = await this.deps.runHostCommand('git', ['check-ref-format', '--branch', branch]);
      if (valid.code !== 0) throw new ChangeRequestError(`Invalid branch name: ${branch}`);
    }
    await this.deps.repository.updatePolicy(
      store.repositoryId,
      { protectedOriginBranches: branches.sort((left, right) => left.localeCompare(right)) },
      this.deps.now(),
    );
    this.gateCache.clear();
  }

  async setAcceptRisk(store: ReviewStore, accepted: boolean): Promise<void> {
    const stored = await this.stored(store);
    await this.deps.repository.updatePolicy(
      store.repositoryId,
      { acceptedRiskFingerprint: accepted ? this.fingerprint(store, stored) : null },
      this.deps.now(),
    );
    this.gateCache.clear();
  }

  async createDeployKey(store: ReviewStore): Promise<void> {
    if (!/^(?:ssh:\/\/|[^/:@]+@[^:]+:)/.test(store.originUrl ?? '')) {
      throw new ChangeRequestError(
        'Deploy keys need an SSH origin URL (git@github.com:owner/repo.git).',
        409,
        'deploy_key_needs_ssh',
      );
    }
    const directory = this.deps.storagePath('change-request-keys');
    const keyPath = path.join(directory, `${store.repositoryId}-${crypto.randomBytes(4).toString('hex')}`);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const generated = await this.deps.runHostCommand('ssh-keygen', [
      '-q',
      '-t',
      'ed25519',
      '-N',
      '',
      '-C',
      `dronehub-change-requests-${store.repositoryId}`,
      '-f',
      keyPath,
    ]);
    if (generated.code !== 0) {
      throw new ChangeRequestError(generated.stderr || 'Unable to create a deploy key.', 500);
    }
    const publicKey = (await fs.readFile(`${keyPath}.pub`, 'utf8')).trim();
    const previous = (await this.stored(store)).deployKey;
    await this.deps.repository.updatePolicy(
      store.repositoryId,
      { deployKey: { privateKeyPath: keyPath, publicKey, createdAt: this.deps.now() } },
      this.deps.now(),
    );
    if (previous) await this.removeKeyFiles(previous.privateKeyPath);
    this.gateCache.clear();
  }

  async deleteDeployKey(store: ReviewStore): Promise<void> {
    const previous = (await this.stored(store)).deployKey;
    await this.deps.repository.updatePolicy(store.repositoryId, { deployKey: null }, this.deps.now());
    if (previous) await this.removeKeyFiles(previous.privateKeyPath);
    this.gateCache.clear();
  }

  /** Environment for every push DroneHub makes to origin. */
  async pushEnv(store: ReviewStore): Promise<Record<string, string>> {
    const key = (await this.stored(store)).deployKey;
    if (!key) return {};
    return {
      GIT_SSH_COMMAND: `ssh -i ${shellQuote(key.privateKeyPath)} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`,
    };
  }

  async gate(store: ReviewStore): Promise<ChangeRequestGate> {
    if (!store.originUrl) return { state: 'no-origin' };
    const stored = await this.stored(store);
    const fingerprint = this.fingerprint(store, stored);
    if (stored.acceptedRiskFingerprint === fingerprint) return { state: 'risk-accepted' };
    const cached = this.gateCache.get(fingerprint);
    if (cached && Date.now() - cached.at < GATE_CACHE_MS) return cached.gate;
    const gate = await this.computeGate(store, stored);
    this.gateCache.set(fingerprint, { at: Date.now(), gate });
    return gate;
  }

  private async computeGate(store: ReviewStore, stored: ChangeRequestStoredPolicy): Promise<ChangeRequestGate> {
    const branches = stored.protectedOriginBranches ?? [];
    if (branches.length === 0) return { state: 'verified' };
    const github = githubRepositoryFromUrl(store.originUrl);
    if (!github || !this.deps.githubApi) {
      return {
        state: 'closed',
        reasons: ["DroneHub can't read branch rules on this remote."],
      };
    }
    const usesDeployKey = Boolean(stored.deployKey);
    const reasons: string[] = [];
    const rulesetCache = new Map<number, GithubRuleset | null>();
    for (const branch of branches) {
      let rules: GithubRule[];
      try {
        rules = (await this.deps.githubApi(
          `/repos/${github.owner}/${github.repo}/rules/branches/${branch.split('/').map(encodeURIComponent).join('/')}`,
        )) as GithubRule[];
      } catch (error) {
        reasons.push(`Couldn't read GitHub rules for ${branch}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const binding = new Set<string>();
      for (const rule of Array.isArray(rules) ? rules : []) {
        const id = Number(rule.ruleset_id);
        if (!Number.isSafeInteger(id)) continue;
        if (!rulesetCache.has(id)) {
          rulesetCache.set(
            id,
            (await this.deps
              .githubApi(`/repos/${github.owner}/${github.repo}/rulesets/${id}`)
              .catch(() => null)) as GithubRuleset | null,
          );
        }
        const ruleset = rulesetCache.get(id);
        if (!ruleset || ruleset.enforcement !== 'active') continue;
        // GitHub only shows bypass_actors to people who can edit the ruleset;
        // a missing list is unknown, not empty.
        const bypassed = usesDeployKey
          ? !Array.isArray(ruleset.bypass_actors) ||
            ruleset.bypass_actors.some((actor) => actor.actor_type === 'DeployKey')
          : String(ruleset.current_user_can_bypass ?? 'always') !== 'never';
        if (!bypassed && rule.type) binding.add(rule.type);
      }
      const blocksRewrite = binding.has('non_fast_forward') || binding.has('update');
      if (binding.has('deletion') && blocksRewrite) continue;
      reasons.push(
        usesDeployKey
          ? `${branch} needs a ruleset that blocks force pushes and deletions, and doesn't list deploy keys as a bypass.`
          : `${branch} needs a ruleset that blocks force pushes and deletions for you (DroneHub pushes as you). Add a deploy key, or remove yourself from the bypass list.`,
      );
    }
    return reasons.length === 0 ? { state: 'verified' } : { state: 'closed', reasons };
  }

  private async stored(store: ReviewStore): Promise<ChangeRequestStoredPolicy> {
    const stored = this.deps.repository.getPolicy(store.repositoryId);
    if (stored.protectedOriginBranches !== null) return stored;
    const defaults = await this.defaultProtectedBranches(store);
    return await this.deps.repository.updatePolicy(
      store.repositoryId,
      { protectedOriginBranches: defaults },
      this.deps.now(),
    );
  }

  private async defaultProtectedBranches(store: ReviewStore): Promise<string[]> {
    if (!store.originUrl) return [];
    const head = await this.deps.runHostCommand('git', [
      '-C',
      store.repoRoot,
      'symbolic-ref',
      '--quiet',
      '--short',
      'refs/remotes/origin/HEAD',
    ]);
    let branch = head.code === 0 ? head.stdout.trim().replace(/^origin\//, '') : '';
    if (!branch) {
      // Repositories set up with `git remote add` have no origin/HEAD; ask origin.
      const remote = await this.deps.runHostCommand(
        'git',
        ['-C', store.repoRoot, 'ls-remote', '--symref', 'origin', 'HEAD'],
        { timeoutMs: 30_000 },
      );
      branch = remote.stdout.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1] ?? '';
    }
    return branch ? [branch] : [];
  }

  private fingerprint(store: ReviewStore, stored: ChangeRequestStoredPolicy): string {
    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          store.originUrl ?? '',
          [...(stored.protectedOriginBranches ?? [])].sort(),
          stored.deployKey?.publicKey ?? 'user',
        ]),
      )
      .digest('hex');
  }

  private async removeKeyFiles(privateKeyPath: string): Promise<void> {
    await fs.rm(privateKeyPath, { force: true }).catch(() => {});
    await fs.rm(`${privateKeyPath}.pub`, { force: true }).catch(() => {});
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
