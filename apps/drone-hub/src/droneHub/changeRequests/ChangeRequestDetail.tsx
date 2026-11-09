import { LinkedFiles } from '../channels/MessageFiles';
import React from 'react';
import { MarkdownField } from '../messages/MarkdownField';
import { ThingRelated } from '../topics/ThingRelated';
import { useTopicSettingsStore } from '../topics/topics-api';
import { chooseTopicFor } from '../topics/TopicChooser';
import type {
  ChangeRequestChanges,
  ChangeRequestRevisionView,
  ChangeRequestThreadView,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import { useAppConfirmDialog } from '../../ui/AppConfirmDialog';
import {
  UiButton,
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
import { RequestDetails, RequestOverview } from '../requests/RequestOverview';
import { RequestStateIcon } from '../requests/UnifiedRequestList';
import { chatPresence } from '../app/chat-identity';
import { requestOpenDroneChat } from '../app/open-drone-chat-request';
import { InlineMarkdown } from '../requests/request-text';
import { ChangeRequestAgentsSection, useChangeRequestAgentRuns, type ChangeRequestAgentRuns } from './ChangeRequestAgentsSection';
import { ChangeRequestCheckoutPicker } from './ChangeRequestCheckoutPicker';
import { useRepositoryCheckouts } from './use-repository-checkouts';
import { ChangeRequestSourceUpdates } from './ChangeRequestSourceUpdates';
import { ChangeRequestTimeline } from './ChangeRequestTimeline';
import { ChangeRequestGithubMirrorPanel } from './ChangeRequestGithubMirrorPanel';
import { ChangeRequestLandPanel } from './ChangeRequestLandPanel';
import { requestOpenChangeRequest } from './change-request-navigation';
import { ComposerHomeContext, type ThingHome } from '../homes/home-attachments';
import { HomeExplorer } from '../homes/HomeExplorer';
import { choosePageView, HomePageFrame, openHomePageInEditor, useHomePage, usePageViewChoice } from '../homes/home-page';
import { CommentComposer, CommentThread, RequestDroneContext, useChangeRequestThreads } from './ChangeRequestComments';
import type { DiffComments, DiffCommentSide } from '../changes/DiffBlock';
import {
  addChangeRequestComment,
  changeRequestImageResolver,
  closeChangeRequest,
  getRepositoryChangeRequestByNumber,
  loadChangeRequestChanges,
  loadChangeRequestDiff,
  loadChangeRequestRevisions,
  revertChangeRequest,
  setChangeRequestFollowSource,
  updateChangeRequest,
  loadChangeRequestHome,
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
  checkoutPlainLabel,
  checkoutRefId,
  checkoutShortLabel,
  requestDroneNames,
  relativeChangeRequestTime,
} from './change-request-presentation';

type ChangesPayload = Pick<ChangeRequestChanges, 'counts' | 'entries' | 'revision'> & { ok: true };
type ReviewPayload = Extract<RepoPullRequestChangesPayload, { ok: true }>;

/** The request's home, once known: pasted and dropped files in its description and comments go there. */
function useChangeRequestHome(requestNumber: number): ThingHome | null {
  const [home, setHome] = React.useState<ThingHome | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    setHome(null);
    loadChangeRequestHome(requestNumber)
      .then((value) => {
        if (!cancelled) setHome(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [requestNumber]);
  return home;
}

export function ChangeRequestDetail(props: React.ComponentProps<typeof ChangeRequestDetailBody>) {
  const home = useChangeRequestHome(props.request.number);
  return (
    <ComposerHomeContext.Provider value={home}>
      <ChangeRequestDetailBody {...props} />
    </ComposerHomeContext.Provider>
  );
}

type DetailTab = 'page' | 'overview' | 'conversation' | 'files' | 'details';

function ChangeRequestDetailBody({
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
  const [detailTab, setDetailTab] = React.useState<DetailTab>('overview');
  const agentRuns = useChangeRequestAgentRuns(request.number, request.status);
  const activeAgentRuns = agentRuns.runs.filter((run) => run.status !== 'ended');
  const activeAgentCount = activeAgentRuns.length;
  const anyAgentFailed = activeAgentRuns.some((run) => run.status === 'failed');
  // An index.html in the request's home is its page, a tab of its own; whether it or the Overview opens first is
  // picked once for every change request.
  const pageHome = React.useContext(ComposerHomeContext);
  const page = useHomePage(pageHome);
  const hasPage = Boolean(pageHome) && page != null;
  const pageChoice = usePageViewChoice('change-request');
  const [tabPicked, setTabPicked] = React.useState(false);
  React.useEffect(() => {
    if (!tabPicked && hasPage && pageChoice === 'page' && detailTab === 'overview') setDetailTab('page');
    if (detailTab === 'page' && page === null) setDetailTab('overview');
  }, [detailTab, hasPage, page, pageChoice, tabPicked]);
  const pickTab = React.useCallback((tab: string) => {
    setTabPicked(true);
    if (tab === 'page') choosePageView('change-request', 'page');
    else if (tab === 'overview' && hasPage) choosePageView('change-request', 'other');
    setDetailTab(tab as DetailTab);
  }, [hasPage]);
  const [showMirror, setShowMirror] = React.useState(false);
  const [showLand, setShowLand] = React.useState(false);
  const [draftTitle, setDraftTitle] = React.useState(request.title);
  const [draftDescription, setDraftDescription] = React.useState(request.description);
  const descriptionHome = React.useContext(ComposerHomeContext);
  const [draftDestination, setDraftDestination] = React.useState(request.destinationBranch);
  const [draftLocation, setDraftLocation] = React.useState(destinationLocationId(request));
  const [draftCreateFrom, setDraftCreateFrom] = React.useState(request.destination.createFrom ?? '');
  const checkoutList = useRepositoryCheckouts(droneId, editing);
  const [githubMergeMethod, setGithubMergeMethod] = React.useState(readPullRequestMergeMethod);
  const [changes, setChanges] = React.useState<ChangesPayload | null>(null);
  const [changesLoading, setChangesLoading] = React.useState(false);
  const [changesError, setChangesError] = React.useState<string | null>(null);
  const [revisions, setRevisions] = React.useState<ChangeRequestRevisionView[]>([]);
  const [selectedRevisionNumber, setSelectedRevisionNumber] = React.useState(request.revision);
  // The view follows the newest revision, so a refresh shows the new code, unless an older one was picked on purpose.
  const pinnedOlderRevisionRef = React.useRef(false);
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
    setTabPicked(false);
    setShowMirror(false);
    setShowLand(false);
    setError(null);
    setNotice(null);
    setDraftTitle(request.title);
    setDraftDescription(request.description);
    setDraftDestination(request.destinationBranch);
    setDraftLocation(destinationLocationId(request));
    setDraftCreateFrom(request.destination.createFrom ?? '');
    setSelectedRevisionNumber(request.revision);
    pinnedOlderRevisionRef.current = false;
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
    let cancelled = false;
    loadChangeRequestRevisions(request.number)
      .then((loaded) => {
        if (cancelled) return;
        setRevisions(loaded);
        setSelectedRevisionNumber((current) =>
          pinnedOlderRevisionRef.current && loaded.some((revision) => revision.number === current)
            ? current
            : request.revision,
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

  // Says what adding the source's new commits did, including when there was nothing new to add.
  const addSourceCommits = React.useCallback(async () => {
    const before = request.revision;
    const updated = await mutate('add-commits', () => updateChangeRequest(request.number, { refreshSnapshot: true }));
    if (!updated) return;
    // The new revision's own commits say what it added; the banner's list may be older or cut short.
    setNotice(
      updated.revision > before
        ? `Added the new commits on ${request.source?.branch ?? 'the source branch'} as revision ${updated.revision}.`
        : `Already up to date: ${request.source?.branch ?? 'the source branch'} has nothing revision ${before} doesn't include.`,
    );
  }, [mutate, request.number, request.revision, request.source?.branch]);
  const setFollow = React.useCallback(
    async (enabled: boolean) => {
      await mutate('follow', () => setChangeRequestFollowSource(request.number, enabled));
    },
    [mutate, request.number],
  );

  const saveDetails = React.useCallback(async (description: string = draftDescription) => {
    if (!draftTitle.trim() || !draftDestination.trim()) return;
    const updated = await mutate('save', () =>
      updateChangeRequest(request.number, {
        title: draftTitle.trim(),
        description,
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

  const topicsEnabled = useTopicSettingsStore((state) => state.settings.enabled);
  const header = (
    <div className="border-b border-[var(--border-subtle)]">
      {/* Back and the actions on one line; then the title in full, and what state the request is in. */}
      <div className="flex h-10 items-center gap-1 pl-1.5 pr-2.5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-[var(--radius-medium)] pl-1.5 pr-2 text-caption text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
          title="Back to change requests"
          aria-label={`Back to change requests from #${request.number}: ${request.title}`}
        >
          <BackIcon />
          <span className="truncate">Change requests</span>
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {topicsEnabled ? (
            <button
              type="button"
              onClick={() => chooseTopicFor({
                kind: 'items',
                items: [{ kind: 'change-request', requestId: `number:${request.number}`, droneId: request.droneId ?? '', number: request.number, title: request.title }],
                label: `#${request.number}`,
              })}
              className="inline-flex h-6 items-center rounded-[var(--radius-medium)] px-1.5 text-caption text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
              title="Add this change request to a topic"
            >
              Add to topic…
            </button>
          ) : null}
          <ThingRelated
            kind="change-request"
            id={String(request.number)}
            className="inline-flex h-6 items-center rounded-[var(--radius-medium)] px-1.5 text-caption text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
          />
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
          {revisions.length > 1 ? (
            <select
              aria-label="Change request revision"
              value={selectedRevisionNumber}
              onChange={(event) => {
                const next = Number(event.target.value);
                pinnedOlderRevisionRef.current = next !== request.revision;
                setSelectedRevisionNumber(next);
              }}
              className="h-7 cursor-pointer rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-transparent pl-2 pr-1 text-caption text-[var(--fg-secondary)] hover:border-[var(--border)] focus:border-[var(--accent-muted)] focus:outline-none"
            >
              {revisions.map((revision) => (
                <option key={revision.number} value={revision.number}>
                  Revision {revision.number}
                  {revision.number === request.revision ? ' (latest)' : ''}
                </option>
              ))}
            </select>
          ) : null}
          {request.status === 'merged' ? (
            <UiButton size="small" variant="ghost" loading={busy === 'revert'} disabled={actionDisabled} onClick={() => void revert()}>
              Revert
            </UiButton>
          ) : null}
          {isOpen ? (
            <>
              <UiButton
                size="small"
                variant="ghost"
                aria-pressed={editing}
                onClick={() => setEditing((value) => !value)}
                disabled={actionDisabled}
              >
                {editing ? 'Cancel edit' : 'Edit'}
              </UiButton>
              <UiButton
                size="small"
                variant="ghost"
                className="hover:!text-[var(--red)]"
                loading={busy === 'close'}
                disabled={actionDisabled}
                onClick={() => void close()}
              >
                Close
              </UiButton>
              <UiButton
                size="small"
                variant="secondary"
                aria-pressed={showLand}
                className={
                  showLand
                    ? 'border-[var(--green)] bg-[color-mix(in_srgb,var(--green-subtle)_70%,var(--green)_30%)] text-[var(--green)]'
                    : 'border-[var(--green-border)] bg-[var(--green-subtle)] text-[var(--green)] hover:border-[var(--green)] hover:bg-[color-mix(in_srgb,var(--green-subtle)_78%,var(--green)_22%)] hover:text-[var(--green)]'
                }
                leadingIcon={<LandIcon />}
                disabled={actionDisabled || request.conflicted}
                title={request.conflicted ? 'Resolve the conflicts first' : 'Merge, commit, stage or publish'}
                onClick={() => setShowLand((value) => !value)}
              >
                Land
              </UiButton>
            </>
          ) : null}
        </div>
      </div>
      <div className="px-4 pb-3">
        <h2 className="text-[1.0625rem] font-[var(--weight-semibold)] leading-snug text-[var(--fg-strong)]">
          {request.title ? <InlineMarkdown text={request.title} /> : 'Untitled change request'}
          <span className="ml-2 font-[var(--weight-normal)] tabular-nums text-[var(--muted-dim)]">#{request.number}</span>
        </h2>
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-caption text-[var(--muted)]">
          <StatusPill status={request.status} />
          {isOpen && (request.conflicted || request.stale) ? (
            <span
              className={`inline-flex h-[22px] items-center rounded-full border px-2 text-micro font-[var(--weight-medium)] ${changeRequestStatusClasses(request)}`}
            >
              {changeRequestStatusLabel(request)}
            </span>
          ) : null}
          <span className="flex min-w-0 items-center gap-1.5" title={changeRequestRouteLabel(request)}>
            {request.source ? (
              <>
                <span className="min-w-0 truncate font-mono text-[var(--fg-secondary)]">{request.source.branch}</span>
                <svg viewBox="0 0 16 16" fill="none" className="h-3 w-3 shrink-0 text-[var(--muted-dim)]" aria-label="into" role="img">
                  <path d="M3 8h9m-3.5-3.5L12 8l-3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </>
            ) : null}
            <span className="min-w-0 truncate font-mono text-[var(--fg-secondary)]">{request.destination.branch}</span>
            <span className="min-w-0 truncate">{destinationPlace(request)}</span>
          </span>
          {/* Wraps as one piece, so a narrow pane never leaves a separator hanging at the end of a line. */}
          <span className="flex min-w-0 items-center gap-2">
            <ChangeRequestAuthor request={request} showChatName={showChatName} />
            <span className="text-[var(--muted-dim)]">·</span>
            <span className="whitespace-nowrap" title={formatDetailTime(request.updatedAt)}>
              updated {relativeChangeRequestTime(request.updatedAt)}
            </span>
          </span>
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
          <div className="min-w-0 text-9 text-[var(--muted-dim)]">
            Destination location
            <ChangeRequestCheckoutPicker
              className="mt-1"
              ariaLabel="Destination location"
              includeOrigin
              value={draftLocation}
              onChange={setDraftLocation}
              checkouts={checkoutList.checkouts}
              loading={checkoutList.loading}
              error={checkoutList.error}
            />
          </div>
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
            <div className="mt-1">
              <MarkdownField
                value={draftDescription}
                onChange={setDraftDescription}
                placeholder="Markdown. Attach screenshots to save them in the request's home. Ctrl+Enter saves."
                home={descriptionHome}
                onSubmit={(text) => saveDetails(text)}
              />
            </div>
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
      <ChangeRequestSourceUpdates
        key={request.number}
        request={request}
        busy={busy}
        disabled={actionDisabled}
        onAddCommits={() => void addSourceCommits()}
        onSetFollow={(enabled) => void setFollow(enabled)}
      />
      {selectedRevisionNumber !== request.revision && revisions.length > 1 ? (
        <UiPanelStatusStrip
          tone="neutral"
          action={
            <UiToolbarButton
              size="xsmall"
              onClick={() => {
                pinnedOlderRevisionRef.current = false;
                setSelectedRevisionNumber(request.revision);
              }}
            >
              Go to latest
            </UiToolbarButton>
          }
        >
          Viewing revision {selectedRevisionNumber} of {request.revision}. Files and line comments show that revision.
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
          onValueChange={pickTab}
          size="small"
          className="shrink-0 !border-b-0 px-3"
          options={[
            ...(hasPage
              ? [{
                  value: 'page' as const,
                  label: 'Index',
                  tabId: `change-request-${request.number}-page-tab`,
                  panelId: `change-request-${request.number}-page-panel`,
                }]
              : []),
            {
              value: 'overview',
              label: 'Description',
              tabId: `change-request-${request.number}-overview-tab`,
              panelId: `change-request-${request.number}-overview-panel`,
            },
            {
              value: 'conversation',
              label: 'Conversation',
              badge: request.commentCount,
              tabId: `change-request-${request.number}-conversation-tab`,
              panelId: `change-request-${request.number}-conversation-panel`,
            },
            {
              value: 'files',
              label: 'Files changed',
              badge: changes?.counts.changed ?? request.lineStats?.files ?? 0,
              tabId: `change-request-${request.number}-files-tab`,
              panelId: `change-request-${request.number}-files-panel`,
            },
            {
              value: 'details',
              label: 'Details',
              badge: activeAgentCount > 0 ? activeAgentCount : undefined,
              badgeTone: anyAgentFailed ? 'danger' : undefined,
              tabId: `change-request-${request.number}-details-tab`,
              panelId: `change-request-${request.number}-details-panel`,
            },
          ]}
        />
        <div className="ml-auto flex h-8 shrink-0 items-center gap-1.5 pr-1.5">
          {controls}
        </div>
      </div>
    ),
    [activeAgentCount, anyAgentFailed, changes?.counts.changed, detailTab, hasPage, pickTab, request.commentCount, request.lineStats?.files, request.number],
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
          <div className="grid gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 text-caption">
            <div className="flex items-center gap-2 text-[var(--muted)]">
              {current.length > 0 ? (
                <span>{`${current.length} ${current.length === 1 ? 'thread' : 'threads'} on this file`}</span>
              ) : null}
              <button
                type="button"
                className="ml-auto text-[var(--muted)] hover:text-[var(--link-hover)]"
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

  if (detailTab === 'page' && pageHome && page != null) {
    return (
      <UiPanel flush surface="alternate" className="h-full w-full">
        {header}
        {renderTabs(
          <UiToolbarButton size="xsmall" onClick={() => openHomePageInEditor(pageHome)} title="Open index.html in the editor">
            Edit index
          </UiToolbarButton>,
        )}
        <div
          id={`change-request-${request.number}-page-panel`}
          role="tabpanel"
          aria-labelledby={`change-request-${request.number}-page-tab`}
          className="min-h-0 flex-1 overflow-auto px-4 py-3"
        >
          <HomePageFrame home={pageHome} page={page} />
        </div>
      </UiPanel>
    );
  }

  if (detailTab === 'overview') {
    return (
      <UiPanel flush surface="alternate" className="h-full w-full">
        {header}
        {renderTabs()}
        <ChangeRequestOverview request={request} revision={selectedRevisionNumber} />
      </UiPanel>
    );
  }

  if (detailTab === 'details') {
    return (
      <UiPanel flush surface="alternate" className="h-full w-full">
        {header}
        {renderTabs()}
        <ChangeRequestDetails
          request={request}
          agentRuns={agentRuns}
          followBusy={busy === 'follow'}
          followDisabled={actionDisabled}
          onSetFollow={(enabled) => void setFollow(enabled)}
        />
      </UiPanel>
    );
  }

  if (detailTab === 'conversation') {
    return (
      <UiPanel flush surface="alternate" className="h-full w-full">
        {header}
        {renderTabs()}
        <ChangeRequestTimeline
          request={request}
          threads={threads}
          revisions={revisions}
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
      {/* Line comments in the diffs name the request's own chats without its drone, as the conversation does. */}
      <RequestDroneContext.Provider value={request.droneName}>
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
      </RequestDroneContext.Provider>
    </div>
  );
}

const DESTINATION_READ_STALE_MS = 10 * 60_000;

function ChangeRequestOverview({ request, revision }: { request: ChangeRequestView; revision: number }) {
  const resolveImageSrc = React.useMemo(
    () => changeRequestImageResolver(request.number, revision),
    [request.number, revision],
  );
  return (
    <RequestOverview
      id={`change-request-${request.number}-overview-panel`}
      labelledBy={`change-request-${request.number}-overview-tab`}
      description={request.description}
      descriptionFiles={<LinkedFiles source={{ kind: 'change-request', id: request.number }} messageId="description" text={request.description} />}
      resolveImageSrc={resolveImageSrc}
    />
  );
}

/** "by Editor / StorySpark" in the header, opening the chat that made the request. */
function ChangeRequestAuthor({ request, showChatName }: { request: ChangeRequestView; showChatName: boolean }) {
  // Read on every render: the drone summaries re-render the app, and with it this view.
  const author = chatPresence(request.chatId, request.droneId);
  const authorGoneLabel =
    author.state === 'drone-gone' ? 'drone deleted' : author.state === 'chat-gone' ? 'chat deleted' : '';
  // A deleted chat keeps its name in view, so it is clear which one is gone.
  const showAuthorChat = showChatName || author.state === 'chat-gone';
  return (
    <span className="min-w-0 truncate">
      by{' '}
      {author.state === 'present' ? (
        <button
          type="button"
          className="text-left text-[var(--fg-secondary)] hover:text-[var(--accent)] hover:underline"
          title={`Open ${author.chatName}`}
          onClick={() => requestOpenDroneChat(author.droneId, author.chatName, { keepWorkspace: true })}
        >
          {showAuthorChat ? author.chatName : request.droneName}
        </button>
      ) : (
        <span className="text-[var(--fg-secondary)]">{showAuthorChat ? request.chatName : request.droneName}</span>
      )}
      {showAuthorChat ? <span className="text-[var(--muted-dim)]"> / {request.droneName}</span> : null}
      {authorGoneLabel ? <span className="text-[var(--muted-dim)]"> ({authorGoneLabel})</span> : null}
    </span>
  );
}

function ChangeRequestDetails({
  request,
  agentRuns,
  followBusy,
  followDisabled,
  onSetFollow,
}: {
  request: ChangeRequestView;
  agentRuns: ChangeRequestAgentRuns;
  followBusy: boolean;
  followDisabled: boolean;
  onSetFollow: (enabled: boolean) => void;
}) {
  const home = React.useContext(ComposerHomeContext);
  const follow = request.followSource ?? { enabled: false, pausedReason: null };
  const sourceLabel = request.source
    ? `${request.source.branch} @ ${checkoutShortLabel(request.source.checkout, request.repoRoot, requestDroneNames(request))}`
    : 'None (revert)';
  const destinationLabel = `${branchAtLocation(request.destination.branch, request.destination.location, request.repoRoot, requestDroneNames(request))}${
    request.destination.createFrom && !request.destinationExists ? ` (new, from ${request.destination.createFrom})` : ''
  }`;
  // Only worth a line when the destination might have moved since: read long ago, or never.
  const destinationReadAt = request.destinationAsOf ? Date.parse(request.destinationAsOf) : NaN;
  const destinationReadLabel =
    request.status !== 'open'
      ? ''
      : !request.destinationAsOf
        ? 'never'
        : Number.isFinite(destinationReadAt) && Date.now() - destinationReadAt > DESTINATION_READ_STALE_MS
          ? relativeChangeRequestTime(request.destinationAsOf)
          : '';
  return (
    <RequestDetails
      id={`change-request-${request.number}-details-panel`}
      labelledBy={`change-request-${request.number}-details-tab`}
      facts={[
        {
          label: 'Branches',
          value: `${sourceLabel} → ${destinationLabel}${destinationReadLabel ? ` (destination read ${destinationReadLabel})` : ''}`,
          mono: true,
          content: (
            <span className="min-w-0">
              <span className="block">{sourceLabel}</span>
              <span className="block">
                <span className="text-[var(--muted-dim)]">→ </span>
                {destinationLabel}
              </span>
              {destinationReadLabel ? (
                <span className="block font-sans text-10 text-[var(--muted-dim)]">
                  Destination read {destinationReadLabel}
                </span>
              ) : null}
            </span>
          ),
        },
        ...(request.status === 'open' && request.source
          ? [
              {
                label: 'Follow branch',
                inline: true,
                value: follow.enabled
                  ? follow.pausedReason
                    ? `Paused: ${follow.pausedReason}`
                    : `On: new commits on ${request.source.branch} become revisions`
                  : 'Off',
                content: (
                  <span className={follow.enabled && follow.pausedReason ? 'text-[var(--yellow)]' : undefined}>
                    {follow.enabled ? (follow.pausedReason ? 'Paused' : 'On') : 'Off'}
                  </span>
                ),
                action: (
                  <UiToolbarButton
                    size="xsmall"
                    loading={followBusy}
                    disabled={followDisabled}
                    title={
                      follow.enabled
                        ? 'Stop adding new commits as revisions by themselves'
                        : 'Add new commits on the source branch as revisions by themselves, once the branch is quiet'
                    }
                    onClick={() => onSetFollow(!follow.enabled || Boolean(follow.pausedReason))}
                  >
                    {follow.enabled ? (follow.pausedReason ? 'Resume' : 'Turn off') : 'Turn on'}
                  </UiToolbarButton>
                ),
              },
            ]
          : []),
        {
          label: 'Created',
          inline: true,
          value: formatDetailTime(request.createdAt),
          content: <span>{relativeChangeRequestTime(request.createdAt)}</span>,
        },
        {
          label: 'Updated',
          inline: true,
          value: formatDetailTime(request.updatedAt),
          content: <span>{relativeChangeRequestTime(request.updatedAt)}</span>,
        },
      ]}
    >
      {/* Keyed: its errors and folds belong to one request. */}
      <ChangeRequestAgentsSection key={request.number} request={request} agentRuns={agentRuns} />
      {home ? (
        // The request's home, as the File Explorer shows it: screenshots and notes beside the change.
        <section aria-label="Home files">
          <h3 className="mb-2 text-caption font-[var(--weight-medium)] text-[var(--muted)]">Home</h3>
          <HomeExplorer key={home.workspaceId} home={home} name={`#${request.number} home`} />
        </section>
      ) : null}
    </RequestDetails>
  );
}

/** Where the destination branch lives, in words: "on origin", "in the host checkout", "in alpha worktree fix". */
function destinationPlace(request: ChangeRequestView): string {
  const { location } = request.destination;
  return location.kind === 'origin'
    ? 'on origin'
    : `in ${checkoutPlainLabel(location.checkout, request.repoRoot, requestDroneNames(request))}`;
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

function StatusPill({ status }: { status: ChangeRequestView['status'] }) {
  const label = status === 'open' ? 'Open' : status === 'merged' ? 'Merged' : 'Closed';
  const tone =
    status === 'open'
      ? 'bg-[var(--green-subtle)] text-[var(--green)]'
      : status === 'merged'
        ? 'bg-[var(--accent-subtle)] text-[var(--accent)]'
        : 'bg-[var(--red-subtle)] text-[var(--red)]';
  return (
    <span className={`inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full pl-1.5 pr-2 text-micro font-[var(--weight-semibold)] ${tone}`}>
      <RequestStateIcon state={status} label={label} />
      {label}
    </span>
  );
}

function LandIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <circle cx="4" cy="3" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="4" cy="13" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12" cy="13" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 4.5v7M7 3h1a4 4 0 0 1 4 4v4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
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
