import type {
  ChangeRequestCheckoutRef,
  ChangeRequestLanding,
  ChangeRequestLocation,
  ChangeRequestRevisionView,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

export function changeRequestStatusLabel(request: ChangeRequestView): string {
  if (request.status !== 'open') return request.status;
  if (request.conflicted) return 'conflicted';
  if (request.stale) return 'out of date';
  return 'open';
}

export function changeRequestStatusClasses(request: ChangeRequestView): string {
  const status = changeRequestStatusLabel(request);
  if (status === 'merged')
    return 'border-[var(--green-border)] bg-[var(--green-subtle)] text-[var(--green)]';
  if (status === 'conflicted')
    return 'border-[var(--red-border)] bg-[var(--red-subtle)] text-[var(--red)]';
  if (status === 'out of date')
    return 'border-[var(--yellow-border)] bg-[var(--yellow-subtle)] text-[var(--yellow)]';
  return 'border-[var(--accent-muted)] bg-[var(--accent-subtle)] text-[var(--accent)]';
}

export function shortChangeRequestSha(value: string | null): string {
  return value ? value.slice(0, 8) : '—';
}

export function relativeChangeRequestTime(value: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return value;
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function checkoutRefId(checkout: ChangeRequestCheckoutRef): string {
  return checkout.runtime === 'host' ? `host:${checkout.path}` : `drone:${checkout.droneId}:${checkout.path}`;
}

/**
 * Short name of a checkout: the drone, or "host", plus the worktree folder when it isn't the main checkout.
 * Drones are known by id; `droneNames` gives the ones whose names the caller knows.
 */
export function checkoutShortLabel(
  checkout: ChangeRequestCheckoutRef,
  repoRoot?: string,
  droneNames?: Readonly<Record<string, string>>,
): string {
  const parts = checkout.path.split('/').filter(Boolean);
  const folder = parts[parts.length - 1] ?? checkout.path;
  if (checkout.runtime === 'host') return checkout.path === repoRoot ? 'host' : `host:${folder}`;
  const drone = droneNames?.[checkout.droneId] || checkout.droneId;
  return folder === 'repo' ? drone : `${drone}:${folder}`;
}

/** A checkout in words, for list rows: "the host checkout", "host worktree cr-test", "author2 worktree fix". */
export function checkoutPlainLabel(
  checkout: ChangeRequestCheckoutRef,
  repoRoot?: string,
  droneNames?: Readonly<Record<string, string>>,
): string {
  const parts = checkout.path.split('/').filter(Boolean);
  const folder = parts[parts.length - 1] ?? checkout.path;
  if (checkout.runtime === 'host') return checkout.path === repoRoot ? 'the host checkout' : `host worktree ${folder}`;
  const drone = droneNames?.[checkout.droneId] || checkout.droneId;
  return folder === 'repo' ? drone : `${drone} worktree ${folder}`;
}

/** The request's own drone by name, for checkout labels. */
export function requestDroneNames(request: Pick<ChangeRequestView, 'droneId' | 'droneName'>): Record<string, string> {
  return request.droneId && request.droneName ? { [request.droneId]: request.droneName } : {};
}

export function locationLabel(
  location: ChangeRequestLocation,
  repoRoot?: string,
  droneNames?: Readonly<Record<string, string>>,
): string {
  return location.kind === 'origin' ? 'origin' : checkoutShortLabel(location.checkout, repoRoot, droneNames);
}

export function branchAtLocation(
  branch: string,
  location: ChangeRequestLocation,
  repoRoot?: string,
  droneNames?: Readonly<Record<string, string>>,
): string {
  return `${branch} @ ${locationLabel(location, repoRoot, droneNames)}`;
}

/** "branch @ checkout → branch @ location" for list rows and headers. */
export function changeRequestRouteLabel(request: ChangeRequestView): string {
  const names = requestDroneNames(request);
  const destination = branchAtLocation(request.destination.branch, request.destination.location, request.repoRoot, names);
  if (!request.source) return `→ ${destination}`;
  return `${request.source.branch} @ ${checkoutShortLabel(request.source.checkout, request.repoRoot, names)} → ${destination}`;
}

export function landingSummary(landing: ChangeRequestLanding, repoRoot?: string): string {
  const where = branchAtLocation(landing.branch, landing.location, repoRoot);
  if (landing.detail.outside === 'detected') return `Found the change in ${where}, landed outside DroneHub`;
  if (landing.detail.outside === 'marked') return `Marked as merged into ${where}`;
  const verb =
    landing.method === 'merge'
      ? 'Merged into'
      : landing.method === 'commit'
        ? 'Committed to'
        : landing.method === 'stage'
          ? 'Staged in'
          : landing.completesRequest
            ? 'Merged on GitHub into'
            : 'Published a pull request for';
  const status = landing.status === 'failed' ? ' (failed)' : landing.status === 'prepared' ? ' (in progress)' : '';
  return `${verb} ${where}${status}`;
}

/** Why a revision exists, for the ones a person didn't create directly. */
export function revisionOriginLabel(origin: ChangeRequestRevisionView['origin']): string | null {
  if (origin.kind === 'stacked_landing') return `Added after #${origin.request}, stacked on this request, landed into its source branch.`;
  if (origin.kind === 'restacked') return `Moved onto the destination of #${origin.onto} after it landed.`;
  if (origin.kind === 'retarget') return `Retargeted from revision ${origin.fromRevision}.`;
  if (origin.kind === 'review') return 'Published from a review workspace.';
  return null;
}
