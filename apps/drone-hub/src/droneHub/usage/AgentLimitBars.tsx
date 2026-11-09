import React from 'react';
import type { AgentLimitSnapshot } from '@drone/assistant-chat';

import { UiTooltip } from '../../ui/components';
import { requestJson } from '../http';
import {
  limitBarColor,
  limitDetailLines,
  limitUsedPercent,
  limitWindowLabel,
  mainLimitWindow,
} from './agent-limits-format';

const POLL_MS = 60_000;
const AGENT_LABELS: Record<AgentLimitSnapshot['agent'], string> = { claude: 'Claude', codex: 'Codex' };

function useAgentLimits(): AgentLimitSnapshot[] {
  const [agents, setAgents] = React.useState<AgentLimitSnapshot[]>([]);
  React.useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    const load = async () => {
      if (loading || document.visibilityState !== 'visible') return;
      loading = true;
      try {
        const data = await requestJson<{ agents: AgentLimitSnapshot[] }>('/api/usage/limits', { signal: controller.signal });
        if (!controller.signal.aborted) setAgents(data.agents);
      } catch {
        // The last numbers stay up; a fresh array re-renders them so that the tooltip's age keeps counting.
        if (!controller.signal.aborted) setAgents((current) => [...current]);
      } finally {
        loading = false;
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);
  return agents;
}

/** One bar per agent with a known limit: how much of the week is used, details on hover. */
export const AgentLimitBars = React.memo(function AgentLimitBars() {
  const agents = useAgentLimits();
  const nowMs = Date.now();
  const rows = agents.flatMap((snapshot) => {
    const window = mainLimitWindow(snapshot.windows);
    return window ? [{ snapshot, window, used: limitUsedPercent(window, nowMs) }] : [];
  });
  if (!rows.length) return null;
  return (
    <div
      aria-label="Agent usage limits"
      className="flex shrink-0 flex-col gap-1 border-t border-[var(--border)] px-3 py-1.5"
    >
      {rows.map(({ snapshot, window, used }) => {
        const label = AGENT_LABELS[snapshot.agent];
        const percent = Math.round(used);
        const windowLabel = window.label ?? limitWindowLabel(window.minutes);
        return (
          <UiTooltip
            key={snapshot.agent}
            side="top"
            align="start"
            className="!flex w-full"
            content={
              <span className="flex flex-col gap-0.5 whitespace-normal text-left">
                <span className="font-[var(--weight-medium)] text-[var(--fg)]">
                  {label} · {windowLabel}
                </span>
                {limitDetailLines(snapshot, nowMs).map((line) => <span key={line}>{line}</span>)}
              </span>
            }
          >
            <div
              role="meter"
              tabIndex={0}
              aria-label={`${label} ${windowLabel}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="flex w-full min-w-0 items-center gap-2 text-10 text-[var(--muted)] outline-none"
            >
              <span className="w-10 shrink-0">{label}</span>
              <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--surface-soft)]">
                <span
                  className="block h-full rounded-full"
                  style={{ width: `${used}%`, background: limitBarColor(used) }}
                />
              </span>
              <span className="w-7 shrink-0 text-right tabular-nums">{percent}%</span>
            </div>
          </UiTooltip>
        );
      })}
    </div>
  );
});
