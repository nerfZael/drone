export type ChangeRequestStatus = 'open' | 'merged' | 'closed';

export type ChangeRequestActor = {
  kind: 'user' | 'chat' | 'system';
  id: string | null;
  label: string;
};

/**
 * A Git checkout DroneHub can run Git in: the host main checkout, a host
 * worktree, or a checkout or worktree inside a drone container. Its id is
 * derived (`host:<path>` or `drone:<droneId>:<path>`), never registered.
 */
export type ChangeRequestCheckoutRef =
  | { runtime: 'host'; path: string }
  | { runtime: 'container'; droneId: string; path: string };

/** Where a branch lives: the repository's origin remote, or a checkout. */
export type ChangeRequestLocation =
  | { kind: 'origin' }
  | { kind: 'checkout'; checkout: ChangeRequestCheckoutRef };

export type ChangeRequestSource = {
  checkout: ChangeRequestCheckoutRef;
  branch: string;
};

export type ChangeRequestDestination = {
  location: ChangeRequestLocation;
  branch: string;
  /** Set when the destination branch does not exist yet: it is created from this branch at landing. */
  createFrom: string | null;
};

export type ChangeRequestGithubMirrorState = 'open' | 'closed' | 'merged';

export type ChangeRequestGithubMirrorRecord = {
  owner: string;
  repo: string;
  pullNumber: number;
  htmlUrl: string;
  headBranch: string;
  headSha: string;
  baseBranch: string;
  state: ChangeRequestGithubMirrorState;
  autoUpdate: boolean;
  branchOwnedByDroneHub: boolean;
  syncedRevision: number;
  syncedNativeUpdatedAt: string;
  mergeCommitSha: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChangeRequestGithubMirrorView = ChangeRequestGithubMirrorRecord & {
  outOfDate: boolean;
};

export type ChangeRequestRecord = {
  id: string;
  number: number;
  stateVersion: number;
  status: ChangeRequestStatus;
  repositoryId: string;
  /** Canonical host path of the repository's main checkout. */
  repoRoot: string;
  /** Provenance: the drone and chat that created the request, when a chat did. */
  droneId: string | null;
  droneName: string;
  chatId: string | null;
  chatName: string;
  /** Null for requests without a refreshable source, such as reverts. */
  source: ChangeRequestSource | null;
  destination: ChangeRequestDestination;
  /** Same as destination.branch; kept flat for list views and events. */
  destinationBranch: string;
  revision: number;
  title: string;
  description: string;
  createdBy: ChangeRequestActor;
  mergedBy: ChangeRequestActor | null;
  mergeCommitSha: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  githubMirror: ChangeRequestGithubMirrorRecord | null;
};

export type ChangeRequestSourceCommit = {
  sha: string;
  parentShas: string[];
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  subject: string;
};

/** Where an immutable revision came from. */
export type ChangeRequestRevisionOrigin =
  | { kind: 'checkout'; checkout: ChangeRequestCheckoutRef; branch: string }
  | { kind: 'review'; workspaceId: string }
  | { kind: 'revert'; revertsRequest: number }
  | { kind: 'retarget'; fromRevision: number }
  /** The source branch moved because the Hub landed a change request stacked on this one. */
  | { kind: 'stacked_landing'; request: number }
  /** Moved onto the destination of the change request it was stacked on, after that one landed. */
  | { kind: 'restacked'; onto: number };

/**
 * One immutable proposal published to a change request. Revisions are review
 * checkpoints; a revision may contain any number of source commits.
 */
export type ChangeRequestRevision = {
  number: number;
  origin: ChangeRequestRevisionOrigin;
  sourceHeadSha: string;
  destinationBranch: string;
  /** Destination tip when the revision was captured. */
  destinationSha: string;
  /** Merge base of the source and the destination; the snapshot's parent. */
  baseSha: string;
  /** Commit whose tree is the proposed source tree and whose parent is baseSha. */
  snapshotSha: string;
  createdBy: ChangeRequestActor;
  createdAt: string;
};

export type ChangeRequestRevisionView = ChangeRequestRevision & {
  commits: ChangeRequestSourceCommit[];
};

/**
 * "Follow branch": while on, the Hub adds new commits on the source branch as a revision once the
 * branch has been quiet for a moment. It pauses itself, with the reason, when it can't.
 */
export type ChangeRequestFollowSource = {
  enabled: boolean;
  pausedReason: string | null;
};

/**
 * Something done to a change request that leaves no revision, landing or comment behind: an edit
 * of its title, description or destination, or closing it. Revisions, landings and comments are
 * their own records.
 */
export type ChangeRequestActivity = {
  id: string;
  requestNumber: number;
  kind: 'edited' | 'closed';
  /** Who did it; null when the caller didn't say. */
  actor: ChangeRequestActor | null;
  /** For edits, what changed. Destinations read as "branch @ location". */
  changes: {
    title?: { from: string; to: string };
    description?: boolean;
    destination?: { from: string; to: string };
    /** Follow branch was turned on or off. */
    followSource?: boolean;
  };
  createdAt: string;
};

export type ChangeRequestLandingMethod = 'merge' | 'commit' | 'stage' | 'publish';
export type ChangeRequestLandingStatus = 'prepared' | 'done' | 'failed';

/** One way changes left a change request: a merge, a local commit, a staging, or a PR. */
export type ChangeRequestLanding = {
  id: string;
  requestNumber: number;
  revision: number;
  method: ChangeRequestLandingMethod;
  location: ChangeRequestLocation;
  branch: string;
  beforeSha: string | null;
  afterSha: string | null;
  candidateTreeSha: string | null;
  status: ChangeRequestLandingStatus;
  completesRequest: boolean;
  actor: ChangeRequestActor;
  message: string | null;
  error: string | null;
  /**
   * Staged or changed paths, or the PR URL for a publish. outside: the change reached the destination
   * without DroneHub; detected when the Hub saw it there, marked when someone said so.
   */
  detail: { stagedFiles?: string[]; changedFiles?: string[]; url?: string; outside?: 'detected' | 'marked' };
  createdAt: string;
  updatedAt: string;
};

export type ChangeRequestLandingOption = {
  method: ChangeRequestLandingMethod;
  allowed: boolean;
  /** Why the option is unavailable, in words a person can act on. */
  reason: string | null;
};

export type ChangeRequestAssessment = {
  stale: boolean;
  conflicted: boolean;
  destinationExists: boolean;
  destinationSha: string | null;
  /** When the destination tip was last read from its location; null when never. */
  destinationAsOf: string | null;
  conflictFiles: string[];
};

export type ChangeRequestLineStats = {
  files: number;
  additions: number;
  modifications: number;
  deletions: number;
  total: number;
};

export type ChangeRequestView = Omit<ChangeRequestRecord, 'id' | 'githubMirror'> &
  ChangeRequestAssessment & {
    /** Current revision's merge base, snapshot and source head. */
    baseSha: string | null;
    snapshotSha: string | null;
    sourceHeadSha: string | null;
    githubMirror: ChangeRequestGithubMirrorView | null;
    lineStats?: ChangeRequestLineStats | null;
    landingOptions: ChangeRequestLandingOption[];
    landings: ChangeRequestLanding[];
    /** Comment threads that are not resolved. */
    openThreadCount: number;
    /** Every comment, including replies; changes whenever a comment is added or deleted. */
    commentCount: number;
    /** When a thread last got a comment, edit, delete, resolve or reopen; null without threads. */
    commentsUpdatedAt: string | null;
    /**
     * The open change request this one is stacked on: its destination is that
     * request's source branch. Null when it isn't stacked.
     */
    stackedOn: number | null;
    /** Open change requests stacked on this one, lowest number first. */
    stackedBelow: number[];
    /** Set when the request this one was stacked on was closed without landing. */
    stackedOnClosed: number | null;
    /** The source branch has commits the current revision doesn't include. */
    sourceAhead: boolean;
    /** Those commits, oldest first (at most 50). */
    sourceNewCommits: ChangeRequestSourceCommit[];
    /** When the source branch was last read, and whether this view read it just now. */
    sourceTipAsOf: string | null;
    sourceTipFresh: boolean;
    /** Whether new commits on the source branch become revisions by themselves. */
    followSource: ChangeRequestFollowSource;
    /** What landing this request will also do, such as moving stacked requests. */
    landingNotes: string[];
  };

export type ChangeRequestFileChange = {
  path: string;
  originalPath: string | null;
  statusChar: string;
  statusType: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'type-changed' | 'unknown';
  additions: number;
  deletions: number;
  changes: number;
};

export type ChangeRequestChanges = {
  request: ChangeRequestView;
  revision: ChangeRequestRevisionView;
  counts: {
    changed: number;
    additions: number;
    deletions: number;
    modified: number;
  };
  entries: ChangeRequestFileChange[];
};

/** A checkout of a repository, as `list_repository_checkouts` and the UI pickers show it. */
export type ChangeRequestCheckoutView = {
  id: string;
  checkout: ChangeRequestCheckoutRef;
  label: string;
  droneId: string | null;
  droneName: string | null;
  available: boolean;
  branch: string | null;
  headSha: string | null;
  clean: boolean | null;
  isMainCheckout: boolean;
};

export type ChangeRequestGate =
  | { state: 'no-origin' }
  | { state: 'verified' }
  | { state: 'risk-accepted' }
  | { state: 'closed'; reasons: string[] };

export type ChangeRequestPolicyView = {
  repositoryId: string;
  repoRoot: string;
  protectedOriginBranches: string[];
  /** Direct merge to unprotected origin branches is possible right now. */
  directMergeAllowed: boolean;
  gate: ChangeRequestGate;
  acceptRisk: boolean;
  deployKey: { publicKey: string; createdAt: string } | null;
  githubRepository: { owner: string; repo: string } | null;
};

export type ChangeRequestCreateInput = {
  droneRef: string;
  chatName?: string;
  chatId?: string | null;
  title: string;
  description?: string;
  /** Checkout id; defaults to the chat's current worktree or the drone's checkout. */
  source?: string;
  destinationBranch?: string;
  /** 'origin' or a checkout id. */
  destinationLocation?: string;
  createFrom?: string;
  actor: ChangeRequestActor;
};

export type ChangeRequestUpdateInput = {
  title?: string;
  description?: string;
  destinationBranch?: string;
  destinationLocation?: string;
  createFrom?: string | null;
  refreshSnapshot?: boolean;
  actor?: ChangeRequestActor;
};

/** Where a comment thread is attached, as written on its revision. */
export type ChangeRequestCommentAnchor =
  | { kind: 'request' }
  | { kind: 'file'; path: string }
  | {
      kind: 'lines';
      path: string;
      /** 'new' = lines of the proposed file; 'old' = lines of the file before the change. */
      side: 'new' | 'old';
      startLine: number;
      endLine: number;
      /** The commented lines as they were, shown once the thread is outdated. */
      excerpt: string;
    };

export type ChangeRequestComment = {
  id: string;
  threadId: string;
  /** Set on replies: the comment this one answers. */
  replyTo: string | null;
  body: string;
  author: ChangeRequestActor;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  /** How many earlier versions an edit kept; list them with the comment's versions route. */
  editCount?: number;
};

/** One version of an edited comment, oldest first; the last is the current text. */
export type ChangeRequestCommentVersion = {
  body: string;
  /** When this text was written: the comment's creation, or the edit that wrote it. */
  writtenAt: string;
  /** When an edit replaced it; null for the current text. */
  replacedAt: string | null;
};

export type ChangeRequestThreadView = {
  threadId: string;
  requestNumber: number;
  /** The revision the thread was started on. */
  revision: number;
  anchor: ChangeRequestCommentAnchor;
  /**
   * Where the anchor is on the revision being viewed. Line threads move with
   * unchanged lines; a thread whose lines (or file) changed is outdated.
   */
  position:
    | { status: 'current'; startLine?: number; endLine?: number }
    | { status: 'outdated'; reason: 'lines_changed' | 'file_removed' };
  resolved: boolean;
  resolvedBy: ChangeRequestActor | null;
  resolvedAt: string | null;
  comments: ChangeRequestComment[];
  createdAt: string;
  updatedAt: string;
};

export type ChangeRequestCommentInput = {
  body: string;
  path?: string;
  side?: 'new' | 'old';
  startLine?: number;
  endLine?: number;
  /** The revision the anchor refers to; defaults to the current revision. */
  revision?: number;
  /** A comment or thread id: adds a reply to that thread instead of a new thread. */
  replyTo?: string;
};
