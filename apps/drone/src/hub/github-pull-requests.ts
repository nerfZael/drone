import { spawn } from 'node:child_process';
import type {
  GithubPullRequestChecksState,
  GithubPullRequestFileChange,
  GithubPullRequestFileStatus,
  GithubPullRequestReviewState,
  GithubPullRequestState,
  GithubPullRequestSummaryPayload,
} from '@drone/assistant-chat';

export type GithubPullRequestListState = 'open' | 'closed' | 'all';
export type GithubPullRequestMergeMethod = 'merge' | 'squash' | 'rebase';
export type {
  GithubPullRequestChecksState,
  GithubPullRequestFileChange,
  GithubPullRequestReviewState,
  GithubPullRequestState,
};

export type GithubRepoRef = {
  owner: string;
  repo: string;
};

export type GithubRepoResolutionDebug = {
  remoteUrl: string | null;
  parsedRepo: GithubRepoRef | null;
};

export type GithubTokenSource = 'environment' | 'gh' | null;

export type GithubAuthStatus = {
  tokenAvailable: boolean;
  tokenSource: GithubTokenSource;
  tokenEnvKey: string | null;
  ghCliInstalled: boolean;
  ghCliPath: string | null;
  ghCliVersion: string | null;
  ghCliAuthenticated: boolean;
};

export type GithubPullRequestSummary = GithubPullRequestSummaryPayload & {
  state: GithubPullRequestState;
};

export type GithubPullRequestDetails = {
  repo: GithubRepoRef;
  number: number;
  title: string;
  body: string;
  state: GithubPullRequestState;
  htmlUrl: string;
  baseRefName: string;
  headRefName: string;
  headSha: string;
  mergeCommitSha: string | null;
};

export type GithubPullRequestChanges = {
  repo: GithubRepoRef;
  pullRequest: {
    number: number;
    title: string;
    body: string;
    state: GithubPullRequestState;
    draft: boolean;
    htmlUrl: string | null;
    authorLogin: string | null;
    createdAt: string;
    updatedAt: string;
    baseRefName: string;
    headRefName: string;
    baseSha: string;
    headSha: string;
  };
  counts: {
    changed: number;
    additions: number;
    deletions: number;
  };
  entries: GithubPullRequestFileChange[];
};

export type GithubCommitSummary = {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string | null;
  authoredAt: string;
  subject: string;
  isMerge: boolean;
};

export type GithubCommitChangeEntry = GithubPullRequestFileChange;

export type GithubCommitChanges = {
  repo: GithubRepoRef;
  commit: GithubCommitSummary & {
    body: string;
    committerName: string;
    committerEmail: string | null;
    committedAt: string;
  };
  counts: {
    changed: number;
    additions: number;
    deletions: number;
  };
  entries: GithubCommitChangeEntry[];
};

export class GithubPullRequestError extends Error {
  statusCode: number;
  code: string | null;

  constructor(message: string, opts?: { statusCode?: number; code?: string | null }) {
    super(String(message ?? 'GitHub pull request operation failed'));
    this.name = 'GithubPullRequestError';
    this.statusCode = Number.isFinite(opts?.statusCode)
      ? Math.max(400, Math.floor(opts?.statusCode ?? 500))
      : 500;
    this.code = opts?.code ? String(opts.code) : null;
  }
}

export function isGithubPullRequestError(err: unknown): err is GithubPullRequestError {
  return err instanceof GithubPullRequestError;
}

export function normalizeGithubPullRequestListState(
  raw: unknown,
  fallback: GithubPullRequestListState = 'open',
): GithubPullRequestListState {
  const state = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (state === 'closed') return 'closed';
  if (state === 'all') return 'all';
  if (state === 'open') return 'open';
  return fallback;
}

export function normalizeGithubPullRequestMergeMethod(
  raw: unknown,
  fallback: GithubPullRequestMergeMethod = 'merge',
): GithubPullRequestMergeMethod {
  const method = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (method === 'squash') return 'squash';
  if (method === 'rebase') return 'rebase';
  if (method === 'merge') return 'merge';
  return fallback;
}

type LocalCommandResult = {
  code: number;
  stdout: string;
  stderr: string;
};

async function runLocal(
  cmd: string,
  args: string[],
  opts?: { cwd?: string },
): Promise<LocalCommandResult> {
  return await new Promise((resolve) => {
    const child = spawn(cmd, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: opts?.cwd,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString('utf8')));
    child.stderr.on('data', (d) => (stderr += d.toString('utf8')));
    child.once('error', (err: any) =>
      resolve({ code: 127, stdout, stderr: `${stderr}${err?.message ?? String(err)}` }),
    );
    child.once('close', (code) =>
      resolve({ code: typeof code === 'number' ? code : 1, stdout, stderr }),
    );
  });
}

async function gitBestRemoteUrl(repoRoot: string): Promise<string | null> {
  const origin = await runLocal('git', ['-C', repoRoot, 'remote', 'get-url', 'origin']);
  const originUrl = String(origin.stdout ?? '').trim();
  if (origin.code === 0 && originUrl) return originUrl;

  const remotes = await runLocal('git', ['-C', repoRoot, 'remote', '-v']);
  const lines = String(remotes.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const parts = line.split(/\s+/g);
    const url = parts[1] ? String(parts[1]).trim() : '';
    if (url) return url;
  }
  return null;
}

async function resolveLocalCommandPath(command: string): Promise<string | null> {
  const cmd = String(command ?? '').trim();
  if (!cmd) return null;
  const result = await runLocal('bash', ['-lc', `command -v ${cmd}`]);
  if (result.code !== 0) return null;
  const line = String(result.stdout ?? '')
    .split('\n')
    .map((entry) => entry.trim())
    .find(Boolean);
  return line || null;
}

function parseGithubSlug(remoteUrl: string | null): GithubRepoRef | null {
  const value = String(remoteUrl ?? '').trim();
  if (!value) return null;
  const m =
    value.match(/github\.com[:/](?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?$/i) ??
    value.match(/^https?:\/\/github\.com\/(?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?$/i);
  const owner = (m as any)?.groups?.owner ? String((m as any).groups.owner).trim() : '';
  const repo = (m as any)?.groups?.repo ? String((m as any).groups.repo).trim() : '';
  if (!owner || !repo) return null;
  return { owner, repo };
}

async function resolveGithubRepoForRepoRoot(repoRoot: string): Promise<GithubRepoRef> {
  const remoteUrl = await gitBestRemoteUrl(repoRoot);
  const github = parseGithubSlug(remoteUrl);
  if (!github) {
    throw new GithubPullRequestError(
      'This repo does not have a GitHub remote. Configure an origin like github.com/owner/repo to manage pull requests.',
      {
        statusCode: 412,
        code: 'github_repo_unresolved',
      },
    );
  }
  return github;
}

export async function inspectGithubRepoForRepoRoot(
  repoRootRaw: string,
): Promise<GithubRepoResolutionDebug> {
  const repoRoot = String(repoRootRaw ?? '').trim();
  if (!repoRoot) return { remoteUrl: null, parsedRepo: null };
  const remoteUrl = await gitBestRemoteUrl(repoRoot);
  return {
    remoteUrl,
    parsedRepo: parseGithubSlug(remoteUrl),
  };
}

const GITHUB_TOKEN_ENV_KEYS = ['DRONE_HUB_GITHUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN'] as const;

export async function inspectGithubAuthStatus(): Promise<GithubAuthStatus> {
  let tokenSource: GithubTokenSource = null;
  let tokenEnvKey: string | null = null;
  for (const key of GITHUB_TOKEN_ENV_KEYS) {
    const raw = String(process.env[key] ?? '').trim();
    if (!raw) continue;
    tokenSource = 'environment';
    tokenEnvKey = key;
    break;
  }

  const ghCliPath = await resolveLocalCommandPath('gh');
  const ghCliInstalled = Boolean(ghCliPath);
  const ghVersionResult = ghCliInstalled
    ? await runLocal('gh', ['--version'])
    : { code: 127, stdout: '', stderr: '' };
  const ghCliVersion =
    ghVersionResult.code === 0
      ? (String(ghVersionResult.stdout ?? '')
          .split('\n')
          .map((entry) => entry.trim())
          .find(Boolean) ?? null)
      : null;
  const ghTokenResult = ghCliInstalled
    ? await runLocal('gh', ['auth', 'token'])
    : { code: 127, stdout: '', stderr: '' };
  const ghCliAuthenticated =
    ghTokenResult.code === 0 && Boolean(String(ghTokenResult.stdout ?? '').trim());
  if (!tokenSource && ghCliAuthenticated) tokenSource = 'gh';

  return {
    tokenAvailable: tokenSource != null,
    tokenSource,
    tokenEnvKey,
    ghCliInstalled,
    ghCliPath,
    ghCliVersion,
    ghCliAuthenticated,
  };
}

export async function resolveGithubToken(): Promise<string | null> {
  for (const key of GITHUB_TOKEN_ENV_KEYS) {
    const raw = String(process.env[key] ?? '').trim();
    if (raw) return raw;
  }
  const gh = await runLocal('gh', ['auth', 'token']);
  if (gh.code !== 0) return null;
  const token = String(gh.stdout ?? '').trim();
  return token || null;
}

function githubAuthRequiredError(): GithubPullRequestError {
  return new GithubPullRequestError(
    'GitHub authentication is required. Set DRONE_HUB_GITHUB_TOKEN (or GITHUB_TOKEN / GH_TOKEN), or run gh auth login.',
    {
      statusCode: 412,
      code: 'github_token_missing',
    },
  );
}

function parseGithubApiErrorMessage(status: number, statusText: string, parsedBody: any): string {
  const base = `${status} ${statusText || 'GitHub API error'}`.trim();
  const message = typeof parsedBody?.message === 'string' ? parsedBody.message.trim() : '';
  if (!message) return base;
  const firstError =
    Array.isArray(parsedBody?.errors) && parsedBody.errors.length > 0 ? parsedBody.errors[0] : null;
  const details =
    typeof firstError?.message === 'string'
      ? firstError.message.trim()
      : typeof firstError?.code === 'string'
        ? firstError.code.trim()
        : '';
  if (details && !message.toLowerCase().includes(details.toLowerCase()))
    return `${message} (${details})`;
  return message;
}

export async function githubApiRequest<T>(opts: {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  path: string;
  token?: string | null;
  body?: unknown;
  signal?: AbortSignal;
}): Promise<T> {
  const method = opts.method ?? 'GET';
  const token = String(opts.token ?? '').trim();
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'drone-hub',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (opts.body != null) headers['content-type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(`https://api.github.com${opts.path}`, {
      method,
      headers,
      body: opts.body != null ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (error: any) {
    if (opts.signal?.aborted) {
      throw opts.signal.reason instanceof Error
        ? opts.signal.reason
        : new Error('GitHub request aborted');
    }
    throw new GithubPullRequestError(
      `Failed reaching GitHub API: ${error?.message ?? String(error)}`,
      {
        statusCode: 502,
        code: 'github_request_failed',
      },
    );
  }

  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    if (!token && (response.status === 401 || response.status === 403)) {
      throw githubAuthRequiredError();
    }
    throw new GithubPullRequestError(
      parseGithubApiErrorMessage(response.status, response.statusText, parsed),
      {
        statusCode: response.status,
        code: 'github_api_error',
      },
    );
  }

  return parsed as T;
}

async function githubGraphqlRequest<T>(opts: {
  query: string;
  variables: Record<string, unknown>;
  token?: string | null;
}): Promise<T> {
  const token = String(opts.token ?? '').trim();
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'drone-hub',
    'content-type': 'application/json',
  };
  if (token) headers.authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        query: opts.query,
        variables: opts.variables,
      }),
    });
  } catch (error: any) {
    throw new GithubPullRequestError(
      `Failed reaching GitHub GraphQL API: ${error?.message ?? String(error)}`,
      {
        statusCode: 502,
        code: 'github_request_failed',
      },
    );
  }

  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    if (!token && (response.status === 401 || response.status === 403))
      throw githubAuthRequiredError();
    throw new GithubPullRequestError(
      parseGithubApiErrorMessage(response.status, response.statusText, parsed),
      {
        statusCode: response.status,
        code: 'github_api_error',
      },
    );
  }

  if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
    const first = parsed.errors[0];
    const msg =
      typeof first?.message === 'string' ? first.message.trim() : 'GitHub GraphQL query failed';
    throw new GithubPullRequestError(msg || 'GitHub GraphQL query failed', {
      statusCode: 502,
      code: 'github_graphql_error',
    });
  }

  return parsed as T;
}

function checksStateFromRaw(raw: unknown): GithubPullRequestChecksState {
  const value = String(raw ?? '')
    .trim()
    .toUpperCase();
  if (value === 'SUCCESS') return 'success';
  if (
    value === 'FAILURE' ||
    value === 'ERROR' ||
    value === 'STARTUP_FAILURE' ||
    value === 'TIMED_OUT' ||
    value === 'ACTION_REQUIRED'
  ) {
    return 'failing';
  }
  if (
    value === 'PENDING' ||
    value === 'EXPECTED' ||
    value === 'IN_PROGRESS' ||
    value === 'QUEUED' ||
    value === 'WAITING' ||
    value === 'REQUESTED'
  ) {
    return 'pending';
  }
  return 'unknown';
}

function reviewStateFromRaw(raw: unknown): GithubPullRequestReviewState {
  const value = String(raw ?? '')
    .trim()
    .toUpperCase();
  if (value === 'APPROVED') return 'approved';
  if (value === 'CHANGES_REQUESTED') return 'changes_requested';
  if (value === 'REVIEW_REQUIRED') return 'review_required';
  return 'unknown';
}

function normalizeGithubPullRequestState(
  rawState: unknown,
  opts?: { merged?: unknown; mergedAt?: unknown },
): GithubPullRequestState {
  if (Boolean(opts?.merged)) return 'merged';
  if (String(opts?.mergedAt ?? '').trim()) return 'merged';
  const state = String(rawState ?? '')
    .trim()
    .toLowerCase();
  if (state === 'open') return 'open';
  if (state === 'closed') return 'closed';
  return 'open';
}

function pullRequestDiffStats(raw: any): GithubPullRequestSummary['diffStats'] {
  const changedRaw = raw?.changedFiles ?? raw?.changed_files;
  const additionsRaw = raw?.additions;
  const deletionsRaw = raw?.deletions;
  if (changedRaw == null || additionsRaw == null || deletionsRaw == null) return null;
  const changed = Number(changedRaw);
  const additions = Number(additionsRaw);
  const deletions = Number(deletionsRaw);
  if (![changed, additions, deletions].every(Number.isFinite)) return null;
  return {
    changed: Math.max(0, Math.floor(changed)),
    additions: Math.max(0, Math.floor(additions)),
    deletions: Math.max(0, Math.floor(deletions)),
  };
}

function mapGithubPullRequest(raw: any): GithubPullRequestSummary | null {
  const number = Number(raw?.number);
  if (!Number.isFinite(number) || number <= 0) return null;
  const title = String(raw?.title ?? '').trim() || `PR #${number}`;
  const state = normalizeGithubPullRequestState(raw?.state, {
    merged: raw?.merged,
    mergedAt: raw?.merged_at,
  });
  const htmlUrl = String(raw?.html_url ?? '').trim();
  const createdAt = String(raw?.created_at ?? '').trim();
  const updatedAt = String(raw?.updated_at ?? '').trim();
  const authorLogin = raw?.user?.login ? String(raw.user.login).trim() : null;
  const authorAvatarUrl = raw?.user?.avatar_url ? String(raw.user.avatar_url).trim() : null;
  const headRefName = String(raw?.head?.ref ?? '').trim();
  const headLabel = String(raw?.head?.label ?? '').trim();
  const baseRefName = String(raw?.base?.ref ?? '').trim();
  const headRepoFull = String(raw?.head?.repo?.full_name ?? '')
    .trim()
    .toLowerCase();
  const baseRepoFull = String(raw?.base?.repo?.full_name ?? '')
    .trim()
    .toLowerCase();

  return {
    number: Math.floor(number),
    title,
    state,
    draft: Boolean(raw?.draft),
    diffStats: pullRequestDiffStats(raw),
    htmlUrl,
    createdAt,
    updatedAt,
    authorLogin,
    authorAvatarUrl,
    headRefName,
    headLabel,
    baseRefName,
    isCrossRepository: Boolean(headRepoFull && baseRepoFull && headRepoFull !== baseRepoFull),
    checksState: 'unknown',
    reviewState: 'unknown',
    hasMergeConflicts: false,
  };
}

function splitCommitMessage(raw: unknown): { subject: string; body: string } {
  const message = String(raw ?? '');
  const [subjectLine, ...rest] = message.split('\n');
  return {
    subject: String(subjectLine ?? '').trim() || '(no subject)',
    body: rest.join('\n').replace(/^\n+/, ''),
  };
}

function mapGithubCommitSummary(raw: any): GithubCommitSummary | null {
  const sha = String(raw?.sha ?? '')
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha)) return null;
  const parents = Array.isArray(raw?.parents)
    ? raw.parents
        .map((parent: any) =>
          String(parent?.sha ?? '')
            .trim()
            .toLowerCase(),
        )
        .filter((value: string) => /^[0-9a-f]{40}$/.test(value))
    : [];
  const commitBlock = raw?.commit ?? {};
  const authorBlock = commitBlock?.author ?? {};
  const message = splitCommitMessage(commitBlock?.message);
  return {
    sha,
    parents,
    authorName: String(authorBlock?.name ?? raw?.author?.login ?? '').trim(),
    authorEmail: String(authorBlock?.email ?? '').trim() || null,
    authoredAt: String(authorBlock?.date ?? '').trim(),
    subject: message.subject,
    isMerge: parents.length > 1,
  };
}

function mapGithubCommitChanges(raw: any, repo: GithubRepoRef): GithubCommitChanges {
  const summary = mapGithubCommitSummary(raw);
  if (!summary)
    throw new GithubPullRequestError('commit not found', {
      statusCode: 404,
      code: 'commit_not_found',
    });
  const commitBlock = raw?.commit ?? {};
  const committerBlock = commitBlock?.committer ?? {};
  const message = splitCommitMessage(commitBlock?.message);
  const files = Array.isArray(raw?.files) ? raw.files : [];
  const entries: GithubCommitChangeEntry[] = files
    .map((row: any) => {
      const pathText = String(row?.filename ?? '').trim();
      if (!pathText) return null;
      const originalPathRaw = String(row?.previous_filename ?? '').trim();
      const status = mapGithubFileStatus(row?.status);
      const patch = buildGithubPullRequestUnifiedDiff(row);
      return {
        path: pathText,
        originalPath: originalPathRaw || null,
        statusChar: status.statusChar,
        statusType: status.statusType,
        additions: Math.max(0, Math.floor(Number(row?.additions ?? 0) || 0)),
        deletions: Math.max(0, Math.floor(Number(row?.deletions ?? 0) || 0)),
        changes: Math.max(0, Math.floor(Number(row?.changes ?? 0) || 0)),
        patch: patch.patch,
        truncated: patch.truncated,
        isBinary: patch.isBinary,
      };
    })
    .filter((row: GithubCommitChangeEntry | null): row is GithubCommitChangeEntry => row != null);
  return {
    repo,
    commit: {
      ...summary,
      subject: message.subject,
      body: message.body,
      committerName: String(committerBlock?.name ?? '').trim(),
      committerEmail: String(committerBlock?.email ?? '').trim() || null,
      committedAt: String(committerBlock?.date ?? '').trim(),
    },
    counts: {
      changed: entries.length,
      additions: entries.reduce((sum, entry) => sum + entry.additions, 0),
      deletions: entries.reduce((sum, entry) => sum + entry.deletions, 0),
    },
    entries,
  };
}

function mapGithubPullRequestFromGraphql(raw: any, owner: string): GithubPullRequestSummary | null {
  const number = Number(raw?.number);
  if (!Number.isFinite(number) || number <= 0) return null;
  const title = String(raw?.title ?? '').trim() || `PR #${number}`;
  const state = normalizeGithubPullRequestState(raw?.state, { merged: raw?.merged });
  const htmlUrl = String(raw?.url ?? '').trim();
  const createdAt = String(raw?.createdAt ?? '').trim();
  const updatedAt = String(raw?.updatedAt ?? '').trim();
  const authorLogin = raw?.author?.login ? String(raw.author.login).trim() : null;
  const authorAvatarUrl = raw?.author?.avatarUrl ? String(raw.author.avatarUrl).trim() : null;
  const headRefName = String(raw?.headRefName ?? '').trim();
  const baseRefName = String(raw?.baseRefName ?? '').trim();
  const headOwner = String(raw?.headRepositoryOwner?.login ?? '').trim();
  const ownerLower = String(owner ?? '')
    .trim()
    .toLowerCase();
  const headOwnerLower = headOwner.toLowerCase();
  const headLabel = headOwner ? `${headOwner}:${headRefName}` : headRefName;
  const rollupState = raw?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  const checksState = checksStateFromRaw(rollupState);
  const reviewState = reviewStateFromRaw(raw?.reviewDecision);
  const hasMergeConflicts =
    String(raw?.mergeStateStatus ?? '')
      .trim()
      .toUpperCase() === 'DIRTY';

  return {
    number: Math.floor(number),
    title,
    state,
    draft: Boolean(raw?.isDraft),
    diffStats: pullRequestDiffStats(raw),
    htmlUrl,
    createdAt,
    updatedAt,
    authorLogin,
    authorAvatarUrl,
    headRefName,
    headLabel,
    baseRefName,
    isCrossRepository: Boolean(headOwnerLower && ownerLower && headOwnerLower !== ownerLower),
    checksState,
    reviewState,
    hasMergeConflicts,
  };
}

function mapGithubFileStatus(raw: unknown): {
  statusChar: string;
  statusType: GithubPullRequestFileStatus;
} {
  const status = String(raw ?? '')
    .trim()
    .toLowerCase();
  switch (status) {
    case 'added':
      return { statusChar: 'A', statusType: 'added' };
    case 'removed':
      return { statusChar: 'D', statusType: 'deleted' };
    case 'modified':
      return { statusChar: 'M', statusType: 'modified' };
    case 'renamed':
      return { statusChar: 'R', statusType: 'renamed' };
    case 'copied':
      return { statusChar: 'C', statusType: 'copied' };
    case 'changed':
      return { statusChar: 'T', statusType: 'type-changed' };
    case 'unchanged':
      return { statusChar: '.', statusType: 'unknown' };
    default:
      return { statusChar: '?', statusType: 'unknown' };
  }
}

function buildGithubPullRequestUnifiedDiff(raw: any): {
  patch: string | null;
  truncated: boolean;
  isBinary: boolean;
} {
  const status = String(raw?.status ?? '')
    .trim()
    .toLowerCase();
  const filePath = String(raw?.filename ?? '').trim();
  const previousPath = String(raw?.previous_filename ?? '').trim();
  const patchBody = typeof raw?.patch === 'string' ? String(raw.patch) : '';
  const hasPatch = Boolean(patchBody.trim());
  const isBinary = !hasPatch;
  const truncated = !hasPatch && Number(raw?.changes ?? 0) > 0;
  if (!filePath || !hasPatch) return { patch: null, truncated, isBinary };

  const fromPath = previousPath || filePath;
  const oldLabel = status === 'added' ? '/dev/null' : `a/${fromPath}`;
  const newLabel = status === 'removed' ? '/dev/null' : `b/${filePath}`;
  const header = [
    `diff --git a/${fromPath} b/${filePath}`,
    `--- ${oldLabel}`,
    `+++ ${newLabel}`,
  ].join('\n');
  const normalizedBody = patchBody.endsWith('\n') ? patchBody : `${patchBody}\n`;
  return {
    patch: `${header}\n${normalizedBody}`,
    truncated,
    isBinary,
  };
}

function assertValidPullNumber(pullNumberRaw: number): number {
  const pullNumber = Number(pullNumberRaw);
  if (!Number.isFinite(pullNumber) || pullNumber <= 0 || Math.floor(pullNumber) !== pullNumber) {
    throw new GithubPullRequestError('invalid pull request number', {
      statusCode: 400,
      code: 'invalid_pull_number',
    });
  }
  return pullNumber;
}

export function githubPullRequestGraphqlStatesForList(state: GithubPullRequestListState): string[] {
  if (state === 'closed') return ['CLOSED', 'MERGED'];
  if (state === 'all') return ['OPEN', 'CLOSED', 'MERGED'];
  return ['OPEN'];
}

async function listGithubPullRequestsViaGraphql(opts: {
  repo: GithubRepoRef;
  state: GithubPullRequestListState;
  token: string;
}): Promise<GithubPullRequestSummary[]> {
  const graphql = await githubGraphqlRequest<{
    data?: {
      repository?: {
        pullRequests?: {
          nodes?: any[];
        };
      } | null;
    };
  }>({
    token: opts.token,
    query: `
      query PullRequestList($owner: String!, $repo: String!, $states: [PullRequestState!], $first: Int!) {
        repository(owner: $owner, name: $repo) {
          pullRequests(states: $states, first: $first, orderBy: { field: UPDATED_AT, direction: DESC }) {
            nodes {
              number
              title
              state
              merged
              isDraft
              changedFiles
              additions
              deletions
              url
              createdAt
              updatedAt
              author {
                login
                avatarUrl
              }
              headRefName
              headRepositoryOwner {
                login
              }
              baseRefName
              mergeStateStatus
              reviewDecision
              commits(last: 1) {
                nodes {
                  commit {
                    statusCheckRollup {
                      state
                    }
                  }
                }
              }
            }
          }
        }
      }
    `,
    variables: {
      owner: opts.repo.owner,
      repo: opts.repo.repo,
      states: githubPullRequestGraphqlStatesForList(opts.state),
      first: 100,
    },
  });

  const nodes = Array.isArray(graphql?.data?.repository?.pullRequests?.nodes)
    ? graphql.data?.repository?.pullRequests?.nodes
    : [];
  return nodes
    .map((row) => mapGithubPullRequestFromGraphql(row, opts.repo.owner))
    .filter((row): row is GithubPullRequestSummary => row != null)
    .sort((a, b) => {
      const aTime = Date.parse(a.updatedAt);
      const bTime = Date.parse(b.updatedAt);
      if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) return bTime - aTime;
      return b.number - a.number;
    });
}

export async function listGithubPullRequestsForRepoRoot(opts: {
  repoRoot: string;
  state?: GithubPullRequestListState;
}): Promise<{ repo: GithubRepoRef; pullRequests: GithubPullRequestSummary[] }> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();
  const state = normalizeGithubPullRequestListState(opts.state, 'open');

  let pullRequests: GithubPullRequestSummary[] = [];
  let usedGraphql = false;
  if (token) {
    try {
      pullRequests = await listGithubPullRequestsViaGraphql({ repo, state, token });
      usedGraphql = true;
    } catch {
      // Fall back to REST list. Badges may be less complete when GraphQL fields are unavailable.
    }
  }

  if (!usedGraphql) {
    const rows = await githubApiRequest<any[]>({
      path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls?state=${encodeURIComponent(
        state,
      )}&sort=updated&direction=desc&per_page=100`,
      method: 'GET',
      token,
    });
    pullRequests = Array.isArray(rows)
      ? rows
          .map((row) => mapGithubPullRequest(row))
          .filter((row): row is GithubPullRequestSummary => row != null)
          .sort((a, b) => {
            const aTime = Date.parse(a.updatedAt);
            const bTime = Date.parse(b.updatedAt);
            if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime)
              return bTime - aTime;
            return b.number - a.number;
          })
      : [];
  }

  return { repo, pullRequests };
}

async function listGithubPullRequestFiles(opts: {
  repo: GithubRepoRef;
  pullNumber: number;
  token: string | null;
}): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const rows = await githubApiRequest<any[]>({
      path: `/repos/${encodeURIComponent(opts.repo.owner)}/${encodeURIComponent(opts.repo.repo)}/pulls/${opts.pullNumber}/files?per_page=100&page=${page}`,
      method: 'GET',
      token: opts.token,
    });
    const list = Array.isArray(rows) ? rows : [];
    if (list.length === 0) break;
    out.push(...list);
    if (list.length < 100) break;
  }
  return out;
}

async function listGithubPullRequestCommits(opts: {
  repo: GithubRepoRef;
  pullNumber: number;
  token: string | null;
}): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const rows = await githubApiRequest<any[]>({
      path: `/repos/${encodeURIComponent(opts.repo.owner)}/${encodeURIComponent(opts.repo.repo)}/pulls/${opts.pullNumber}/commits?per_page=100&page=${page}`,
      method: 'GET',
      token: opts.token,
    });
    const list = Array.isArray(rows) ? rows : [];
    if (list.length === 0) break;
    out.push(...list);
    if (list.length < 100) break;
  }
  return out;
}

export async function listGithubPullRequestChangesForRepoRoot(opts: {
  repoRoot: string;
  pullNumber: number;
}): Promise<GithubPullRequestChanges> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const pullNumber = assertValidPullNumber(opts.pullNumber);
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();

  const pull = await githubApiRequest<{
    number?: number;
    title?: string;
    body?: string | null;
    state?: string;
    draft?: boolean;
    merged?: boolean;
    merged_at?: string | null;
    html_url?: string | null;
    created_at?: string;
    updated_at?: string;
    user?: { login?: string | null } | null;
    base?: { ref?: string; sha?: string };
    head?: { ref?: string; sha?: string };
  }>({
    method: 'GET',
    path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls/${pullNumber}`,
    token,
  });

  const files = await listGithubPullRequestFiles({ repo, pullNumber, token });
  const entries: GithubPullRequestFileChange[] = files
    .map((row) => {
      const pathText = String(row?.filename ?? '').trim();
      if (!pathText) return null;
      const originalPathRaw = String(row?.previous_filename ?? '').trim();
      const status = mapGithubFileStatus(row?.status);
      const patch = buildGithubPullRequestUnifiedDiff(row);
      return {
        path: pathText,
        originalPath: originalPathRaw || null,
        statusChar: status.statusChar,
        statusType: status.statusType,
        additions: Math.max(0, Math.floor(Number(row?.additions ?? 0) || 0)),
        deletions: Math.max(0, Math.floor(Number(row?.deletions ?? 0) || 0)),
        changes: Math.max(0, Math.floor(Number(row?.changes ?? 0) || 0)),
        patch: patch.patch,
        truncated: patch.truncated,
        isBinary: patch.isBinary,
      };
    })
    .filter((row): row is GithubPullRequestFileChange => row != null);

  const additions = entries.reduce((sum, row) => sum + Math.max(0, Number(row.additions) || 0), 0);
  const deletions = entries.reduce((sum, row) => sum + Math.max(0, Number(row.deletions) || 0), 0);

  return {
    repo,
    pullRequest: {
      number: pullNumber,
      title: String(pull?.title ?? '').trim() || `PR #${pullNumber}`,
      body: String(pull?.body ?? ''),
      state: normalizeGithubPullRequestState(pull?.state, {
        merged: pull?.merged,
        mergedAt: pull?.merged_at,
      }),
      draft: pull?.draft === true,
      htmlUrl: pull?.html_url ? String(pull.html_url).trim() : null,
      authorLogin: String(pull?.user?.login ?? '').trim() || null,
      createdAt: String(pull?.created_at ?? '').trim(),
      updatedAt: String(pull?.updated_at ?? '').trim(),
      baseRefName: String(pull?.base?.ref ?? '').trim(),
      headRefName: String(pull?.head?.ref ?? '').trim(),
      baseSha: String(pull?.base?.sha ?? '')
        .trim()
        .toLowerCase(),
      headSha: String(pull?.head?.sha ?? '')
        .trim()
        .toLowerCase(),
    },
    counts: {
      changed: entries.length,
      additions,
      deletions,
    },
    entries,
  };
}

export async function listGithubPullRequestCommitsForRepoRoot(opts: {
  repoRoot: string;
  pullNumber: number;
}): Promise<{ repo: GithubRepoRef; pullNumber: number; commits: GithubCommitSummary[] }> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const pullNumber = assertValidPullNumber(opts.pullNumber);
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();
  const rows = await listGithubPullRequestCommits({ repo, pullNumber, token });
  return {
    repo,
    pullNumber,
    commits: rows
      .map((row) => mapGithubCommitSummary(row))
      .filter((row): row is GithubCommitSummary => row != null),
  };
}

export async function getGithubPullRequestCommitForRepoRoot(opts: {
  repoRoot: string;
  pullNumber: number;
  sha: string;
}): Promise<GithubCommitChanges> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const pullNumber = assertValidPullNumber(opts.pullNumber);
  const sha = String(opts.sha ?? '')
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new GithubPullRequestError('invalid commit sha', {
      statusCode: 400,
      code: 'invalid_commit_sha',
    });
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();
  const commits = await listGithubPullRequestCommits({ repo, pullNumber, token });
  const hasCommit = commits.some(
    (row) =>
      String(row?.sha ?? '')
        .trim()
        .toLowerCase() === sha,
  );
  if (!hasCommit) {
    throw new GithubPullRequestError(
      `Commit ${sha.slice(0, 12)} is not part of PR #${pullNumber}.`,
      {
        statusCode: 404,
        code: 'commit_not_found',
      },
    );
  }
  const raw = await githubApiRequest<any>({
    path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/commits/${sha}`,
    method: 'GET',
    token,
  });
  return mapGithubCommitChanges(raw, repo);
}

function githubPullRequestDetails(repo: GithubRepoRef, raw: any): GithubPullRequestDetails {
  const numberRaw = Number(raw?.number);
  const number = Math.floor(numberRaw);
  const baseRefName = String(raw?.base?.ref ?? '').trim();
  const headRefName = String(raw?.head?.ref ?? '').trim();
  const headSha = String(raw?.head?.sha ?? '')
    .trim()
    .toLowerCase();
  const rawState = String(raw?.state ?? '')
    .trim()
    .toLowerCase();
  const mergeCommitSha = raw?.merge_commit_sha
    ? String(raw.merge_commit_sha).trim().toLowerCase()
    : null;
  const isMerged = Boolean(raw?.merged) || Boolean(String(raw?.merged_at ?? '').trim());
  if (
    !Number.isInteger(numberRaw) ||
    number <= 0 ||
    !baseRefName ||
    !headRefName ||
    !/^[0-9a-f]{40}$/.test(headSha) ||
    (!isMerged && rawState !== 'open' && rawState !== 'closed') ||
    (mergeCommitSha !== null && !/^[0-9a-f]{40}$/.test(mergeCommitSha))
  ) {
    throw new GithubPullRequestError('GitHub returned invalid pull request data.', {
      statusCode: 502,
      code: 'github_invalid_response',
    });
  }
  return {
    repo,
    number,
    title: String(raw?.title ?? '').trim() || `PR #${number}`,
    body: String(raw?.body ?? ''),
    state: normalizeGithubPullRequestState(raw?.state, {
      merged: raw?.merged,
      mergedAt: raw?.merged_at,
    }),
    htmlUrl: String(raw?.html_url ?? '').trim(),
    baseRefName,
    headRefName,
    headSha,
    mergeCommitSha,
  };
}

export async function getGithubPullRequestForRepoRoot(opts: {
  repoRoot: string;
  pullNumber: number;
}): Promise<GithubPullRequestDetails> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const pullNumber = assertValidPullNumber(opts.pullNumber);
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();
  const pull = await githubApiRequest<any>({
    method: 'GET',
    path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls/${pullNumber}`,
    token,
  });
  return githubPullRequestDetails(repo, pull);
}

export async function createGithubPullRequestForRepoRoot(opts: {
  repoRoot: string;
  title: string;
  body: string;
  headBranch: string;
  baseBranch: string;
  draft?: boolean;
}): Promise<GithubPullRequestDetails> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();
  if (!token) throw githubAuthRequiredError();
  const pull = await githubApiRequest<any>({
    method: 'POST',
    path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls`,
    token,
    body: {
      title: String(opts.title ?? '').trim(),
      body: String(opts.body ?? ''),
      head: String(opts.headBranch ?? '').trim(),
      base: String(opts.baseBranch ?? '').trim(),
      ...(opts.draft ? { draft: true } : {}),
    },
  });
  return githubPullRequestDetails(repo, pull);
}

export async function updateGithubPullRequestForRepoRoot(opts: {
  repoRoot: string;
  pullNumber: number;
  title: string;
  body: string;
  baseBranch: string;
}): Promise<GithubPullRequestDetails> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const pullNumber = assertValidPullNumber(opts.pullNumber);
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();
  if (!token) throw githubAuthRequiredError();
  const pull = await githubApiRequest<any>({
    method: 'PATCH',
    path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls/${pullNumber}`,
    token,
    body: {
      title: String(opts.title ?? '').trim(),
      body: String(opts.body ?? ''),
      base: String(opts.baseBranch ?? '').trim(),
    },
  });
  return githubPullRequestDetails(repo, pull);
}

export async function mergeGithubPullRequestForRepoRoot(opts: {
  repoRoot: string;
  pullNumber: number;
  method?: GithubPullRequestMergeMethod;
  expectedHeadSha?: string | null;
}): Promise<{
  repo: GithubRepoRef;
  number: number;
  merged: boolean;
  message: string;
  sha: string | null;
}> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const pullNumber = assertValidPullNumber(opts.pullNumber);
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();
  if (!token) throw githubAuthRequiredError();
  const method = normalizeGithubPullRequestMergeMethod(opts.method, 'merge');
  const expectedHeadSha = String(opts.expectedHeadSha ?? '')
    .trim()
    .toLowerCase();
  if (expectedHeadSha && !/^[0-9a-f]{40}$/.test(expectedHeadSha)) {
    throw new GithubPullRequestError('invalid expected head sha', {
      statusCode: 400,
      code: 'invalid_commit_sha',
    });
  }

  const merged = await githubApiRequest<{
    merged?: boolean;
    message?: string;
    sha?: string | null;
  }>({
    method: 'PUT',
    path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls/${pullNumber}/merge`,
    token,
    body: {
      merge_method: method,
      ...(expectedHeadSha ? { sha: expectedHeadSha } : {}),
    },
  });
  return {
    repo,
    number: pullNumber,
    merged: Boolean(merged?.merged),
    message: String(merged?.message ?? '').trim() || 'Merged',
    sha: merged?.sha ? String(merged.sha).trim() : null,
  };
}

export async function closeGithubPullRequestForRepoRoot(opts: {
  repoRoot: string;
  pullNumber: number;
}): Promise<{
  repo: GithubRepoRef;
  number: number;
  state: string;
  htmlUrl: string | null;
  title: string;
}> {
  const repoRoot = String(opts.repoRoot ?? '').trim();
  if (!repoRoot) throw new GithubPullRequestError('missing repo root', { statusCode: 400 });
  const pullNumber = assertValidPullNumber(opts.pullNumber);
  const repo = await resolveGithubRepoForRepoRoot(repoRoot);
  const token = await resolveGithubToken();
  if (!token) throw githubAuthRequiredError();

  const closed = await githubApiRequest<{
    number?: number;
    state?: string;
    html_url?: string;
    title?: string;
  }>({
    method: 'PATCH',
    path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls/${pullNumber}`,
    token,
    body: { state: 'closed' },
  });

  return {
    repo,
    number: Number.isFinite(Number(closed?.number))
      ? Math.max(1, Math.floor(Number(closed?.number)))
      : pullNumber,
    state: String(closed?.state ?? '').trim() || 'closed',
    htmlUrl: closed?.html_url ? String(closed.html_url).trim() : null,
    title: String(closed?.title ?? '').trim() || `PR #${pullNumber}`,
  };
}
