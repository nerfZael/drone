import React from 'react';
import type {
  ChangeRequestAgentDefinition,
  ChangeRequestAgentRun,
  ChangeRequestView,
} from '@drone/hub-model/change-requests';

import { UiButton } from '../../ui/components';
import { requestOpenDroneChat } from '../app/open-drone-chat-request';
import {
  listChangeRequestAgentRuns,
  listChangeRequestAgents,
  startChangeRequestAgent,
} from './change-request-agents-api';
import { relativeChangeRequestTime } from './change-request-presentation';

const STARTING_POLL_MS = 2_000;
const VISIBLE_RUNS = 4;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Start the agents defined in Settings → Change requests on this request, and open the chats they started. */
export function ChangeRequestAgentsSection({ request }: { request: ChangeRequestView }) {
  const [agents, setAgents] = React.useState<ChangeRequestAgentDefinition[] | null>(null);
  const [runs, setRuns] = React.useState<ChangeRequestAgentRun[]>([]);
  const [startingAgentId, setStartingAgentId] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  // Kept apart from start errors: the next successful refresh clears it.
  const [loadError, setLoadError] = React.useState('');
  const [showAllRuns, setShowAllRuns] = React.useState(false);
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

  if (!isOpen && runs.length === 0) return null;
  // Newest first; older runs fold away.
  const ordered = [...runs].reverse();
  const shown = showAllRuns ? ordered : ordered.slice(0, VISIBLE_RUNS);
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
        {isOpen && agents?.length ? (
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
        <ol className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] text-10">
          {shown.map((run) => (
            <AgentRunRow key={run.id} run={run} />
          ))}
        </ol>
      ) : null}
      {runs.length > VISIBLE_RUNS ? (
        <button
          type="button"
          className="w-full border-t border-[var(--border-subtle)] px-3 py-1.5 text-left text-9 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)]"
          onClick={() => setShowAllRuns((value) => !value)}
        >
          {showAllRuns ? 'Show fewer' : `Show all ${runs.length} runs`}
        </button>
      ) : null}
    </section>
  );
}

function AgentRunRow({ run }: { run: ChangeRequestAgentRun }) {
  const canOpen = Boolean(run.droneId && run.chatName) && run.status !== 'ended';
  const name = run.chatName ?? run.agentName;
  return (
    <li className="flex min-w-0 items-center gap-2 px-3 py-1.5" data-change-request-agent-run={run.id}>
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

function PlayIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="h-3 w-3" aria-hidden="true">
      <path d="M5 3.5v9l7-4.5-7-4.5Z" fill="currentColor" />
    </svg>
  );
}
