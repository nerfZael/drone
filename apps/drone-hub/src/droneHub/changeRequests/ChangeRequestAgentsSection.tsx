import React from 'react';
import type {
  ChangeRequestAgentDefinition,
  ChangeRequestAgentRun,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import { UiButton, UiMenuSelect } from '../../ui/components';
import { confirmDialog } from '../../ui/AppConfirmDialog';
import { requestOpenDroneChat } from '../app/open-drone-chat-request';
import {
  deleteChangeRequestAgentContainer,
  deleteChangeRequestAgentRun,
  listChangeRequestAgentRuns,
  listChangeRequestAgents,
  startChangeRequestAgent,
} from './change-request-agents-api';
import { relativeChangeRequestTime } from './change-request-presentation';

const STARTING_POLL_MS = 2_000;
/** Up to this many agents get a button each; more go in one searchable menu. */
const MAX_START_BUTTONS = 6;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Start the agents defined in Settings → Change requests on this request, and open the chats they started. */
export function ChangeRequestAgentsSection({ request }: { request: ChangeRequestView }) {
  const [agents, setAgents] = React.useState<ChangeRequestAgentDefinition[] | null>(null);
  const [runs, setRuns] = React.useState<ChangeRequestAgentRun[]>([]);
  const [startingAgentId, setStartingAgentId] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  // Kept apart from start errors: the next successful refresh clears it.
  const [loadError, setLoadError] = React.useState('');
  const [showEndedRuns, setShowEndedRuns] = React.useState(false);
  const isOpen = request.status === 'open';

  const reloadRuns = React.useCallback(async () => {
    try {
      setRuns(await listChangeRequestAgentRuns(request.number));
      setLoadError('');
    } catch (cause) {
      setLoadError(errorText(cause));
    }
  }, [request.number]);

  React.useEffect(() => {
    let cancelled = false;
    listChangeRequestAgents()
      .then((next) => !cancelled && setAgents(next))
      .catch((cause) => !cancelled && setLoadError(errorText(cause)));
    return () => {
      cancelled = true;
    };
  }, []);
  // Status changes (merged, closed) end the runs on the Hub.
  React.useEffect(() => {
    void reloadRuns();
  }, [reloadRuns, request.status]);

  const anyStarting = runs.some((run) => run.status === 'starting');
  React.useEffect(() => {
    if (!anyStarting) return;
    const timer = window.setInterval(() => void reloadRuns(), STARTING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [anyStarting, reloadRuns]);

  const start = async (agent: ChangeRequestAgentDefinition) => {
    setStartingAgentId(agent.id);
    setError('');
    try {
      const run = await startChangeRequestAgent(request.number, agent.id);
      setRuns((current) => [...current, run]);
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
      setRuns((current) => current.filter((candidate) => candidate.id !== run.id));
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  if (!isOpen && runs.length === 0) return null;
  // Live runs grouped by agent, newest agent first; runs whose container is gone fold away below them.
  const groups = groupRunsByAgent(runs.filter((run) => run.status !== 'ended'));
  const ended = [...runs].filter((run) => run.status === 'ended').reverse();
  const renderRun = (run: ChangeRequestAgentRun) => (
    <AgentRunRow key={run.id} run={run} onDelete={() => void deleteRun(run)} />
  );
  return (
    <section
      className="mt-6 overflow-hidden rounded-[var(--radius-large)] border border-[var(--border-subtle)]"
      aria-labelledby={`change-request-${request.number}-agents`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
        <h3
          id={`change-request-${request.number}-agents`}
          className="mr-auto text-10 font-[var(--weight-semibold)] text-[var(--fg-secondary)]"
        >
          Agents
        </h3>
        {isOpen && agents?.length === 0 ? (
          <span className="text-9 text-[var(--muted-dim)]">Define agents in Settings → Change requests.</span>
        ) : null}
        {hasContainer ? (
          // A rare, destructive action: quiet until pointed at, and it asks first.
          <UiButton
            size="small"
            variant="ghost"
            className="text-[var(--muted)] hover:text-[var(--red)]"
            loading={deletingContainer}
            disabled={anyStarting}
            title={
              anyStarting
                ? 'Wait until the starting agents have started or failed.'
                : 'Delete the agent container and its chats, for instance after changing the base image'
            }
            onClick={() => void deleteContainer()}
          >
            Delete container
          </UiButton>
        ) : null}
        {isOpen && agents && agents.length > MAX_START_BUTTONS ? (
          <UiMenuSelect
            variant="toolbar"
            value=""
            entries={agents.map((agent) => ({
              value: agent.id,
              label: agent.name,
              title: agent.initialMessage,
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
            title={`Start one of ${agents.length} agents`}
            panelClassName="left-auto right-0 w-72"
            menuClassName="max-h-72 overflow-y-auto"
          />
        ) : isOpen && agents?.length ? (
          <div className="flex flex-wrap gap-1.5">
            {agents.map((agent) => (
              <UiButton
                key={agent.id}
                size="small"
                loading={startingAgentId === agent.id}
                leadingIcon={<PlayIcon />}
                title={agent.initialMessage}
                onClick={() => void start(agent)}
              >
                {agent.name}
              </UiButton>
            ))}
          </div>
        ) : null}
      </div>
      {error || loadError ? (
        <p role="alert" className="px-3 pb-2 text-10 text-[var(--red)]">{error || loadError}</p>
      ) : null}
      {runs.length > 0 ? (
        // However many agents ran, the list scrolls inside the card instead of pushing the conversation down.
        <div className="max-h-80 overflow-y-auto border-t border-[var(--border-subtle)] text-10">
          {groups.length > 0 ? (
            <ol className="divide-y divide-[var(--border-subtle)]">
              {groups.map((group) =>
                group.runs.length === 1 ? (
                  renderRun(group.runs[0]!)
                ) : (
                  <AgentRunGroup key={group.key} runs={group.runs} renderRun={renderRun} />
                ),
              )}
            </ol>
          ) : null}
          {ended.length > 0 ? (
            <div className={groups.length > 0 ? 'border-t border-[var(--border-subtle)]' : undefined}>
              <button
                type="button"
                aria-expanded={showEndedRuns}
                className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-9 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
                onClick={() => setShowEndedRuns((value) => !value)}
              >
                <Chevron open={showEndedRuns} />
                {ended.length === 1 ? '1 earlier run' : `${ended.length} earlier runs`}
                <span className="text-[var(--muted-dim)]">· container deleted</span>
              </button>
              {showEndedRuns ? (
                <ol className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                  {ended.map(renderRun)}
                </ol>
              ) : null}
            </div>
          ) : null}
        </div>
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
  renderRun,
}: {
  runs: readonly ChangeRequestAgentRun[];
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
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--hover)]"
        onClick={() => setOpen((value) => !value)}
      >
        <StatusDot status={latest.status} />
        <span className="min-w-0 truncate font-[var(--weight-medium)] text-[var(--fg-secondary)]">{latest.agentName}</span>
        <span className="min-w-0 flex-1 truncate text-[var(--muted-dim)]">{summary}</span>
        <span className="shrink-0 text-[var(--muted-dim)]" title={latest.createdAt}>
          {relativeChangeRequestTime(latest.createdAt)}
        </span>
        <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--muted)]">
          <Chevron open={open} />
        </span>
      </button>
      {open ? (
        <ol className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] bg-[var(--surface-softest)] pl-4">
          {runs.map(renderRun)}
        </ol>
      ) : null}
    </li>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={`h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true">
      <path d="m6 4 4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function AgentRunRow({ run, onDelete }: { run: ChangeRequestAgentRun; onDelete: () => void }) {
  const canOpen = Boolean(run.droneId && run.chatName) && run.status !== 'ended';
  const name = run.chatName ?? run.agentName;
  return (
    <li className="group flex min-w-0 items-center gap-2 px-3 py-1.5" data-change-request-agent-run={run.id}>
      <StatusDot status={run.status} />
      {canOpen ? (
        <button
          type="button"
          className="min-w-0 truncate font-[var(--weight-medium)] text-[var(--fg-secondary)] hover:text-[var(--accent)] hover:underline"
          title={`Open ${name}`}
          onClick={() => requestOpenDroneChat(run.droneId!, run.chatName!)}
        >
          {name}
        </button>
      ) : (
        <span className="min-w-0 truncate text-[var(--muted)]">{name}</span>
      )}
      <span className="min-w-0 flex-1 truncate text-[var(--muted-dim)]" title={run.error ?? undefined}>
        {runDetail(run)}
      </span>
      <span className="shrink-0 text-[var(--muted-dim)]" title={run.createdAt}>
        {relativeChangeRequestTime(run.createdAt)}
      </span>
      {run.status === 'starting' ? (
        <span className="h-5 w-5 shrink-0" aria-hidden="true" />
      ) : (
        <button
          type="button"
          aria-label={`Delete ${name}`}
          title={`Delete ${name}`}
          onClick={onDelete}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-small)] text-[var(--muted-dim)] opacity-0 transition-opacity hover:bg-[var(--hover)] hover:text-[var(--red)] focus-visible:opacity-100 group-hover:opacity-100"
        >
          <TrashIcon />
        </button>
      )}
    </li>
  );
}

function runDetail(run: ChangeRequestAgentRun): string {
  const revision = run.revision !== null ? `revision ${run.revision}` : '';
  if (run.status === 'starting') return `${run.phase ?? 'Starting'}…`;
  if (run.status === 'failed') return `Failed: ${run.error ?? 'unknown error'}`;
  if (run.status === 'ended') return revision ? `${revision} · container deleted` : 'Container deleted';
  return revision;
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
