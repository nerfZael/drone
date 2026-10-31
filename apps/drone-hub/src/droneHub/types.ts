import type { ChatAgentConfig } from '../domain';
import type { AgentRunFileChanges } from '@blip/protocol';
import type {
  AgentPlan,
  AgentRunActivity,
  AgentSkillUse,
  ChatQueueAction,
  GithubPullRequestFileChange,
  GithubPullRequestSummaryPayload,
  PendingPromptState,
  PromptQueueInterruption,
} from '@drone/assistant-chat';

export type { AgentPlan } from '@drone/assistant-chat';

export type DroneSummary = {
  id: string;
  name: string;
  group: string | null;
  groupId?: string | null;
  createdAt: string;
  lastActivityAt?: string | null;
  lastMessageAt?: string | null;
  lastActivityChat?: string | null;
  fleetParentId?: string | null;
  fleetAssignedIds?: string[] | null;
  workflowChild?: {
    ownerDroneId: string;
    workflowId: string;
    runId: string;
    invocationId: string;
  };
  /** Hidden container running the agent chats of one change request. */
  changeRequestAgents?: {
    requestId: string;
    requestNumber: number;
  };
  runtime?: 'container' | 'host';
  persistVolume?: boolean;
  repoAttached?: boolean;
  repoPath: string;
  repoBranch?: string | null;
  repoSeedSource?: 'host' | 'remote';
  repoSeedRemoteBranch?: string | null;
  cwd?: string;
  containerPort: number;
  hostPort: number | null;
  statusOk: boolean;
  statusError: string | null;
  statusChecking?: boolean;
  chats: string[];
  workflowChats?: string[];
  sideChats?: Array<{
    name: string;
    sourceChatName: string;
    sourceChatId?: string;
    /** The fork point; a new side chat has none. */
    checkpointId?: string;
    /** `new` started empty with its source's agent, model, and reasoning. */
    kind?: 'fork' | 'new';
    /** `composer` side chats show as chips beside their source's composer, not as floating windows. */
    presentation?: 'composer';
    createdAt?: string;
    agent: { kind: string; id?: string };
    /** Its agent is answering. Side chats are not counted in `busyChats`, which describes the drone. */
    busy?: boolean;
    /** It has an answer not yet seen. Side chats are not counted in `unreadChats`, which describes the drone. */
    unread?: boolean;
    /** It waits for a tool approval. Side chats are not counted in `approvalChats`, which describes the drone. */
    approval?: boolean;
  }>;
  /** Chat name -> the chat it was cloned from, for sidebar clones and side chats alike. */
  chatCloneSources?: Record<string, string>;
  /** Chat name -> the chat's stable ID. A rename keeps the ID, so views and caches key chats by it. */
  chatIds?: Record<string, string>;
  /** Chat name -> the chat of this drone that created it through the DroneHub tools (an orchestrator's workers). */
  chatCreators?: Record<string, string>;
  /** Chat name -> the worktree the chat said it works in (set_current_worktree). */
  chatWorktrees?: Record<string, { path: string; branch: string | null }>;
  /** Chat name -> ISO creation time, where the hub recorded one. */
  chatCreatedAt?: Record<string, string>;
  unreadChats?: string[];
  chatReadStates?: Record<
    string,
    {
      unread: boolean;
      latestAgentTurnId: string | null;
      latestAgentRevision: number;
    }
  >;
  draftChats?: Record<string, boolean>;
  busyChats?: string[];
  queuedChats?: string[];
  approvalChats?: string[];
  approvalRequired?: boolean;
  dockerSize?: {
    totalBytes: number;
    containerWritableBytes: number | null;
    snapshotBytes: number;
    snapshotVirtualBytes?: number | null;
    snapshotCount: number;
  };
  hubPhase?: 'draft' | 'creating' | 'starting' | 'seeding' | 'error' | null;
  hubMessage?: string | null;
  busy?: boolean;
  draft?: boolean;
};

export type RepoSummary = {
  path: string;
  addedAt: string | null;
  remoteUrl: string | null;
  github: { owner: string; repo: string } | null;
};

export type GroupSummary = {
  id: string;
  repoPath: string;
  name: string;
  label: string;
  parentId: string | null;
  createdAt: string | null;
};

export type RepoRemoteBranchOption = {
  name: string;
  remote: string;
  branch: string;
  headSha: string | null;
};

export type RepoBranchesPayload =
  | {
      ok: true;
      repoRoot: string;
      hostBranch: string | null;
      remoteBranches: RepoRemoteBranchOption[];
    }
  | {
      ok: false;
      error: string;
    };

export type DronePortMapping = { hostPort: number; containerPort: number };
export type DroneTerminalMode = 'shell' | 'agent';
export type PortPreviewSelection = { containerPort: number };
export type PortPreviewByDrone = Record<string, PortPreviewSelection>;
export type PreviewUrlByDrone = Record<string, string>;
export type PortReachability = 'checking' | 'up' | 'down';
export type PortReachabilityByHostPort = Record<string, PortReachability>;
export type PortReachabilityByDrone = Record<string, PortReachabilityByHostPort>;

export type DronePortsPayload =
  | { ok: true; id: string; name: string; ports: DronePortMapping[] }
  | { ok: false; error: string; id?: string; name?: string };

export type DroneFsEntry = {
  name: string;
  path: string;
  isGitIgnored?: boolean;
  kind: 'directory' | 'file' | 'other';
  size: number | null;
  mtimeMs: number | null;
  ext: string | null;
  isImage: boolean;
  isVideo: boolean;
};

export type DroneFsListPayload =
  | { ok: true; id: string; name: string; path: string; entries: DroneFsEntry[] }
  | { ok: false; error: string; id?: string; name?: string; path?: string };

export type DroneFsSearchEntry = {
  name: string;
  path: string;
  relativePath: string | null;
  size: number | null;
  mtimeMs: number | null;
};

export type DroneFsSearchPayload =
  | { ok: true; id: string; name: string; root: string; entries: DroneFsSearchEntry[] }
  | { ok: false; error: string; id?: string; name?: string; root?: string };

export type DroneFsReadPayload =
  | {
      ok: true;
      id: string;
      name: string;
      path: string;
      kind: 'text';
      mime: string | null;
      content: string;
      size: number;
      mtimeMs: number | null;
      revision?: string | null;
    }
  | {
      ok: true;
      id: string;
      name: string;
      path: string;
      kind: 'image' | 'video' | 'binary';
      mime: string | null;
      size: number;
      mtimeMs: number | null;
      revision?: string | null;
    }
  | { ok: false; error: string; id?: string; name?: string; path?: string };

export type DroneFsTextChunkPayload =
  | {
      ok: true;
      id: string;
      name: string;
      path: string;
      kind: 'text-chunk';
      mime: string | null;
      content: string;
      size: number;
      mtimeMs: number | null;
      offset: number;
      nextOffset: number;
      eof: boolean;
    }
  | { ok: false; error: string; id?: string; name?: string; path?: string };

export type DroneFsWritePayload =
  | {
      ok: true;
      id: string;
      name: string;
      path: string;
      size: number;
      mtimeMs: number | null;
      revision?: string | null;
    }
  | { ok: false; error: string; id?: string; name?: string; path?: string };

export type DroneFsUploadPayload =
  | {
      ok: true;
      id: string;
      name: string;
      path: string;
      size: number;
      mtimeMs: number | null;
    }
  | { ok: false; error: string; id?: string; name?: string; path?: string };

export type RepoChangeType =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'type-changed'
  | 'unmerged'
  | 'untracked'
  | 'ignored'
  | 'unknown'
  | null;

export type RepoBranchSummary = {
  head: string | null;
  upstream: string | null;
  oid: string | null;
  ahead: number;
  behind: number;
};

export type RepoChangeEntry = {
  path: string;
  originalPath: string | null;
  code: string;
  stagedChar: string;
  unstagedChar: string;
  stagedType: RepoChangeType;
  unstagedType: RepoChangeType;
  isUntracked: boolean;
  isIgnored: boolean;
  isConflicted: boolean;
  reviewKey?: string;
  reviewToken?: string;
};

export type RepoChangesPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      reviewScopeId: string;
      branch: RepoBranchSummary;
      counts: {
        changed: number;
        staged: number;
        unstaged: number;
        untracked: number;
        conflicted: number;
        additions: number;
        deletions: number;
        modified: number;
      };
      entries: RepoChangeEntry[];
    }
  | { ok: false; error: string };

export type RepoDiffPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      path: string;
      kind: 'staged' | 'unstaged';
      diff: string;
      truncated: boolean;
      fromUntracked: boolean;
    }
  | { ok: false; error: string };

export type RepoSourcePayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      path: string;
      source: string;
      exists: boolean;
      truncated: boolean;
    }
  | { ok: false; error: string; code?: string };

export type RepoPullChangeEntry = {
  path: string;
  originalPath: string | null;
  statusChar: string;
  statusType: RepoChangeType;
  reviewKey?: string;
  reviewToken?: string;
};

export type RepoPullBranchContext = {
  hostCurrent: string | null;
  droneCurrent: string | null;
  droneConfigured: string | null;
  droneFromRef: string | null;
};

export type RepoPullChangesPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      reviewScopeId: string;
      baseSha: string;
      headSha: string;
      branchContext: RepoPullBranchContext;
      counts: {
        changed: number;
        additions: number;
        deletions: number;
        modified: number;
      };
      entries: RepoPullChangeEntry[];
      applyPreview?: {
        mode: 'host-merge' | 'drone-range';
        counts: {
          changed: number;
        };
        entries: RepoPullChangeEntry[];
      };
    }
  | { ok: false; error: string; code?: string };

export type RepoPullDiffPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      baseSha: string;
      headSha: string;
      path: string;
      diff: string;
      truncated: boolean;
    }
  | { ok: false; error: string; code?: string };

export type RepoCommitSummary = {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string | null;
  authoredAt: string;
  subject: string;
  isMerge: boolean;
};

export type RepoCommitChangeEntry = {
  path: string;
  originalPath: string | null;
  statusChar: string;
  statusType: RepoChangeType;
  additions: number;
  deletions: number;
  changes: number;
};

export type RepoCommitListPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      branch: RepoBranchSummary;
      baseRef: string | null;
      commits: RepoCommitSummary[];
    }
  | { ok: false; error: string; code?: string };

export type RepoCommitChangesPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      commit: RepoCommitSummary & {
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
      entries: RepoCommitChangeEntry[];
    }
  | { ok: false; error: string; code?: string };

export type RepoCommitDiffPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      sha: string;
      path: string;
      diff: string;
      truncated: boolean;
      isBinary: boolean;
    }
  | { ok: false; error: string; code?: string };

export type RepoPullRequestChangeEntry = GithubPullRequestFileChange & {
  reviewKey?: string;
  reviewToken?: string;
};

export type RepoPullRequestChangesPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      reviewScopeId: string;
      github: { owner: string; repo: string };
      pullRequest: {
        number: number;
        title: string;
        body?: string;
        state: RepoPullRequestState;
        draft?: boolean;
        htmlUrl: string | null;
        authorLogin?: string | null;
        createdAt?: string;
        updatedAt?: string;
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
      entries: RepoPullRequestChangeEntry[];
    }
  | { ok: false; error: string; code?: string };

export type RepoPullRequestCommitListPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      github: { owner: string; repo: string };
      pullNumber: number;
      commits: RepoCommitSummary[];
    }
  | { ok: false; error: string; code?: string };

export type RepoPullRequestCommitChangesPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      github: { owner: string; repo: string };
      commit: RepoCommitSummary & {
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
      entries: RepoCommitChangeEntry[];
    }
  | { ok: false; error: string; code?: string };

export type RepoPullRequestState = 'open' | 'merged' | 'closed' | string;
export type RepoPullRequestMergeMethod = 'merge' | 'squash' | 'rebase';

export type RepoPullRequestSummary = GithubPullRequestSummaryPayload;

export type RepoPullRequestsPayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      state: 'open' | 'closed' | 'all';
      github: { owner: string; repo: string };
      count: number;
      pullRequests: RepoPullRequestSummary[];
    }
  | { ok: false; error: string; code?: string };

export type RepoPullRequestMergePayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      github: { owner: string; repo: string };
      number: number;
      merged: boolean;
      message: string;
      sha: string | null;
      method: RepoPullRequestMergeMethod;
    }
  | { ok: false; error: string; code?: string };

export type RepoPullRequestClosePayload =
  | {
      ok: true;
      id: string;
      name: string;
      repoRoot: string;
      github: { owner: string; repo: string };
      number: number;
      state: RepoPullRequestState;
      title: string;
      htmlUrl: string | null;
    }
  | { ok: false; error: string; code?: string };

export type TranscriptItem = {
  turn: number;
  at: string;
  promptAt?: string;
  /** Identity and start of the shared run, including accepted ASAP messages. */
  runId?: string;
  runStartedAt?: string;
  startedAt?: string;
  completedAt?: string;
  id?: string;
  prompt: string;
  model?: string;
  reasoning?: string;
  activity?: AgentRunActivity;
  activitySummary?: {
    available: true;
    version: 1;
    source: AgentRunActivity['source'];
    updatedAt: string;
    messageCount: number;
    toolCallCount: number;
    truncated?: boolean;
  };
  attachments?: ChatImageAttachmentRef[];
  inheritedFromClone?: boolean;
  session: string;
  logPath: string;
  ok: boolean;
  silentCompletion?: boolean;
  error?: string;
  output: string;
  userOnly?: boolean;
  deliveryMode?: 'queue' | 'asap';
  agentPlan?: AgentPlan;
  skillsUsed?: AgentSkillUse[];
  fileChanges?: AgentRunFileChanges;
  dockerSnapshot?: {
    id: string;
    status: 'creating' | 'ready' | 'failed' | 'restoring';
    createdAt: string;
    readyAt?: string;
    restoredAt?: string;
    error?: string;
    sizeBytes?: number;
  };
};

export type ChatImageAttachmentRef = {
  name: string;
  mime: string;
  size: number;
  fileName?: string;
  path?: string;
  relativePath?: string;
  previewDataUrl?: string;
};

export type PendingPrompt = {
  id: string;
  at: string;
  prompt: string;
  attachments?: ChatImageAttachmentRef[];
  attachmentPayloads?: Array<
    { name: string; mime: string; size: number } & (
      | { dataBase64: string; uploadId?: undefined }
      | { uploadId: string; dataBase64?: undefined }
    )
  >;
  deliveryMode?: 'queue' | 'asap';
  queueInterruption?: PromptQueueInterruption;
  action?: ChatQueueAction;
  // `queued` is waiting for earlier work or for a provisioning drone to become ready.
  state: PendingPromptState;
  executionState?: 'queued' | 'running';
  error?: string;
  observability?: {
    state: 'status-unavailable';
    message: string;
    lastCheckedAt: string;
    lastError?: string;
  };
  activity?: AgentRunActivity;
  agentPlan?: AgentPlan;
  approvals?: import('@drone/assistant-chat').CodexPendingApproval[];
  fileChanges?: AgentRunFileChanges;
  /** Identity and start of the shared run, including accepted ASAP messages. */
  runId?: string;
  runStartedAt?: string;
  startedAt?: string;
  updatedAt?: string;
};

export type CustomAgentProfile = { id: string; label: string; command: string };
