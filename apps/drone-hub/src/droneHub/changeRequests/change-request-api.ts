import type {
  ChangeRequestActivity,
  ChangeRequestChanges,
  ChangeRequestCheckoutView,
  ChangeRequestCommentVersion,
  ChangeRequestLanding,
  ChangeRequestPolicyView,
  ChangeRequestRevisionView,
  ChangeRequestThreadView,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import { requestJson } from '../http';
import type { ThingHome } from '../homes/home-attachments';

const homes = new Map<number, Promise<ThingHome | null>>();
/**
 * A change request's home folder: its workspace and where it is; null once it went to the archive (a month after the
 * request ended). Asked once per request.
 */
export function loadChangeRequestHome(requestNumber: number): Promise<ThingHome | null> {
  let found = homes.get(requestNumber);
  if (!found) {
    found = requestJson<{ home: ThingHome | null }>(`/api/change-requests/${encodeURIComponent(requestNumber)}/home`).then((result) => result.home ?? null);
    found.catch(() => homes.delete(requestNumber));
    homes.set(requestNumber, found);
  }
  return found;
}
type RequestPayload = { ok: true; request: ChangeRequestView };
type ChangesPayload = Pick<ChangeRequestChanges, 'counts' | 'entries' | 'revision'> & { ok: true };
export type GithubMirrorMergeMethod = 'merge' | 'squash' | 'rebase';
export type ChangeRequestLandResult = {
  request: ChangeRequestView;
  landing: ChangeRequestLanding;
  matchesReviewedDestination?: boolean;
};

export function listRepositoryChangeRequests(droneId: string): Promise<ChangeRequestView[]> {
  return requestJson<{ ok: true; requests: ChangeRequestView[] }>(
    `/api/change-requests?droneId=${encodeURIComponent(droneId)}`,
  ).then((payload) => payload.requests);
}

/** Open requests of the drone's repository, counted without assessing them. */
export function countOpenChangeRequests(droneId: string): Promise<number> {
  return requestJson<{ ok: true; count: number }>(
    `/api/change-requests/count?droneId=${encodeURIComponent(droneId)}&status=open`,
  ).then((payload) => payload.count);
}

export function changeRequestEventsUrl(droneId: string): string {
  return `/api/change-requests/events?droneId=${encodeURIComponent(droneId)}`;
}

export function getRepositoryChangeRequestByNumber(
  droneId: string,
  requestNumber: number,
  options: { refresh?: boolean } = {},
): Promise<ChangeRequestView> {
  return requestJson<RequestPayload>(
    `${requestPath(requestNumber)}?droneId=${encodeURIComponent(droneId)}${options.refresh ? '&refresh=1' : ''}`,
  ).then((payload) => payload.request);
}

export function listRepositoryCheckouts(droneId: string): Promise<ChangeRequestCheckoutView[]> {
  return requestJson<{ ok: true; checkouts: ChangeRequestCheckoutView[] }>(
    `/api/change-requests/checkouts?droneId=${encodeURIComponent(droneId)}`,
  ).then((payload) => payload.checkouts);
}

export function createChangeRequest(input: {
  droneRef: string;
  chatName: string;
  title: string;
  description?: string;
  source?: string;
  destinationBranch?: string;
  destinationLocation?: string;
  createFrom?: string;
}): Promise<ChangeRequestView> {
  return requestMutation('/api/change-requests', 'POST', {
    ...input,
    actor: userActor(),
    // The chat it is made for hears about comments, as if it had made it.
    subscribeChat: true,
  });
}

export function loadChangeRequestRevisions(
  requestNumber: number,
): Promise<ChangeRequestRevisionView[]> {
  return requestJson<{ ok: true; revisions: ChangeRequestRevisionView[] }>(
    `${requestPath(requestNumber)}/revisions`,
  ).then((payload) => payload.revisions);
}

export function loadChangeRequestChanges(
  requestNumber: number,
  revision?: number,
): Promise<ChangesPayload> {
  const query = revision ? `?revision=${encodeURIComponent(revision)}` : '';
  return requestJson<ChangesPayload>(`${requestPath(requestNumber)}/changes${query}`);
}

export function loadChangeRequestDiff(
  requestNumber: number,
  filePath: string,
  revision?: number,
): Promise<{ diff: string; truncated: boolean }> {
  const revisionQuery = revision ? `&revision=${encodeURIComponent(revision)}` : '';
  return requestJson<{ ok: true; diff: string; truncated: boolean }>(
    `${requestPath(requestNumber)}/diff?path=${encodeURIComponent(filePath)}&contextLines=5${revisionQuery}`,
  );
}

export function refreshChangeRequestAssessment(requestNumber: number): Promise<ChangeRequestView> {
  return requestMutation(`${requestPath(requestNumber)}/refresh-assessment`, 'POST');
}

export function updateChangeRequest(
  requestNumber: number,
  input: {
    title?: string;
    description?: string;
    destinationBranch?: string;
    destinationLocation?: string;
    createFrom?: string | null;
    refreshSnapshot?: boolean;
  },
): Promise<ChangeRequestView> {
  return requestMutation(requestPath(requestNumber), 'PATCH', { ...input, actor: userActor() });
}

export function landChangeRequest(
  requestNumber: number,
  input: {
    method: 'merge' | 'commit' | 'stage';
    checkout?: string;
    branch?: string;
    message?: string;
    startDrone?: boolean;
  },
): Promise<ChangeRequestLandResult> {
  return requestJson<{ ok: true } & ChangeRequestLandResult>(`${requestPath(requestNumber)}/land`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, actor: userActor() }),
  });
}

export function listChangeRequestComments(
  requestNumber: number,
  revision?: number,
): Promise<ChangeRequestThreadView[]> {
  const query = revision ? `?revision=${encodeURIComponent(revision)}` : '';
  return requestJson<{ ok: true; threads: ChangeRequestThreadView[] }>(
    `${requestPath(requestNumber)}/comments${query}`,
  ).then((payload) => payload.threads);
}

export function addChangeRequestComment(
  requestNumber: number,
  input: {
    body: string;
    path?: string;
    side?: 'new' | 'old';
    startLine?: number;
    endLine?: number;
    revision?: number;
    replyTo?: string;
  },
): Promise<ChangeRequestThreadView> {
  return requestJson<{ ok: true; thread: ChangeRequestThreadView }>(`${requestPath(requestNumber)}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, actor: userActor() }),
  }).then((payload) => payload.thread);
}

export async function editChangeRequestComment(
  requestNumber: number,
  commentId: string,
  input: { body?: string; deleted?: boolean },
): Promise<void> {
  await requestJson(`${requestPath(requestNumber)}/comments/${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, actor: userActor() }),
  });
}

/** Every version of an edited comment, oldest first, ending with the current text. */
export function loadChangeRequestCommentVersions(
  requestNumber: number,
  commentId: string,
): Promise<ChangeRequestCommentVersion[]> {
  return requestJson<{ ok: true; versions: ChangeRequestCommentVersion[] }>(
    `${requestPath(requestNumber)}/comments/${encodeURIComponent(commentId)}/versions`,
  ).then((payload) => payload.versions);
}

export async function resolveChangeRequestThread(
  requestNumber: number,
  threadId: string,
  resolved: boolean,
): Promise<void> {
  await requestJson(`${requestPath(requestNumber)}/threads/${encodeURIComponent(threadId)}/resolve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ resolved, actor: userActor() }),
  });
}

export function revertChangeRequest(requestNumber: number): Promise<ChangeRequestView> {
  return requestMutation(`${requestPath(requestNumber)}/revert`, 'POST', { actor: userActor() });
}

/** The change reached the destination without DroneHub: complete the request as merged. */
export function markChangeRequestMerged(requestNumber: number): Promise<ChangeRequestView> {
  return requestMutation(`${requestPath(requestNumber)}/mark-merged`, 'POST', { actor: userActor() });
}

export function closeChangeRequest(requestNumber: number): Promise<ChangeRequestView> {
  return requestMutation(`${requestPath(requestNumber)}/close`, 'POST', { actor: userActor() });
}

/** Turns Follow branch on or off: new commits on the source branch become revisions by themselves. */
export function setChangeRequestFollowSource(requestNumber: number, enabled: boolean): Promise<ChangeRequestView> {
  return requestMutation(`${requestPath(requestNumber)}/follow-source`, 'PATCH', { enabled, actor: userActor() });
}

/** Edits and closes, oldest first, for the request's timeline. */
export function loadChangeRequestActivity(requestNumber: number): Promise<ChangeRequestActivity[]> {
  return requestJson<{ ok: true; activity: ChangeRequestActivity[] }>(`${requestPath(requestNumber)}/activity`).then(
    (payload) => payload.activity,
  );
}

export function getChangeRequestPolicy(repoPath: string): Promise<ChangeRequestPolicyView> {
  return requestJson<{ ok: true; policy: ChangeRequestPolicyView }>(
    `/api/change-requests/policy?repoPath=${encodeURIComponent(repoPath)}`,
  ).then((payload) => payload.policy);
}

export function updateChangeRequestPolicy(
  repoPath: string,
  input: { protectedOriginBranches?: string[]; acceptRisk?: boolean; deployKey?: 'create' | 'delete' },
): Promise<ChangeRequestPolicyView> {
  return requestJson<{ ok: true; policy: ChangeRequestPolicyView }>(
    `/api/change-requests/policy?repoPath=${encodeURIComponent(repoPath)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
  ).then((payload) => payload.policy);
}

export function publishChangeRequestMirror(
  requestNumber: number,
  input: { merge: boolean; mergeMethod: GithubMirrorMergeMethod; draft?: boolean },
): Promise<ChangeRequestView> {
  return requestMutation(`${githubPath(requestNumber)}/publish`, 'POST', { ...input, actor: userActor() });
}

export function syncChangeRequestMirror(requestNumber: number): Promise<ChangeRequestView> {
  return requestMutation(`${githubPath(requestNumber)}/sync`, 'POST');
}

export function refreshChangeRequestMirror(requestNumber: number): Promise<ChangeRequestView> {
  return requestMutation(`${githubPath(requestNumber)}/refresh`, 'POST');
}

export function setChangeRequestMirrorAutoUpdate(
  requestNumber: number,
  autoUpdate: boolean,
): Promise<ChangeRequestView> {
  return requestMutation(githubPath(requestNumber), 'PATCH', { autoUpdate });
}

export function mergeChangeRequestMirror(
  requestNumber: number,
  method: GithubMirrorMergeMethod,
): Promise<ChangeRequestView> {
  return requestMutation(`${githubPath(requestNumber)}/merge`, 'POST', { method });
}

export function closeChangeRequestMirror(requestNumber: number): Promise<ChangeRequestView> {
  return requestMutation(`${githubPath(requestNumber)}/close`, 'POST');
}

async function requestMutation(
  pathname: string,
  method: 'PATCH' | 'POST',
  body?: Record<string, unknown>,
): Promise<ChangeRequestView> {
  const payload = await requestJson<RequestPayload>(pathname, {
    method,
    ...(body
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  return payload.request;
}

function requestPath(requestNumber: number): string {
  return `/api/change-requests/${encodeURIComponent(requestNumber)}`;
}

function githubPath(requestNumber: number): string {
  return `${requestPath(requestNumber)}/github`;
}

function userActor() {
  return { kind: 'user' as const, id: null, label: 'DroneHub user' };
}

/**
 * Serves relative Markdown images and videos from a revision's files:
 * `![](docs/shot.png)` loads docs/shot.png as the revision proposes it. URLs
 * with a scheme are left alone.
 */
export function changeRequestImageResolver(requestNumber: number, revision: number): (src: string) => string | null {
  return (src) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//') || src.startsWith('#')) return null;
    let filePath = src.split(/[?#]/)[0] ?? '';
    try {
      filePath = decodeURIComponent(filePath);
    } catch {
      // Keep it as written.
    }
    filePath = filePath.replace(/^\.\//, '').replace(/^\/+/, '');
    if (!filePath) return null;
    return `/api/change-requests/${encodeURIComponent(requestNumber)}/media?revision=${encodeURIComponent(
      revision,
    )}&path=${encodeURIComponent(filePath)}`;
  };
}
