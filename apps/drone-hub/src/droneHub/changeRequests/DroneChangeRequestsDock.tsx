import { subscribeDesktopEvents } from '../app/desktop-events';
import React from 'react';
import { MarkdownField } from '../messages/MarkdownField';
import { TopicFilterSelect } from '../topics/TopicFilterSelect';
import { useCurrentTopic } from '../topics/topic-context-store';
import { useTopicChangeRequests } from '../topics/use-topic-detail';
import type {
  ChangeRequestAgentRun,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import {
  UiButton,
  UiCenteredLoadingState,
  UiPaneState,
  UiPanel,
  UiPanelStatusStrip,
} from '../../ui/components';
import { confirmDialog } from '../../ui/AppConfirmDialog';
import { UnifiedRequestList, type UnifiedRequestListItem } from '../requests/UnifiedRequestList';
import { ChangeRequestDetail } from './ChangeRequestDetail';
import { ChangeRequestCheckoutPicker } from './ChangeRequestCheckoutPicker';
import { useRepositoryCheckouts } from './use-repository-checkouts';
import {
  closeChangeRequest,
  createChangeRequest,
  listRepositoryChangeRequests,
} from './change-request-api';
import { isChangeRequestAgentChatBusy, useChangeRequestAgentActivity } from './agent-chat-activity';
import { listChangeRequestAgentRunsFor } from './change-request-agents-api';
import { changeRequestRouteLabel, checkoutPlainLabel, requestDroneNames } from './change-request-presentation';
import {
  announceChangeRequestsChanged,
  consumeRequestedChangeRequest,
  OPEN_CHANGE_REQUEST_EVENT,
  type OpenChangeRequestDetail,
} from './change-request-navigation';

type ChangeRequestFilter = 'all' | 'open' | 'merged' | 'closed';

export function DroneChangeRequestsDock({
  droneId,
  chatName,
  chatNames,
  repoAttached,
  repoPath,
  disabled,
  onRevealFileInFiles,
  onOpenFileInEditor,
}: {
  droneId: string;
  chatName: string;
  chatNames: readonly string[];
  repoAttached: boolean;
  repoPath: string;
  disabled: boolean;
  onRevealFileInFiles: (repoRelativePath: string) => void;
  onOpenFileInEditor: (repoRelativePath: string) => void;
}) {
  const [requests, setRequests] = React.useState<ChangeRequestView[]>([]);
  const [selectedNumber, setSelectedNumber] = React.useState<number | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [showCreate, setShowCreate] = React.useState(false);
  const [checkedNumbers, setCheckedNumbers] = React.useState<Set<number>>(() => new Set());
  // Closing the checked requests: how many are done so far, for the button.
  const [bulkClose, setBulkClose] = React.useState<{ total: number; done: number } | null>(null);
  // Kept apart from error, which every refresh clears: what the last bulk close did.
  const [bulkResult, setBulkResult] = React.useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [query, setQuery] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<ChangeRequestFilter>('open');
  // In a Topic, the window starts on the Topic's change requests; the menu switches to all or another Topic.
  const currentTopicId = useCurrentTopic()?.id ?? '';
  const [topicFilter, setTopicFilter] = React.useState(currentTopicId);
  React.useEffect(() => setTopicFilter(currentTopicId), [currentTopicId]);
  const topicRequests = useTopicChangeRequests(topicFilter || null);
  const topicNumbers = React.useMemo(
    () => (topicFilter && topicRequests.data ? new Set(topicRequests.data.map((request) => request.number)) : null),
    [topicFilter, topicRequests.data],
  );
  const [createTitle, setCreateTitle] = React.useState('');
  const [createDescription, setCreateDescription] = React.useState('');
  const [createDestination, setCreateDestination] = React.useState('');
  const [createLocation, setCreateLocation] = React.useState('origin');
  const [createFrom, setCreateFrom] = React.useState('');
  const checkoutList = useRepositoryCheckouts(droneId, showCreate);
  const requestedNumberRef = React.useRef<number | null>(null);
  // Agent runs of the open requests, for each row's review status.
  const [agentRuns, setAgentRuns] = React.useState<Record<number, ChangeRequestAgentRun[]>>({});
  const openNumbersKey = requests
    .filter((request) => request.status === 'open')
    .map((request) => request.number)
    .join(',');
  const loadAgentRuns = React.useCallback(async () => {
    const numbers = openNumbersKey ? openNumbersKey.split(',').map(Number) : [];
    try {
      setAgentRuns(await listChangeRequestAgentRunsFor(numbers));
    } catch {
      // Rows just go without their review status.
    }
  }, [openNumbersKey]);
  React.useEffect(() => {
    void loadAgentRuns();
  }, [loadAgentRuns, requests]);
  const anyAgentStarting = Object.values(agentRuns).some((runs) => runs.some((run) => run.status === 'starting'));
  React.useEffect(() => {
    if (!anyAgentStarting) return;
    const timer = window.setInterval(() => void loadAgentRuns(), 5_000);
    return () => window.clearInterval(timer);
  }, [anyAgentStarting, loadAgentRuns]);
  const hasMultipleChats = React.useMemo(
    () => new Set(chatNames.map((name) => String(name ?? '').trim()).filter(Boolean)).size > 1,
    [chatNames],
  );
  const selected = requests.find((request) => request.number === selectedNumber) ?? null;
  const requestCounts = React.useMemo(
    () => ({
      all: requests.length,
      open: requests.filter((request) => request.status === 'open').length,
      merged: requests.filter((request) => request.status === 'merged').length,
      closed: requests.filter((request) => request.status === 'closed').length,
    }),
    [requests],
  );
  const visibleRequests = React.useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return requests.filter((request) => {
      if (statusFilter !== 'all' && request.status !== statusFilter) return false;
      if (topicNumbers && !topicNumbers.has(request.number)) return false;
      if (!normalizedQuery) return true;
      return [
        request.title,
        request.chatName,
        changeRequestRouteLabel(request),
        `#${request.number}`,
      ].some((value) => String(value).toLowerCase().includes(normalizedQuery));
    });
  }, [query, requests, statusFilter, topicNumbers]);
  // Said once by the window, not on every row: the drone when all requests share one, and where most land.
  const showDroneNames = React.useMemo(() => new Set(requests.map((request) => request.droneName)).size > 1, [requests]);
  const usualDestination = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const request of requests) {
      const label = destinationPlainLabel(request);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
  }, [requests]);
  const listItems = React.useMemo<UnifiedRequestListItem[]>(
    () =>
      visibleRequests.map((request) => ({
        number: request.number,
        title: request.title,
        state: request.status,
        updatedAt: request.updatedAt,
        lineStats: request.lineStats,
        metadata: (
          <ChangeRequestRowMetadata
            request={request}
            showDrone={showDroneNames}
            showDestination={destinationPlainLabel(request) !== usualDestination}
          />
        ),
        signals: (
          <>
            {request.status === 'open' ? <AgentReviewStatus runs={agentRuns[request.number] ?? []} /> : null}
            {request.conflicted ? (
              <SignalPill tone="danger">Conflicts</SignalPill>
            ) : request.stale ? (
              <SignalPill tone="warning">Out of date</SignalPill>
            ) : null}
            {!request.destinationExists && request.status === 'open' ? <SignalPill tone="accent">New branch</SignalPill> : null}
            {request.stackedOn !== null ? (
              <SignalPill tone="accent" title="Shows only the changes on top of that request's branch">
                Stacked on #{request.stackedOn}
              </SignalPill>
            ) : null}
            {request.sourceAhead ? (
              <SignalPill tone="neutral" title="The source branch has commits this request doesn't include yet">
                New commits
              </SignalPill>
            ) : null}
            <ThreadStatus request={request} />
          </>
        ),
        selectionDisabled: request.status !== 'open',
      })),
    [agentRuns, showDroneNames, usualDestination, visibleRequests],
  );

  const loadRequests = React.useCallback(
    async (preserveSelection = true, silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const loaded = await listRepositoryChangeRequests(droneId);
        setRequests(loaded);
        announceChangeRequestsChanged(droneId);
        const queuedRequestNumber = consumeRequestedChangeRequest(droneId);
        const requestedNumber = requestedNumberRef.current ?? queuedRequestNumber;
        const requested = loaded.find((request) => request.number === requestedNumber);
        if (requested) {
          requestedNumberRef.current = null;
          setSelectedNumber(requested.number);
          return;
        }
        requestedNumberRef.current = null;
        setSelectedNumber((current) => {
          if (
            preserveSelection &&
            current &&
            loaded.some((request) => request.number === current)
          ) {
            return current;
          }
          return null;
        });
      } catch (cause: unknown) {
        setError(errorMessage(cause));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [droneId],
  );

  // Success fades on its own; a failure stays until the selection changes.
  React.useEffect(() => {
    if (bulkResult?.tone !== 'success') return;
    const timer = window.setTimeout(() => setBulkResult(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [bulkResult]);

  const closeChecked = async () => {
    const numbers = [...checkedNumbers].sort((a, b) => a - b);
    if (numbers.length === 0 || bulkClose) return;
    const one = numbers.length === 1;
    const confirmed = await confirmDialog({
      title: one ? `Close change request #${numbers[0]}?` : `Close ${numbers.length} change requests?`,
      message: `${one ? 'Closes it' : `Closes all ${numbers.length}`} without merging. Their agents' containers are deleted.`,
      confirmLabel: one ? 'Close request' : `Close ${numbers.length}`,
      destructive: true,
    });
    if (!confirmed) return;
    setBulkResult(null);
    setBulkClose({ total: numbers.length, done: 0 });
    const failures: string[] = [];
    // One at a time, in order: closing a request can restack the ones on it.
    for (const number of numbers) {
      try {
        await closeChangeRequest(number);
      } catch (cause) {
        failures.push(`#${number}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      setBulkClose((current) => (current ? { ...current, done: current.done + 1 } : current));
    }
    // Reloading announces the change, so the header's open count follows.
    await loadRequests(true, true);
    setBulkClose(null);
    const closed = numbers.length - failures.length;
    // Failed ones stay checked, to retry.
    setCheckedNumbers(new Set(numbers.filter((number) => failures.some((failure) => failure.startsWith(`#${number}:`)))));
    setBulkResult(
      failures.length > 0
        ? {
            tone: 'danger',
            text: `${closed > 0 ? `Closed ${closed}. ` : ''}Couldn't close ${failures.join('; ')}`,
          }
        : { tone: 'success', text: `Closed ${closed} change request${closed === 1 ? '' : 's'}.` },
    );
  };

  React.useEffect(() => {
    setSelectedNumber(null);
    setShowCreate(false);
    setCheckedNumbers(new Set());
    setQuery('');
    setStatusFilter('open');
    void loadRequests(false);
  }, [loadRequests]);

  React.useEffect(() => {
    const available = new Set(
      requests.filter((request) => request.status === 'open').map((request) => request.number),
    );
    setCheckedNumbers((current) => {
      const next = new Set([...current].filter((number) => available.has(number)));
      return next.size === current.size ? current : next;
    });
  }, [requests]);

  React.useEffect(() => {
    const openRequest = (event: Event) => {
      const detail = (event as CustomEvent<OpenChangeRequestDetail>).detail;
      if (!detail || detail.droneId !== droneId) return;
      requestedNumberRef.current = detail.requestNumber;
      void loadRequests();
    };
    window.addEventListener(OPEN_CHANGE_REQUEST_EVENT, openRequest);
    return () => window.removeEventListener(OPEN_CHANGE_REQUEST_EVENT, openRequest);
  }, [droneId, loadRequests]);

  // Changes arrive on the Hub's shared desktop stream. A stream of this window's own held one of the six
  // connections a browser keeps per server for as long as it was open, and other requests (a request's agents,
  // its files) queued behind the streams.
  React.useEffect(() => {
    if (!repoAttached || disabled) return;
    const refresh = () => void loadRequests(true, true);
    const ownRepo = repoPath.replace(/\/+$/, '');
    return subscribeDesktopEvents({
      handlers: {
        change_request_changed: (event) => {
          let repoRoot = '';
          try {
            repoRoot = String(JSON.parse(String(event.data ?? '{}'))?.repoRoot ?? '').replace(/\/+$/, '');
          } catch {
            // Read again when it can't tell.
          }
          if (!repoRoot || !ownRepo || repoRoot === ownRepo) refresh();
        },
      },
      // Changes made while the stream was down are read again when it is back.
      onConnectedChange: (connected) => {
        if (connected) refresh();
      },
    });
  }, [disabled, loadRequests, repoAttached, repoPath]);


  const openCreatedRequest = React.useCallback((request: ChangeRequestView) => {
    setRequests((current) => [request, ...current.filter((candidate) => candidate.number !== request.number)]);
    setSelectedNumber(request.number);
  }, []);

  const replaceRequest = React.useCallback((request: ChangeRequestView) => {
    setRequests((current) =>
      current.map((candidate) => (candidate.number === request.number ? request : candidate)),
    );
  }, []);

  const createRequest = React.useCallback(async (description: string = createDescription) => {
    if (!createTitle.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const request = await createChangeRequest({
        droneRef: droneId,
        chatName,
        title: createTitle,
        description,
        destinationBranch: createDestination || undefined,
        destinationLocation: createLocation,
        createFrom: createFrom.trim() || undefined,
      });
      setRequests((current) => [request, ...current]);
      setSelectedNumber(request.number);
      setCreateTitle('');
      setCreateDescription('');
      setCreateDestination('');
      setCreateFrom('');
      setShowCreate(false);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setCreating(false);
    }
  }, [chatName, createDescription, createDestination, createFrom, createLocation, createTitle, droneId]);

  if (selected) {
    return (
      <ChangeRequestDetail
        request={selected}
        droneId={droneId}
        showChatName={hasMultipleChats}
        repoAttached={repoAttached}
        repoPath={repoPath}
        disabled={disabled}
        onBack={() => setSelectedNumber(null)}
        onChange={replaceRequest}
        onRevealFileInFiles={onRevealFileInFiles}
        onOpenFileInEditor={onOpenFileInEditor}
        onOpenRequest={openCreatedRequest}
      />
    );
  }

  return (
    <UiPanel flush surface="alternate" className="h-full w-full">
      {showCreate ? (
        <div className="shrink-0 border-b border-[var(--border-subtle)] px-3 py-3">
          <div className="text-11 font-[var(--weight-semibold)] text-[var(--fg)]">
            Capture committed changes
          </div>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <input
              autoFocus
              value={createTitle}
              onChange={(event) => setCreateTitle(event.target.value)}
              placeholder="Title"
              className="h-8 w-full rounded-[var(--radius-medium)] border border-transparent bg-[var(--surface-inset)] px-2.5 text-11 text-[var(--fg)] focus:border-[var(--accent-muted)] focus:outline-none"
            />
            <input
              value={createDestination}
              onChange={(event) => setCreateDestination(event.target.value)}
              placeholder="Destination branch (optional)"
              className="h-8 w-full rounded-[var(--radius-medium)] border border-transparent bg-[var(--surface-inset)] px-2.5 font-mono text-10 text-[var(--fg)] focus:border-[var(--accent-muted)] focus:outline-none"
            />
            <ChangeRequestCheckoutPicker
              ariaLabel="Destination location"
              includeOrigin
              value={createLocation}
              onChange={setCreateLocation}
              checkouts={checkoutList.checkouts}
              loading={checkoutList.loading}
              error={checkoutList.error}
            />
            <input
              value={createFrom}
              onChange={(event) => setCreateFrom(event.target.value)}
              placeholder="Create from (if the branch is new)"
              className="h-8 w-full rounded-[var(--radius-medium)] border border-transparent bg-[var(--surface-inset)] px-2.5 font-mono text-10 text-[var(--fg)] focus:border-[var(--accent-muted)] focus:outline-none"
            />
          </div>
          <div className="mt-2">
            {/* No home yet: files can be added once the request exists. */}
            <MarkdownField
              value={createDescription}
              onChange={setCreateDescription}
              placeholder="Description (optional). Ctrl+Enter creates the request."
              submitLabel="Create"
              onSubmit={(text) => createRequest(text)}
            />
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <UiButton
              size="small"
              variant="primary"
              disabled={creating || !createTitle.trim()}
              onClick={() => void createRequest()}
            >
              {creating ? 'Creating…' : 'Create'}
            </UiButton>
            <UiButton size="small" variant="ghost" disabled={creating} onClick={() => setShowCreate(false)}>
              Cancel
            </UiButton>
            <span className="ml-1 text-9 text-[var(--muted-dim)]">
              Captures chat {chatName}'s current worktree. Commit source changes first.
            </span>
          </div>
        </div>
      ) : null}
      {error ? <UiPanelStatusStrip tone="danger">{error}</UiPanelStatusStrip> : null}
      {bulkResult && !selected ? <UiPanelStatusStrip tone={bulkResult.tone}>{bulkResult.text}</UiPanelStatusStrip> : null}
      {!repoAttached ? (
        <UiPaneState
          kind="unavailable"
          title="Repository unavailable"
          description="Attach a repository to use change requests."
        />
      ) : loading && requests.length === 0 ? (
        <UiCenteredLoadingState message="Loading change requests…" />
      ) : (
        <UnifiedRequestList
          ariaLabel="Change requests"
          items={listItems}
          selectedNumbers={checkedNumbers}
          onSelectedNumbersChange={(next) => {
            // Choosing again starts a new action; the last one's result goes.
            setBulkResult(null);
            setCheckedNumbers(next);
          }}
          onOpenRequest={setSelectedNumber}
          query={query}
          onQueryChange={setQuery}
          queryPlaceholder="Search change requests"
          toolbarTrailing={
            <>
            <TopicFilterSelect value={topicFilter} onChange={setTopicFilter} label="Show change requests of a topic" />
            <UiButton
              size="small"
              variant="primary"
              leadingIcon={<NewRequestIcon />}
              disabled={!repoAttached || disabled || creating}
              onClick={() => setShowCreate((value) => !value)}
              aria-pressed={showCreate}
              title="Create a change request"
            >
              New
            </UiButton>
            </>
          }
          emptyTitle={requests.length === 0 ? 'No change requests yet' : undefined}
          emptyDescription={
            requests.length === 0
              ? 'Create one here, or let an agent capture the next committed change.'
              : undefined
          }
          filters={[
            { value: 'open', label: 'Open', count: requestCounts.open },
            { value: 'merged', label: 'Merged', count: requestCounts.merged },
            { value: 'closed', label: 'Closed', count: requestCounts.closed },
            { value: 'all', label: 'All', count: requestCounts.all },
          ]}
          activeFilter={statusFilter}
          onFilterChange={(value) => setStatusFilter(value as ChangeRequestFilter)}
          mergeAction={{
            label: 'Merge',
            title: 'Bulk change-request merging is coming soon',
            tone: 'success',
            disabled: true,
          }}
          closeAction={{
            label: bulkClose ? `Closing ${bulkClose.done + 1}/${bulkClose.total}` : 'Close',
            title: 'Close the selected change requests without merging',
            tone: 'danger',
            disabled: !repoAttached || disabled || checkedNumbers.size === 0 || Boolean(bulkClose),
            loading: Boolean(bulkClose),
            onClick: () => void closeChecked(),
          }}
        />
      )}
    </UiPanel>
  );
}

function NewRequestIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Where a request lands, in words: "the host checkout", "origin". */
function destinationPlainLabel(request: ChangeRequestView): string {
  const location = request.destination.location;
  return location.kind === 'origin' ? 'origin' : checkoutPlainLabel(location.checkout, request.repoRoot, requestDroneNames(request));
}

/** Where the request goes, "feature → main", with the drone and checkout only when they tell rows apart. */
function ChangeRequestRowMetadata({
  request,
  showDrone,
  showDestination,
}: {
  request: ChangeRequestView;
  showDrone: boolean;
  showDestination: boolean;
}) {
  const destination = destinationPlainLabel(request);
  return (
    <>
      {showDrone ? (
        <span className="truncate" title={`Created by ${request.droneName} / ${request.chatName}`}>
          {request.droneName}
        </span>
      ) : null}
      <span className="flex min-w-0 items-center gap-1.5" title={`${changeRequestRouteLabel(request)} (${destination})`}>
        {request.source ? (
          <>
            <BranchName branch={request.source.branch} />
            <ArrowIcon />
          </>
        ) : null}
        <BranchName branch={request.destination.branch} />
        {showDestination ? <span className="truncate text-[var(--muted-dim)]">in {destination}</span> : null}
      </span>
      {request.revision > 1 ? <span>revision {request.revision}</span> : null}
    </>
  );
}

function BranchName({ branch }: { branch: string }) {
  return <span className="max-w-[16rem] truncate font-mono text-[0.95em] text-[var(--fg-secondary)]">{branch}</span>;
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3 w-3 shrink-0 text-[var(--muted-dim)]" role="img" aria-label="into">
      <path d="M3 8h9m-3.5-3.5L12 8l-3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Open threads first: they are what needs an answer. Otherwise how many comments there are. */
function ThreadStatus({ request }: { request: ChangeRequestView }) {
  if (request.commentCount === 0) return null;
  const open = request.openThreadCount;
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap text-caption tabular-nums ${open > 0 ? 'text-[var(--fg-secondary)]' : 'text-[var(--muted-dim)]'}`}
      title={`${request.commentCount} ${request.commentCount === 1 ? 'comment' : 'comments'}, ${open} open ${open === 1 ? 'thread' : 'threads'}`}
    >
      <CommentIcon />
      {open > 0 ? `${open} open` : request.commentCount}
    </span>
  );
}

/**
 * What the request's agents are doing: reviewing while any is starting or its chat is working,
 * then done. Failed starts show on their own.
 */
function AgentReviewStatus({ runs }: { runs: readonly ChangeRequestAgentRun[] }) {
  useChangeRequestAgentActivity();
  const live = runs.filter((run) => run.status === 'starting' || run.status === 'running');
  const working = live.filter(
    (run) =>
      run.status === 'starting' ||
      (run.droneId && run.chatName && isChangeRequestAgentChatBusy(run.droneId, run.chatName)),
  );
  const failed = runs.filter((run) => run.status === 'failed');
  const names = (list: readonly ChangeRequestAgentRun[]) => list.map((run) => run.chatName ?? run.agentName).join(', ');
  return (
    <>
      {working.length > 0 ? (
        <SignalPill tone="accent" title={`Reviewing: ${names(working)}`}>
          <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-current align-middle" aria-hidden="true" />
          {working.length === 1 ? '1 agent reviewing' : `${working.length} agents reviewing`}
        </SignalPill>
      ) : live.length > 0 ? (
        <SignalPill tone="neutral" title={`Finished: ${names(live)}`}>
          {live.length === 1 ? '1 agent done' : `${live.length} agents done`}
        </SignalPill>
      ) : null}
      {/* A failed start that was retried is history; it only shows while no agent is live. */}
      {failed.length > 0 && live.length === 0 ? (
        <SignalPill tone="danger" title={`Failed to start: ${names(failed)}`}>
          {failed.length === 1 ? '1 agent failed' : `${failed.length} agents failed`}
        </SignalPill>
      ) : null}
    </>
  );
}

function SignalPill({
  tone,
  title,
  children,
}: {
  tone: 'danger' | 'warning' | 'accent' | 'neutral';
  title?: string;
  children: React.ReactNode;
}) {
  const classes = {
    danger: 'bg-[var(--red-subtle)] text-[var(--red)]',
    warning: 'bg-[var(--yellow-subtle)] text-[var(--yellow)]',
    accent: 'bg-[var(--accent-subtle)] text-[var(--accent)]',
    neutral: 'bg-[var(--surface-strong)] text-[var(--muted)]',
  }[tone];
  return (
    <span className={`inline-flex h-5 items-center whitespace-nowrap rounded-full px-2 text-micro font-[var(--weight-medium)] ${classes}`} title={title}>
      {children}
    </span>
  );
}

function CommentIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3 w-3" aria-hidden="true">
      <path
        d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}
