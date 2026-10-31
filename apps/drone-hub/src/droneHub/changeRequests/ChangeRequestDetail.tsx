import React from 'react';
import type {
  ChangeRequestChanges,
  ChangeRequestCheckoutView,
  ChangeRequestRevisionView,
  ChangeRequestThreadView,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import {
  UiPanel,
  UiPanelStatusStrip,
  UiTabs,
  UiToolbarButton,
  UiToolbarIconButton,
} from '../../ui/components';
import type { RepoBranchesPayload, RepoPullRequestChangesPayload } from '../types';
import {
  DroneChangesDock,
  ExternalLinkIcon,
  type DroneChangesReviewOverride,
} from '../changes/DroneChangesDock';
import { requestJson } from '../http';
import { RequestOverview } from '../requests/RequestOverview';
import { InlineMarkdown } from '../requests/request-text';
import { ChangeRequestAgentsSection } from './ChangeRequestAgentsSection';
import { ChangeRequestGithubMirrorPanel } from './ChangeRequestGithubMirrorPanel';
import { ChangeRequestLandPanel } from './ChangeRequestLandPanel';
import { requestOpenChangeRequest } from './change-request-navigation';
import { CommentComposer, CommentThread, useChangeRequestThreads } from './ChangeRequestComments';
import type { DiffComments, DiffCommentSide } from '../changes/DiffBlock';
import {
  addChangeRequestComment,
  changeRequestImageResolver,
  closeChangeRequest,
  getRepositoryChangeRequestByNumber,
  listRepositoryCheckouts,
  loadChangeRequestChanges,
  loadChangeRequestDiff,
  loadChangeRequestRevisions,
  revertChangeRequest,
  updateChangeRequest,
} from './change-request-api';
import {
  readPullRequestMergeMethod,
  writePullRequestMergeMethod,
} from '../pullRequests/pull-request-preferences';
import {
  branchAtLocation,
  changeRequestRouteLabel,
  changeRequestStatusClasses,
  changeRequestStatusLabel,
  checkoutRefId,
  checkoutShortLabel,
  requestDroneNames,
  landingSummary,
  revisionOriginLabel,
  relativeChangeRequestTime,
  shortChangeRequestSha,
} from './change-request-presentation';

type ChangesPayload = Pick<ChangeRequestChanges, 'counts' | 'entries' | 'revision'> & { ok: true };
type ReviewPayload = Extract<RepoPullRequestChangesPayload, { ok: true }>;

export function ChangeRequestDetail({
  request,
  droneId,
  showChatName,
  repoAttached,
  repoPath,
  disabled,
  onBack,
  onChange,
  onRevealFileInFiles,
  onOpenFileInEditor,
  onOpenRequest,
}: {
  request: ChangeRequestView;
  droneId: string;
  showChatName: boolean;
  repoAttached: boolean;
  repoPath: string;
  disabled: boolean;
  onBack: () => void;
  onChange: (request: ChangeRequestView) => void;
  onRevealFileInFiles: (repoRelativePath: string) => void;
  onOpenFileInEditor: (repoRelativePath: string) => void;
  /** Opens another request, such as a newly created revert. */
  onOpenRequest?: (request: ChangeRequestView) => void;
}) {
  const confirm = useAppConfirmDialog();
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState(false);
  const [detailTab, setDetailTab] = React.useState<'overview' | 'files'>('overview');
  const [showMirror, setShowMirror] = React.useState(false);
  const [showLand, setShowLand] = React.useState(false);
  const [showHistory, setShowHistory] = React.useState(false);
  const [draftTitle, setDraftTitle] = React.useState(request.title);
  const [draftDescription, setDraftDescription] = React.useState(request.description);
  const [draftDestination, setDraftDestination] = React.useState(request.destinationBranch);
  const [draftLocation, setDraftLocation] = React.useState(destinationLocationId(request));
  const [draftCreateFrom, setDraftCreateFrom] = React.useState(request.destination.createFrom ?? '');
  const [checkouts, setCheckouts] = React.useState<ChangeRequestCheckoutView[]>([]);
  const [githubMergeMethod, setGithubMergeMethod] = React.useState(readPullRequestMergeMethod);
  const [changes, setChanges] = React.useState<ChangesPayload | null>(null);
  const [changesLoading, setChangesLoading] = React.useState(false);
  const [changesError, setChangesError] = React.useState<string | null>(null);
  const [revisions, setRevisions] = React.useState<ChangeRequestRevisionView[]>([]);
  const [selectedRevisionNumber, setSelectedRevisionNumber] = React.useState(request.revision);
  const [branchOptions, setBranchOptions] = React.useState<string[]>([]);
  const { threads, reload: reloadThreads } = useChangeRequestThreads(
    request.number,
    selectedRevisionNumber,
    `${request.commentCount}:${request.commentsUpdatedAt ?? ''}`,
  );
  const [commentDraft, setCommentDraft] = React.useState<{
    path: string;
    side: DiffCommentSide;
    startLine: number;
    endLine: number;
  } | null>(null);
  const [fileCommentPath, setFileCommentPath] = React.useState<string | null>(null);
  const [branchesLoading, setBranchesLoading] = React.useState(false);

  React.useEffect(() => {
    setEditing(false);
    setDetailTab('overview');
    setShowMirror(false);
    setShowLand(false);
    setShowHistory(false);
    setError(null);
    setNotice(null);
    setDraftTitle(request.title);
    setDraftDescription(request.description);
    setDraftDestination(request.destinationBranch);
    setDraftLocation(destinationLocationId(request));
    setDraftCreateFrom(request.destination.createFrom ?? '');
    setSelectedRevisionNumber(request.revision);
  }, [request.number]);

  // Opening a request reads its destination's latest tip once (cheap when unchanged).
  React.useEffect(() => {
    if (request.status !== 'open') return;
    let cancelled = false;
    getRepositoryChangeRequestByNumber(droneId, request.number, { refresh: true })
      .then((fresh) => {
        if (!cancelled) onChange(fresh);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // Only on open: later updates arrive through live events.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [droneId, request.number]);

  React.useEffect(() => {
    if (!editing) return;
    let cancelled = false;
    listRepositoryCheckouts(droneId)
      .then((loaded) => {
        if (!cancelled) setCheckouts(loaded);
      })
      .catch(() => {
        if (!cancelled) setCheckouts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [droneId, editing]);

  React.useEffect(() => {
    let cancelled = false;
    loadChangeRequestRevisions(request.number)
      .then((loaded) => {
        if (cancelled) return;
        setRevisions(loaded);
        setSelectedRevisionNumber((current) =>
          loaded.some((revision) => revision.number === current) ? current : request.revision,
        );
      })
      .catch(() => {
        if (!cancelled) setRevisions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [request.number, request.revision]);

  React.useEffect(() => {
    if (editing) return;
    setDraftTitle(request.title);
    setDraftDescription(request.description);
    setDraftDestination(request.destinationBranch);
    setDraftLocation(destinationLocationId(request));
    setDraftCreateFrom(request.destination.createFrom ?? '');
  }, [editing, request]);

  React.useEffect(() => {
    let cancelled = false;
    setChangesLoading(true);
    setChangesError(null);
    loadChangeRequestChanges(request.number, selectedRevisionNumber)
      .then((data) => {
        if (!cancelled) setChanges(data);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setChangesError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setChangesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [request.number, request.revision, selectedRevisionNumber]);

  React.useEffect(() => {
    const targetRepo = String(request.repoRoot || repoPath).trim();
    if (!targetRepo || !editing) return;
    let cancelled = false;
    setBranchesLoading(true);
    requestJson<RepoBranchesPayload>(
      `/api/repos/branches?repoPath=${encodeURIComponent(targetRepo)}`,
    )
      .then((payload) => {
        if (cancelled || !payload.ok) return;
        const branches = [
          payload.hostBranch,
          ...payload.remoteBranches.map((entry) => entry.branch),
        ]
          .map((value) => String(value ?? '').trim())
          .filter(Boolean);
        setBranchOptions(Array.from(new Set(branches)).sort((a, b) => a.localeCompare(b)));
      })
      .catch(() => {
        if (!cancelled) setBranchOptions([]);
      })
      .finally(() => {
        if (!cancelled) setBranchesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editing, repoPath, request.repoRoot]);

  const mutate = React.useCallback(
    async (action: string, operation: () => Promise<ChangeRequestView>) => {
      setBusy(action);
      setError(null);
      setNotice(null);
      try {
        const updated = await operation();
        onChange(updated);
        return updated;
      } catch (cause: unknown) {
        setError(errorMessage(cause));
        return null;
      } finally {
        setBusy(null);
      }
    },
    [onChange],
  );

  const isOpen = request.status === 'open';
  const actionDisabled = disabled || busy !== null;
  const selectedRevision =
    revisions.find((revision) => revision.number === selectedRevisionNumber) ??
    changes?.revision ??
    null;

  const saveDetails = React.useCallback(async () => {
    if (!draftTitle.trim() || !draftDestination.trim()) return;
    const updated = await mutate('save', () =>
      updateChangeRequest(request.number, {
        title: draftTitle.trim(),
        description: draftDescription,
        destinationBranch: draftDestination.trim(),
        destinationLocation: draftLocation,
        createFrom: draftCreateFrom.trim() || null,
        refreshSnapshot: false,
      }),
    );
    if (updated) setEditing(false);
  }, [
    draftCreateFrom,
    draftDescription,
    draftDestination,
    draftLocation,
    draftTitle,
    mutate,
    request.number,
  ]);

  const reviewPayload = React.useMemo<ReviewPayload | null>(() => {
    if (!changes) return null;
    const fallbackStats = request.lineStats;
    const selectedRevision = changes.revision;
    return {
      ok: true,
      id: droneId,
      name: request.droneName,
      repoRoot: request.repoRoot,
      reviewScopeId: `change-request:${request.number}:${selectedRevision.number}`,
      github: request.githubMirror
        ? { owner: request.githubMirror.owner, repo: request.githubMirror.repo }
        : { owner: '', repo: '' },
      pullRequest: {
        number: request.number,
        title: request.title,
        state: request.status,
        htmlUrl: request.githubMirror?.htmlUrl ?? null,
        baseRefName: request.destinationBranch,
        headRefName: request.source?.branch ?? request.destinationBranch,
        baseSha: selectedRevision.baseSha,
        headSha: selectedRevision.snapshotSha,
      },
      counts: {
        changed: changes?.counts.changed ?? fallbackStats?.files ?? 0,
        additions:
          changes?.counts.additions ??
          (fallbackStats ? fallbackStats.additions + fallbackStats.modifications : 0),
        deletions:
          changes?.counts.deletions ??
          (fallbackStats ? fallbackStats.deletions + fallbackStats.modifications : 0),
      },
      entries: (changes?.entries ?? []).map((entry) => ({
        ...entry,
        patch: null,
        truncated: false,
        isBinary: false,
        reviewKey: `${entry.originalPath ?? ''}\u0000${entry.path}`,
        reviewToken: `${selectedRevision.snapshotSha}\u0000${entry.path}`,
      })),
    };
  }, [changes, droneId, request]);

  const reviewLineCounts = React.useMemo(() => {
    if (changes) return changes.counts;
    if (!request.lineStats) return null;
    return {
      changed: request.lineStats.files,
      additions: request.lineStats.additions + request.lineStats.modifications,
      deletions: request.lineStats.deletions + request.lineStats.modifications,
      modified: request.lineStats.modifications,
    };
  }, [changes, request.lineStats]);

  const loadReviewDiff = React.useCallback(
    (path: string) => loadChangeRequestDiff(request.number, path, selectedRevisionNumber),
    [request.number, selectedRevisionNumber],
  );

  const revert = React.useCallback(async () => {
    if (
      !(await confirm({
        title: 'Revert change request?',
        message: `Open a new change request that undoes #${request.number} on top of ${request.destinationBranch} as it is now? Nothing is reset; you review and land the revert like any other change request.`,
        confirmLabel: 'Open revert',
      }))
    )
      return;
    setBusy('revert');
    setError(null);
    try {
      const created = await revertChangeRequest(request.number);
      onOpenRequest?.(created);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  }, [confirm, onOpenRequest, request.destinationBranch, request.number]);

  const close = React.useCallback(async () => {
    if (
      !(await confirm({
        title: 'Close change request?',
        message: 'Close this change request without merging it?',
        confirmLabel: 'Close request',
        destructive: true,
      }))
    )
      return;
    void mutate('close', () => closeChangeRequest(request.number));
  }, [confirm, mutate, request.number]);

  const header = (
    <div className="border-b border-[var(--border-subtle)]">
      <div className="flex min-h-10 items-center gap-2 px-2 py-1.5">
        <UiToolbarIconButton
          size="xsmall"
          label="Back to change requests"
          title="Back to change requests"
          icon={<BackIcon />}
          onClick={onBack}
        />
        <button
          type="button"
          onClick={onBack}
          className="group min-w-0 flex-1 text-left"
          title="Back to change requests"
          aria-label={`Back to change requests from #${request.number}: ${request.title}`}
        >
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-[16px] font-[var(--weight-bold)] text-[var(--fg)] group-hover:text-[var(--accent)]">
              {request.title ? <InlineMarkdown text={request.title} /> : 'Untitled change request'}
            </span>
            <span className="shrink-0 font-mono text-10 font-[var(--weight-normal)] text-[var(--muted-dim)]">
              #{request.number}
            </span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          {revisions.length > 1 ? (
            <select
              aria-label="Change request revision"
              value={selectedRevisionNumber}
              onChange={(event) => setSelectedRevisionNumber(Number(event.target.value))}
              className="h-6 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-1 text-9 text-[var(--muted)] focus:border-[var(--accent-muted)] focus:outline-none"
            >
              {revisions.map((revision) => (
                <option key={revision.number} value={revision.number}>
                  Revision {revision.number}
                </option>
              ))}
            </select>
          ) : null}
          <UiToolbarButton
            size="xsmall"
            active={showHistory}
            onClick={() => setShowHistory((value) => !value)}
          >
            History
          </UiToolbarButton>
          {request.status === 'merged' ? (
            <UiToolbarButton
              size="xsmall"
              loading={busy === 'revert'}
              disabled={actionDisabled}
              onClick={() => void revert()}
            >
              Revert
            </UiToolbarButton>
          ) : null}
          {isOpen ? (
            <>
              <UiToolbarButton
                size="xsmall"
                onClick={() => setEditing((value) => !value)}
                disabled={actionDisabled}
              >
                {editing ? 'Cancel' : 'Edit'}
              </UiToolbarButton>
              <UiToolbarButton
                size="xsmall"
                tone="success"
                active={showLand}
                disabled={actionDisabled || request.conflicted}
                title={request.conflicted ? 'Resolve the conflicts first' : 'Merge, commit, stage or publish'}
                onClick={() => setShowLand((value) => !value)}
              >
                Land
              </UiToolbarButton>
              <UiToolbarButton
                size="xsmall"
                tone="danger"
                loading={busy === 'close'}
                disabled={actionDisabled}
                onClick={() => void close()}
              >
                Close
              </UiToolbarButton>
            </>
          ) : null}
          <span
            className={`inline-flex h-5 items-center rounded-full border px-1.5 text-9 font-[var(--weight-semibold)] ${changeRequestStatusClasses(request)}`}
          >
            {changeRequestStatusLabel(request)}
          </span>
          <UiToolbarIconButton
            size="xsmall"
            label="GitHub mirror options"
            title="GitHub mirror options"
            icon={<GithubIcon />}
            pressed={showMirror}
            onClick={() => setShowMirror((value) => !value)}
          />
          {request.githubMirror?.htmlUrl ? (
            <a
              href={request.githubMirror.htmlUrl}
              target="_blank"
              rel="noreferrer"
              title="Open externally"
              aria-label="Open change request externally"
              className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-medium)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
            >
              <ExternalLinkIcon />
            </a>
          ) : null}
        </div>
      </div>

      {editing ? (
        <div className="grid gap-2 border-t border-[var(--border-subtle)] px-2 py-2 md:grid-cols-2">
          <label className="min-w-0 text-9 text-[var(--muted-dim)]">
            Title
            <input
              autoFocus
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
              className="mt-1 h-8 w-full rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-2.5 text-11 text-[var(--field-fg)] focus:border-[var(--accent-muted)] focus:outline-none"
            />
          </label>
          <label className="min-w-0 text-9 text-[var(--muted-dim)]">
            Destination location
            <select
              value={draftLocation}
              onChange={(event) => setDraftLocation(event.target.value)}
              className="mt-1 h-8 w-full rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-2 text-11 text-[var(--field-fg)] focus:border-[var(--accent-muted)] focus:outline-none"
            >
              <option value="origin">origin</option>
              {checkouts.map((checkout) => (
                <option key={checkout.id} value={checkout.id}>
                  {checkout.label}
                  {checkout.available ? '' : ' (stopped)'}
                </option>
              ))}
              {draftLocation !== 'origin' && !checkouts.some((checkout) => checkout.id === draftLocation) ? (
                <option value={draftLocation}>{draftLocation}</option>
              ) : null}
            </select>
          </label>
          <DestinationBranchPicker
            value={draftDestination}
            options={draftLocation === 'origin' ? branchOptions : []}
            loading={branchesLoading}
            onChange={setDraftDestination}
          />
          <label className="min-w-0 text-9 text-[var(--muted-dim)]">
            Create from (when the branch doesn't exist yet)
            <input
              value={draftCreateFrom}
              onChange={(event) => setDraftCreateFrom(event.target.value)}
              placeholder="e.g. main"
              className="mt-1 h-8 w-full rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-2.5 font-mono text-10 text-[var(--field-fg)] focus:border-[var(--accent-muted)] focus:outline-none"
            />
          </label>
          <label className="min-w-0 text-9 text-[var(--muted-dim)] md:col-span-2">
            Description
            <textarea
              value={draftDescription}
              onChange={(event) => setDraftDescription(event.target.value)}
              rows={2}
              className="mt-1 w-full resize-y rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-2.5 py-2 text-11 text-[var(--field-fg)] focus:border-[var(--accent-muted)] focus:outline-none"
            />
          </label>
          <div className="flex justify-end gap-1 md:col-span-2">
            <UiToolbarButton size="xsmall" onClick={() => setEditing(false)}>
              Cancel
            </UiToolbarButton>
            <UiToolbarButton
              size="xsmall"
              tone="accent"
              active
              loading={busy === 'save'}
              disabled={actionDisabled || !draftTitle.trim() || !draftDestination.trim()}
              onClick={() => void saveDetails()}
            >
              Save
            </UiToolbarButton>
          </div>
        </div>
      ) : null}

      {showHistory ? (
        <div className="border-t border-[var(--border-subtle)] px-2 py-2 text-10">
          <div className="flex flex-wrap gap-1">
            {revisions.map((revision) => (
              <button
                key={revision.number}
                type="button"
                onClick={() => setSelectedRevisionNumber(revision.number)}
                className={`rounded px-2 py-1 ${
                  revision.number === selectedRevisionNumber
                    ? 'bg-[var(--accent-subtle)] text-[var(--accent)]'
                    : 'bg-[var(--surface-inset)] text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                }`}
              >
                Revision {revision.number}
              </button>
            ))}
          </div>
          {selectedRevision ? (
            <div className="mt-2">
              {revisionOriginLabel(selectedRevision.origin) ? (
                <div className="text-[var(--fg-secondary)]">{revisionOriginLabel(selectedRevision.origin)}</div>
              ) : null}
              <div className="text-[var(--muted-dim)]">
                Base{' '}
                <span className="font-mono">{shortChangeRequestSha(selectedRevision.baseSha)}</span>
                <span aria-hidden="true"> · </span>
                {selectedRevision.commits.length} source{' '}
                {selectedRevision.commits.length === 1 ? 'commit' : 'commits'}
              </div>
              {selectedRevision.commits.length ? (
                <ol className="mt-1 grid gap-1">
                  {selectedRevision.commits.map((commit) => (
                    <li key={commit.sha} className="flex min-w-0 items-baseline gap-2">
                      <span className="shrink-0 font-mono text-[var(--muted-dim)]">
                        {shortChangeRequestSha(commit.sha)}
                      </span>
                      <span
                        className="min-w-0 truncate text-[var(--fg-secondary)]"
                        title={commit.subject}
                      >
                        {commit.subject}
                      </span>
                      <span className="shrink-0 text-[var(--muted-dim)]">{commit.authorName}</span>
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : (
            <div className="mt-2 text-[var(--muted-dim)]">Revision history is unavailable.</div>
          )}
        </div>
      ) : null}

      {isOpen && request.stackedOn !== null ? (
        <UiPanelStatusStrip
          tone="info"
          action={
            <UiToolbarButton
              size="xsmall"
              onClick={() => requestOpenChangeRequest({ droneId, requestNumber: request.stackedOn! })}
            >
              Open #{request.stackedOn}
            </UiToolbarButton>
          }
        >
          Stacked on #{request.stackedOn}: this shows only the changes on top of its branch. If #{request.stackedOn}{' '}
          lands first, this request moves onto its destination.
        </UiPanelStatusStrip>
      ) : null}
      {isOpen && request.stackedBelow.length > 0 ? (
        <UiPanelStatusStrip tone="info">
          {request.stackedBelow.map((number, index) => (
            <React.Fragment key={number}>
              {index > 0 ? ', ' : null}
              <button
                type="button"
                className="underline decoration-dotted underline-offset-2"
                onClick={() => requestOpenChangeRequest({ droneId, requestNumber: number })}
              >
                #{number}
              </button>
            </React.Fragment>
          ))}{' '}
          {request.stackedBelow.length === 1 ? 'builds' : 'build'} on this request. Landing{' '}
          {request.stackedBelow.length === 1 ? 'it' : 'one'} adds a revision here.
        </UiPanelStatusStrip>
      ) : null}
      {isOpen && request.stackedOnClosed !== null ? (
        <UiPanelStatusStrip tone="warning">
          #{request.stackedOnClosed}, which this request was stacked on, was closed without landing. Retarget this
          request with Edit, or land it into {request.destination.branch}.
        </UiPanelStatusStrip>
      ) : null}
      {isOpen && request.sourceAhead && request.source ? (
        <UiPanelStatusStrip
          tone="info"
          action={
            <UiToolbarButton
              size="xsmall"
              loading={busy === 'refresh-source'}
              disabled={actionDisabled}
              onClick={() =>
                void mutate('refresh-source', () => updateChangeRequest(request.number, { refreshSnapshot: true }))
              }
            >
              Refresh
            </UiToolbarButton>
          }
        >
          {request.source.branch} has new commits this request doesn't include yet.
        </UiPanelStatusStrip>
      ) : null}
      {request.conflicted ? (
        <UiPanelStatusStrip tone="danger">
          This request conflicts with{' '}
          {branchAtLocation(request.destination.branch, request.destination.location, request.repoRoot, requestDroneNames(request))}
          {request.conflictFiles.length ? `: ${request.conflictFiles.join(', ')}` : '.'}
        </UiPanelStatusStrip>
      ) : null}
      {request.lastError ? (
        <UiPanelStatusStrip tone="danger">{request.lastError}</UiPanelStatusStrip>
      ) : null}
      {error ? <UiPanelStatusStrip tone="danger">{error}</UiPanelStatusStrip> : null}
      {notice ? <UiPanelStatusStrip tone="success">{notice}</UiPanelStatusStrip> : null}
      {showLand && isOpen ? (
        <ChangeRequestLandPanel
          request={request}
          droneId={droneId}
          disabled={actionDisabled}
          onChange={onChange}
        />
      ) : null}
      {showMirror ? (
        <div className="border-t border-[var(--border-subtle)] px-2 pb-2">
          <ChangeRequestGithubMirrorPanel
            requestNumber={request.number}
            nativeStatus={request.status}
            mirror={request.githubMirror}
            disabled={actionDisabled}
            busy={busy}
            mergeMethod={githubMergeMethod}
            onMergeMethodChange={(method) => {
              setGithubMergeMethod(method);
              writePullRequestMergeMethod(method);
            }}
            mutate={mutate}
          />
        </div>
      ) : null}
    </div>
  );

  const renderTabs = React.useCallback(
    (controls: React.ReactNode = null) => (
      <div className="flex min-w-0 shrink-0 items-end overflow-x-auto border-b border-[var(--border-subtle)]">
        <UiTabs
          label="Change request sections"
          value={detailTab}
          onValueChange={setDetailTab}
          size="small"
          className="shrink-0 !border-b-0 px-2"
          options={[
            {
              value: 'overview',
              label: 'Overview',
              tabId: `change-request-${request.number}-overview-tab`,
              panelId: `change-request-${request.number}-overview-panel`,
            },
            {
              value: 'files',
              label: 'Files changed',
              badge: changes?.counts.changed ?? request.lineStats?.files ?? 0,
              tabId: `change-request-${request.number}-files-tab`,
              panelId: `change-request-${request.number}-files-panel`,
            },
          ]}
        />
        <div className="ml-auto flex h-8 shrink-0 items-center gap-1.5 pr-1.5">
          <span
            className="max-w-80 truncate px-1 font-mono text-9 text-[var(--muted-dim)]"
            title={changeRequestRouteLabel(request)}
          >
            {changeRequestRouteLabel(request)}
          </span>
          {controls}
        </div>
      </div>
    ),
    [changes?.counts.changed, detailTab, request, request.lineStats?.files, request.number],
  );

  // One object per file until threads or drafts change, so diffs don't re-render for nothing.
  const diffCommentsCache = React.useMemo(
    () => new Map<string, DiffComments>(),
    [commentDraft, fileCommentPath, request.number, selectedRevisionNumber, threads],
  );
  const diffComments = React.useCallback(
    (path: string): DiffComments => {
      const cached = diffCommentsCache.get(path);
      if (cached) return cached;
      const current = threads.filter(
        (thread) =>
          thread.anchor.kind !== 'request' && thread.anchor.path === path && thread.position.status === 'current',
      );
      const fileThreads = current.filter((thread) => thread.anchor.kind === 'file');
      const lineThreads = current.filter((thread) => thread.anchor.kind === 'lines');
      const draft = commentDraft?.path === path ? commentDraft : null;
      const built: DiffComments = {
        header: (
          <div className="grid gap-2 border-b border-[var(--border-subtle)] px-3 py-2 text-10">
            <div className="flex items-center gap-2 text-[var(--muted)]">
              <span>
                {current.length === 0
                  ? 'No comments on this file.'
                  : `${current.length} ${current.length === 1 ? 'thread' : 'threads'} on this file`}
              </span>
              <button
                type="button"
                className="ml-auto text-[var(--link)] hover:text-[var(--link-hover)]"
                onClick={() => setFileCommentPath(path)}
              >
                Comment on file
              </button>
            </div>
            {fileThreads.map((thread) => (
              <CommentThread key={thread.threadId} thread={thread} showLocation={false} onChanged={reloadThreads} />
            ))}
            {fileCommentPath === path ? (
              <CommentComposer
                autoFocus
                placeholder={`Comment on ${path}`}
                onCancel={() => setFileCommentPath(null)}
                onSubmit={async (body) => {
                  await addChangeRequestComment(request.number, { body, path, revision: selectedRevisionNumber });
                  setFileCommentPath(null);
                  reloadThreads();
                }}
              />
            ) : null}
          </div>
        ),
        threads: lineThreads.map((thread) => {
          const anchor = thread.anchor as Extract<ChangeRequestThreadView['anchor'], { kind: 'lines' }>;
          const endLine =
            thread.position.status === 'current' && thread.position.endLine ? thread.position.endLine : anchor.endLine;
          return {
            key: thread.threadId,
            side: anchor.side,
            endLine,
            node: <CommentThread thread={thread} showLocation={false} onChanged={reloadThreads} />,
          };
        }),
        draft,
        renderDraft: () =>
          draft ? (
            <CommentComposer
              autoFocus
              placeholder={`Comment on ${draft.side === 'old' ? 'old ' : ''}line${
                draft.startLine === draft.endLine ? ` ${draft.startLine}` : `s ${draft.startLine}-${draft.endLine}`
              }`}
              onCancel={() => setCommentDraft(null)}
              onSubmit={async (body) => {
                await addChangeRequestComment(request.number, {
                  body,
                  path: draft.path,
                  side: draft.side,
                  startLine: draft.startLine,
                  endLine: draft.endLine,
                  revision: selectedRevisionNumber,
                });
                setCommentDraft(null);
                reloadThreads();
              }}
            />
          ) : null,
        onStartComment: ({ side, line, extend }) =>
          setCommentDraft((current) =>
            extend && current && current.path === path && current.side === side
              ? {
                  ...current,
                  startLine: Math.min(current.startLine, line),
                  endLine: Math.max(current.endLine, line),
                }
              : { path, side, startLine: line, endLine: line },
          ),
      };
      diffCommentsCache.set(path, built);
      return built;
    },
    [commentDraft, diffCommentsCache, fileCommentPath, reloadThreads, request.number, selectedRevisionNumber, threads],
  );

  const reviewOverride = React.useMemo<DroneChangesReviewOverride>(
    () => ({
      kind: 'change-request',
      number: request.number,
      revisionKey: `${selectedRevisionNumber}:${changes?.revision.snapshotSha ?? request.snapshotSha ?? request.sourceHeadSha}`,
      payload: reviewPayload,
      lineCounts: reviewLineCounts,
      loading: changesLoading,
      error: changesError,
      renderHeader: (controls) => (
        <>
          {header}
          {renderTabs(controls)}
        </>
      ),
      loadingLabel: 'Loading change request…',
      loadDiff: loadReviewDiff,
      diffComments,
      openThreadCount: (path: string) =>
        threads.filter(
          (thread) =>
            !thread.resolved &&
            thread.position.status === 'current' &&
            thread.anchor.kind !== 'request' &&
            thread.anchor.path === path,
        ).length,
    }),
    [
      threads,
      diffComments,
      changes?.revision.snapshotSha,
      changesError,
      changesLoading,
      header,
      loadReviewDiff,
      renderTabs,
      request.number,
      request.snapshotSha,
      request.sourceHeadSha,
      reviewLineCounts,
      reviewPayload,
      selectedRevisionNumber,
    ],
  );

  if (detailTab === 'overview') {
    return (
      <UiPanel flush surface="alternate" className="h-full w-full">
        {header}
        {renderTabs()}
        <ChangeRequestOverview
          request={request}
          showChatName={showChatName}
          threads={threads}
          revision={selectedRevisionNumber}
          onThreadsChanged={reloadThreads}
          onOpenFiles={() => setDetailTab('files')}
        />
      </UiPanel>
    );
  }

  return (
    <div
      id={`change-request-${request.number}-files-panel`}
      role="tabpanel"
      aria-labelledby={`change-request-${request.number}-files-tab`}
      className="h-full w-full"
    >
      <DroneChangesDock
        droneId={droneId}
        repoAttached={repoAttached}
        repoPath={repoPath}
        fixedContextMode="pull-request"
        reviewOverride={reviewOverride}
        disabled={disabled}
        onRevealFileInFiles={onRevealFileInFiles}
        onOpenFileInEditor={onOpenFileInEditor}
      />
    </div>
  );
}

function ChangeRequestOverview({
  request,
  showChatName,
  threads,
  revision,
  onThreadsChanged,
  onOpenFiles,
}: {
  request: ChangeRequestView;
  showChatName: boolean;
  threads: ChangeRequestThreadView[];
  revision: number;
  onThreadsChanged: () => void;
  onOpenFiles: () => void;
}) {
  const resolveImageSrc = React.useMemo(
    () => changeRequestImageResolver(request.number, revision),
    [request.number, revision],
  );
  // Threads and landings in one conversation, oldest first.
  const items = [
    ...threads.map((thread) => ({ at: thread.createdAt, thread, landing: null })),
    ...request.landings.map((landing) => ({ at: landing.createdAt, thread: null, landing })),
  ].sort((left, right) => left.at.localeCompare(right.at));
  return (
    <RequestOverview
      id={`change-request-${request.number}-overview-panel`}
      labelledBy={`change-request-${request.number}-overview-tab`}
      description={request.description}
      resolveImageSrc={resolveImageSrc}
      facts={[
        { label: 'Created by', value: request.droneName },
        ...(showChatName ? [{ label: 'Chat', value: request.chatName }] : []),
        {
          label: 'Source',
          value: request.source
            ? `${request.source.branch} @ ${checkoutShortLabel(request.source.checkout, request.repoRoot, requestDroneNames(request))}`
            : 'None (revert)',
          mono: true,
        },
        {
          label: 'Destination',
          value: `${branchAtLocation(request.destination.branch, request.destination.location, request.repoRoot, requestDroneNames(request))}${
            request.destination.createFrom && !request.destinationExists
              ? ` (new, from ${request.destination.createFrom})`
              : ''
          }`,
          mono: true,
        },
        ...(request.status === 'open'
          ? [
              {
                label: 'Destination as of',
                value: request.destinationAsOf ? relativeChangeRequestTime(request.destinationAsOf) : 'never read',
              },
            ]
          : []),
        { label: 'Revision', value: String(request.revision) },
        { label: 'Created', value: formatDetailTime(request.createdAt) },
        { label: 'Updated', value: formatDetailTime(request.updatedAt) },
      ]}
    >
      <ChangeRequestAgentsSection request={request} />
      <section className="mt-6">
        <h3 className="text-10 font-[var(--weight-semibold)] text-[var(--muted)]">
          Conversation
          {request.openThreadCount > 0 ? ` · ${request.openThreadCount} open` : ''}
        </h3>
        <ol className="mt-2 grid gap-2 text-10">
          {items.map(({ thread, landing }) =>
            thread ? (
              <li key={thread.threadId}>
                <CommentThread thread={thread} showLocation onChanged={onThreadsChanged} onOpenLocation={onOpenFiles} />
              </li>
            ) : landing ? (
              <li key={landing.id} className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 text-[var(--muted-dim)]">{formatDetailTime(landing.createdAt)}</span>
                <span className="min-w-0 text-[var(--fg-secondary)]">
                  {landingSummary(landing, request.repoRoot)}
                  {landing.afterSha && landing.method !== 'publish' ? (
                    <span className="ml-1 font-mono text-[var(--muted-dim)]">
                      {shortChangeRequestSha(landing.afterSha)}
                    </span>
                  ) : null}
                  {landing.detail.url ? (
                    <a href={landing.detail.url} target="_blank" rel="noreferrer" className="ml-1 text-[var(--link)]">
                      open
                    </a>
                  ) : null}
                  {landing.error ? <span className="ml-1 text-[var(--red)]">{landing.error}</span> : null}
                </span>
                <span className="ml-auto shrink-0 text-[var(--muted-dim)]">{landing.actor.label}</span>
              </li>
            ) : null,
          )}
        </ol>
        <div className="mt-3">
          <CommentComposer
            placeholder="Comment on this change request"
            onSubmit={async (body) => {
              await addChangeRequestComment(request.number, { body, revision });
              onThreadsChanged();
            }}
          />
        </div>
      </section>
    </RequestOverview>
  );
}

function destinationLocationId(request: ChangeRequestView): string {
  return request.destination.location.kind === 'origin'
    ? 'origin'
    : checkoutRefId(request.destination.location.checkout);
}

function formatDetailTime(value: string | null): string {
  if (!value) return '—';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  return new Date(timestamp).toLocaleString();
}

function DestinationBranchPicker({
  value,
  options,
  loading,
  onChange,
}: {
  value: string;
  options: string[];
  loading: boolean;
  onChange: (value: string) => void;
}) {
  const listId = React.useId();
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = React.useState(false);
  const normalized = value.trim();
  const exists = options.some((option) => option === normalized);
  const visibleOptions = React.useMemo(() => {
    const query = normalized.toLowerCase();
    return options.filter((option) => !query || option.toLowerCase().includes(query)).slice(0, 10);
  }, [normalized, options]);

  React.useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <div ref={rootRef} className="relative min-w-0 text-9 text-[var(--muted-dim)]">
      <span>Destination branch</span>
      <input
        aria-label="Destination branch"
        value={value}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false);
        }}
        placeholder={loading ? 'Loading branches…' : 'Search or create a branch'}
        className="mt-1 h-8 w-full rounded-[var(--radius-medium)] border border-[var(--field-border)] bg-[var(--field-bg)] px-2.5 font-mono text-10 text-[var(--field-fg)] focus:border-[var(--accent-muted)] focus:outline-none"
      />
      {open ? (
        <div
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 z-50 mt-1 max-h-56 overflow-auto rounded-[var(--radius-medium)] border border-[var(--border)] bg-[var(--panel-raised)] p-1 shadow-lg"
        >
          {visibleOptions.map((option) => (
            <button
              key={option}
              type="button"
              role="option"
              aria-selected={option === normalized}
              onClick={() => {
                onChange(option);
                setOpen(false);
              }}
              className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left font-mono text-10 text-[var(--fg-secondary)] hover:bg-[var(--hover)]"
            >
              <span className="truncate">{option}</span>
              {option === normalized ? (
                <span className="text-[var(--accent)]">Selected</span>
              ) : null}
            </button>
          ))}
          {normalized && !exists ? (
            <button
              type="button"
              role="option"
              aria-selected="false"
              onClick={() => setOpen(false)}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-10 text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
            >
              <span className="text-13">+</span>
              <span className="min-w-0 truncate">
                Create <span className="font-mono">{normalized}</span>
              </span>
            </button>
          ) : null}
          {!loading && visibleOptions.length === 0 && (!normalized || exists) ? (
            <div className="px-2 py-2 text-10 text-[var(--muted)]">No branches found.</div>
          ) : null}
        </div>
      ) : null}
      {normalized ? (
        <span className="mt-1 block text-9 text-[var(--muted-dim)]">
          {exists ? 'Existing branch' : 'Not an origin branch: set "Create from", or pick a checkout'}
        </span>
      ) : null}
    </div>
  );
}

function BackIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <path
        d="m9.5 3-5 5 5 5M5 8h7"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GithubIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5" aria-hidden="true">
      <path d="M8 1.3a6.7 6.7 0 0 0-2.12 13.06c.34.06.46-.15.46-.33v-1.3c-1.88.41-2.28-.8-2.28-.8-.3-.78-.75-.99-.75-.99-.62-.42.04-.41.04-.41.68.05 1.04.7 1.04.7.61 1.04 1.6.74 1.99.57.06-.44.24-.74.43-.91-1.5-.17-3.08-.75-3.08-3.35 0-.74.26-1.34.7-1.81-.07-.17-.3-.86.07-1.79 0 0 .57-.18 1.84.69A6.4 6.4 0 0 1 8 4.42c.57 0 1.13.08 1.66.23 1.28-.87 1.84-.69 1.84-.69.37.93.14 1.62.07 1.79.44.47.7 1.07.7 1.81 0 2.61-1.59 3.18-3.1 3.35.25.21.46.63.46 1.27v1.85c0 .18.12.4.47.33A6.7 6.7 0 0 0 8 1.3Z" />
    </svg>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
