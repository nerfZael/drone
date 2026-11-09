import React from 'react';
import type {
  ChangeRequestAgentDefinition,
  ChangeRequestAgentRun,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import { UiMenuSelect } from '../../ui/components';
import { confirmDialog } from '../../ui/AppConfirmDialog';
import { requestOpenDroneChat } from '../app/open-drone-chat-request';
import {
  deleteChangeRequestAgentContainer,
  deleteChangeRequestAgentRun,
  knownChangeRequestAgents,
  listChangeRequestAgentRuns,
  listChangeRequestAgents,
  startChangeRequestAgent,
} from './change-request-agents-api';
import { relativeChangeRequestTime } from './change-request-presentation';

const STARTING_POLL_MS = 2_000;
/** Up to this many agents get a button each; more go in one searchable menu. */
const MAX_START_BUTTONS = 6;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type ChangeRequestAgentRuns = ReturnType<typeof useChangeRequestAgentRuns>;

/**
 * A request's agent runs. Held above the tabs, so the Details tab's badge stays live while another tab is open.
 * A slow answer or a finished start for the request just left must not land on the one now showing.
 */
export function useChangeRequestAgentRuns(requestNumber: number, requestStatus: ChangeRequestView['status']) {
  const [runs, setRuns] = React.useState<ChangeRequestAgentRun[]>([]);
  const [loadError, setLoadError] = React.useState('');
  const shownRequest = React.useRef(requestNumber);
  shownRequest.current = requestNumber;

  const reload = React.useCallback(async () => {
    try {
      const next = await listChangeRequestAgentRuns(requestNumber);
      if (shownRequest.current !== requestNumber) return;
      setRuns(next);
      setLoadError('');
    } catch (cause) {
      if (shownRequest.current === requestNumber) setLoadError(errorText(cause));
    }
  }, [requestNumber]);

  const update = React.useCallback(
    (forRequest: number, change: (current: ChangeRequestAgentRun[]) => ChangeRequestAgentRun[]) => {
      if (shownRequest.current === forRequest) setRuns(change);
    },
    [],
  );

  React.useEffect(() => {
    setRuns([]);
    setLoadError('');
  }, [requestNumber]);
  // Status changes (merged, closed) end the runs on the Hub.
  React.useEffect(() => {
    void reload();
  }, [reload, requestStatus]);

  const anyStarting = runs.some((run) => run.status === 'starting');
  React.useEffect(() => {
    if (!anyStarting) return;
    const timer = window.setInterval(() => void reload(), STARTING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [anyStarting, reload]);

  return { runs, loadError, reload, update };
}

/** Start the agents defined in Settings → Change requests on this request, and open the chats they started. */
export function ChangeRequestAgentsSection({
  request,
  agentRuns,
}: {
  request: ChangeRequestView;
  agentRuns: ChangeRequestAgentRuns;
}) {
  // The agents last read show at once; they are read again as the section opens.
  const [agents, setAgents] = React.useState<ChangeRequestAgentDefinition[] | null>(() => knownChangeRequestAgents());
  const { runs, loadError: runsLoadError, reload: reloadRuns, update: updateRuns } = agentRuns;
  const [startingAgentId, setStartingAgentId] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  // Kept apart from start errors: the next successful refresh clears it.
  const [agentsLoadError, setAgentsLoadError] = React.useState('');
  const loadError = agentsLoadError || runsLoadError;
  const [showEndedRuns, setShowEndedRuns] = React.useState(false);
  const isOpen = request.status === 'open';

  React.useEffect(() => {
    let cancelled = false;
    listChangeRequestAgents()
      .then((next) => {
        if (cancelled) return;
        setAgents(next);
        setAgentsLoadError('');
      })
      .catch((cause) => !cancelled && setAgentsLoadError(errorText(cause)));
    return () => {
      cancelled = true;
    };
  }, []);
  // Coming back to the tab shows the runs as they are now.
  React.useEffect(() => {
    void reloadRuns();
  }, [reloadRuns]);

  const anyStarting = runs.some((run) => run.status === 'starting');

  const start = async (agent: ChangeRequestAgentDefinition) => {
    setStartingAgentId(agent.id);
    setError('');
    try {
      const run = await startChangeRequestAgent(request.number, agent.id);
      updateRuns(request.number, (current) => [...current, run]);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setStartingAgentId(null);
    }
  };

  const [deletingContainer, setDeletingContainer] = React.useState(false);
  // A container exists while any run that reached it has not ended.
  const hasContainer = runs.some((run) => run.droneId && run.status !== 'ended');
  const deleteContainer = async () => {
    const confirmed = await confirmDialog({
      title: 'Delete the agent container?',
      message:
        "Deletes this change request's agent container and every agent chat in it. The next agent you start makes a new container from the current base image.",
      confirmLabel: 'Delete container',
      destructive: true,
    });
    if (!confirmed) return;
    setDeletingContainer(true);
    setError('');
    try {
      await deleteChangeRequestAgentContainer(request.number);
      await reloadRuns();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setDeletingContainer(false);
    }
  };
  const deleteRun = async (run: ChangeRequestAgentRun) => {
    const name = run.chatName ?? run.agentName;
    const confirmed = await confirmDialog({
      title: `Delete “${name}”?`,
      message: run.status === 'ended' || !run.droneId
        ? 'Removes it from this change request.'
        : 'Deletes its chat and removes it from this change request. Its comments stay. The other agents keep running.',
      confirmLabel: 'Delete agent',
      destructive: true,
    });
    if (!confirmed) return;
    setError('');
    try {
      await deleteChangeRequestAgentRun(request.number, run.id);
      updateRuns(request.number, (current) => current.filter((candidate) => candidate.id !== run.id));
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  if (!isOpen && runs.length === 0) return null;
  // Live runs grouped by agent, newest agent first; runs whose container is gone fold away below them.
  const groups = groupRunsByAgent(runs.filter((run) => run.status !== 'ended'));
  const ended = [...runs].filter((run) => run.status === 'ended').reverse();
  const menuMode = Boolean(agents && agents.length > MAX_START_BUTTONS);
  const agentById = new Map((agents ?? []).map((agent) => [agent.id, agent]));
  // A row per agent that never ran here, with only its start button; with many agents the menu starts those.
  const idleAgents =
    isOpen && !menuMode
      ? (agents ?? []).filter((agent) => !groups.some((group) => group.runs[0]!.definitionId === agent.id))
      : [];
  const startButton = (agent: ChangeRequestAgentDefinition | undefined, again: boolean) =>
    isOpen && agent ? (
      <StartButton
        name={agent.name}
        again={again}
        starting={startingAgentId === agent.id}
        disabled={startingAgentId !== null}
        onStart={() => void start(agent)}
      />
    ) : (
      <RowSlot />
    );
  const renderRun = (run: ChangeRequestAgentRun, action: React.ReactNode = <RowSlot />) => (
    <AgentRunRow
      key={run.id}
      run={run}
      currentRevision={request.revision}
      action={action}
      onDelete={() => void deleteRun(run)}
    />
  );
  const startMenu =
    isOpen && agents && agents.length > MAX_START_BUTTONS ? (
      <UiMenuSelect
        variant="toolbar"
        value=""
        entries={agents.map((agent) => ({
          value: agent.id,
          label: agent.name,
          searchText: `${agent.name} ${agent.initialMessage}`,
        }))}
        onValueChange={(id) => {
          const agent = agents.find((candidate) => candidate.id === id);
          if (agent) void start(agent);
        }}
        disabled={startingAgentId !== null}
        searchable
        searchPlaceholder="Find an agent"
        triggerLabel={
          <span className="flex items-center gap-1.5 text-[var(--fg-secondary)]">
            <PlayIcon />
            {startingAgentId ? 'Starting…' : 'Start agent'}
          </span>
        }
        panelClassName="left-auto right-0 w-72"
        menuClassName="max-h-72 overflow-y-auto"
      />
    ) : null;
  return (
    <section aria-labelledby={`change-request-${request.number}-agents`}>
      <div className="flex min-w-0 items-center gap-2">
        <h3 id={`change-request-${request.number}-agents`} className="mr-auto text-caption font-[var(--weight-medium)] text-[var(--muted)]">
          Agents
        </h3>
        {startMenu}
      </div>
      {isOpen && agents?.length === 0 ? (
        <p className="mt-1 text-10 text-[var(--muted-dim)]">Define agents in Settings → Change requests.</p>
      ) : null}
      {error || loadError ? (
        <p role="alert" className="mt-2 break-words text-10 text-[var(--red)]">{error || loadError}</p>
      ) : null}
      {groups.length > 0 || idleAgents.length > 0 || ended.length > 0 ? (
        // However many agents ran, the list scrolls instead of pushing the rest of the tab away.
        <div className="-mx-2 mt-1.5 max-h-96 overflow-y-auto text-10">
          <ol>
            {groups.map((group) => {
              const action = startButton(agentById.get(group.runs[0]!.definitionId ?? ''), true);
              return group.runs.length === 1 ? (
                renderRun(group.runs[0]!, action)
              ) : (
                <AgentRunGroup key={group.key} runs={group.runs} action={action} renderRun={(run) => renderRun(run)} />
              );
            })}
            {idleAgents.map((agent) => (
              <li key={agent.id} className="flex min-w-0 items-center gap-2 rounded-[var(--radius-small)] px-2 py-1 hover:bg-[var(--hover)]">
                <span aria-label="Not started" className="h-2 w-2 shrink-0 rounded-full border border-[var(--muted-dim)]" />
                <span className="min-w-0 flex-1 truncate text-[var(--muted)]">
                  {agent.name}
                </span>
                {startButton(agent, false)}
                <RowSlot />
              </li>
            ))}
          </ol>
          {ended.length > 0 ? (
            <div>
              <button
                type="button"
                aria-expanded={showEndedRuns}
                className="flex w-full items-center gap-1.5 rounded-[var(--radius-small)] px-2 py-1 text-left text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
                onClick={() => setShowEndedRuns((value) => !value)}
              >
                <Chevron open={showEndedRuns} />
                {ended.length === 1 ? '1 earlier run' : `${ended.length} earlier runs`}
              </button>
              {showEndedRuns ? <ol className="pl-3">{ended.map((run) => renderRun(run))}</ol> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {hasContainer ? (
        // A rare, destructive action: quiet until pointed at, and it asks first.
        <button
          type="button"
          className="mt-2 text-10 text-[var(--muted-dim)] hover:text-[var(--red)] hover:underline disabled:pointer-events-none disabled:opacity-50"
          disabled={anyStarting || deletingContainer}
          onClick={() => void deleteContainer()}
        >
          {deletingContainer ? 'Deleting container…' : 'Delete container'}
        </button>
      ) : null}
    </section>
  );
}

type AgentRunGroupData = { key: string; runs: ChangeRequestAgentRun[] };

/** Runs of the same agent together, newest first, the agent with the newest run on top. */
function groupRunsByAgent(runs: readonly ChangeRequestAgentRun[]): AgentRunGroupData[] {
  const groups = new Map<string, ChangeRequestAgentRun[]>();
  for (const run of [...runs].reverse()) {
    const key = run.definitionId ?? `name:${run.agentName}`;
    const group = groups.get(key);
    if (group) group.push(run);
    else groups.set(key, [run]);
  }
  return [...groups].map(([key, groupRuns]) => ({ key, runs: groupRuns }));
}

/** One agent started several times: its latest run and a count, opening to every run. */
function AgentRunGroup({
  runs,
  action,
  renderRun,
}: {
  runs: readonly ChangeRequestAgentRun[];
  action: React.ReactNode;
  renderRun: (run: ChangeRequestAgentRun) => React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const latest = runs[0]!;
  const working = runs.filter((run) => run.status === 'starting').length;
  const failed = runs.filter((run) => run.status === 'failed').length;
  const summary = [
    `${runs.length} runs`,
    ...(working ? [`${working} starting`] : []),
    ...(failed ? [`${failed} failed`] : []),
  ].join(' · ');
  const toggle = () => setOpen((value) => !value);
  return (
    <li>
      <div className="group flex min-w-0 items-center gap-2 rounded-[var(--radius-small)] px-2 py-1 hover:bg-[var(--hover)]">
        <button
          type="button"
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={toggle}
        >
          <StatusDot status={latest.status} />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-[var(--weight-medium)] text-[var(--fg-secondary)]">{latest.agentName}</span>
            <span className="text-[var(--muted-dim)]"> · {summary}</span>
          </span>
          <span className="shrink-0 text-[var(--muted-dim)]">
            {relativeChangeRequestTime(latest.createdAt)}
          </span>
        </button>
        {action}
        <button
          type="button"
          aria-label={open ? 'Hide runs' : 'Show runs'}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-small)] text-[var(--muted)] hover:text-[var(--fg-secondary)]"
          onClick={toggle}
        >
          <Chevron open={open} />
        </button>
      </div>
      {open ? <ol className="pl-3">{runs.map(renderRun)}</ol> : null}
    </li>
  );
}

/** Keeps the trailing columns lined up in rows without that control. */
function RowSlot() {
  return <span className="h-5 w-5 shrink-0" aria-hidden="true" />;
}

function StartButton({
  name,
  again,
  starting,
  disabled,
  onStart,
}: {
  name: string;
  again: boolean;
  starting: boolean;
  disabled: boolean;
  onStart: () => void;
}) {
  const label = again ? `Start another ${name}` : `Start ${name}`;
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onStart}
      // Starting again is a hover action on a row that ran; an agent that never ran shows it outright.
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-small)] text-[var(--muted)] hover:text-[var(--green)] disabled:pointer-events-none ${starting ? 'animate-pulse text-[var(--accent)]' : again ? 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 disabled:!opacity-0' : 'disabled:opacity-40'}`}
    >
      <PlayIcon />
    </button>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={`h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true">
      <path d="m6 4 4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function AgentRunRow({
  run,
  currentRevision,
  action,
  onDelete,
}: {
  run: ChangeRequestAgentRun;
  currentRevision: number;
  /** The agent's start button, on its row when it ran once. */
  action: React.ReactNode;
  onDelete: () => void;
}) {
  const canOpen = Boolean(run.droneId && run.chatName) && run.status !== 'ended';
  const name = run.chatName ?? run.agentName;
  const detail = runDetail(run, currentRevision);
  return (
    <li
      className="group flex min-w-0 items-start gap-2 rounded-[var(--radius-small)] px-2 py-1 hover:bg-[var(--hover)]"
      data-change-request-agent-run={run.id}
    >
      <span className="flex h-5 shrink-0 items-center">
        <StatusDot status={run.status} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex h-5 min-w-0 items-center gap-2">
          {canOpen ? (
            <button
              type="button"
              className="min-w-0 truncate font-[var(--weight-medium)] text-[var(--fg-secondary)] hover:text-[var(--accent)] hover:underline"
              onClick={() => requestOpenDroneChat(run.droneId!, run.chatName!, { keepWorkspace: true })}
            >
              {name}
            </button>
          ) : (
            <span className="min-w-0 truncate text-[var(--muted)]">{name}</span>
          )}
          <span className="ml-auto shrink-0 text-[var(--muted-dim)]">
            {relativeChangeRequestTime(run.createdAt)}
          </span>
        </div>
        {detail ? (
          <div
            className={run.status === 'failed' ? 'break-words text-[var(--red)]' : 'truncate text-[var(--muted-dim)]'}
          >
            {detail}
          </div>
        ) : null}
      </div>
      {action}
      {run.status === 'starting' ? (
        <RowSlot />
      ) : (
        <button
          type="button"
          aria-label={`Delete ${name}`}
          onClick={onDelete}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-small)] text-[var(--muted-dim)] opacity-0 transition-opacity hover:text-[var(--red)] focus-visible:opacity-100 group-hover:opacity-100"
        >
          <TrashIcon />
        </button>
      )}
    </li>
  );
}

/** Only what the row's name and dot don't already say: progress, a failure, or an older revision. */
function runDetail(run: ChangeRequestAgentRun, currentRevision: number): string {
  if (run.status === 'starting') return `${run.phase ?? 'Starting'}…`;
  if (run.status === 'failed') return `Failed: ${run.error ?? 'unknown error'}`;
  return run.revision !== null && run.revision !== currentRevision ? `Started on revision ${run.revision}` : '';
}

function StatusDot({ status }: { status: ChangeRequestAgentRun['status'] }) {
  const color =
    status === 'running'
      ? 'var(--green)'
      : status === 'starting'
        ? 'var(--accent)'
        : status === 'failed'
          ? 'var(--red)'
          : 'var(--muted-dim)';
  return (
    <span
      aria-label={status === 'running' ? 'Started' : status}
      className={`h-2 w-2 shrink-0 rounded-full ${status === 'starting' ? 'animate-pulse' : ''}`}
      style={{ background: color }}
    />
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3 w-3" aria-hidden="true">
      <path d="M5 3.5v9l7-4.5-7-4.5Z" fill="currentColor" />
    </svg>
  );
}
