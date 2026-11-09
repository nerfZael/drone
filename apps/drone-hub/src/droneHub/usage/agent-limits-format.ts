import type { AgentLimitSnapshot, AgentLimitWindow } from '@drone/assistant-chat';

const WEEK_MINUTES = 7 * 24 * 60;

/** The window the bar shows: the weekly one, else the longest there is. */
export function mainLimitWindow(windows: readonly AgentLimitWindow[]): AgentLimitWindow | null {
  const weekly = windows.find((window) => window.minutes === WEEK_MINUTES);
  if (weekly) return weekly;
  return [...windows].sort((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0))[0] ?? null;
}

/** A window past its reset time has started over, whenever the agent last reported it. */
export function limitUsedPercent(window: AgentLimitWindow, nowMs: number): number {
  if (window.resetsAt !== null && Date.parse(window.resetsAt) <= nowMs) return 0;
  return Math.min(100, Math.max(0, window.usedPercent));
}

export function limitBarColor(usedPercent: number): string {
  if (usedPercent >= 95) return 'var(--red)';
  if (usedPercent >= 80) return 'var(--yellow)';
  return 'var(--accent)';
}

export function limitWindowLabel(minutes: number | null): string {
  if (minutes === null) return 'Limit';
  if (minutes === WEEK_MINUTES) return 'Weekly limit';
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}-day limit`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour limit`;
  return `${minutes}-minute limit`;
}

/** "2d 15h", "3h 20m", "12m": the two largest units, for a countdown or an age. */
export function formatLimitDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return 'under a minute';
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
  return `${rest}m`;
}

function formatResetTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** The countdown, then the date it lands on: one line each, so neither wraps in the tooltip. */
export function limitResetLines(window: AgentLimitWindow, nowMs: number): string[] {
  if (window.resetsAt === null) return ['Reset time unknown'];
  const resetMs = Date.parse(window.resetsAt);
  if (resetMs <= nowMs) return [`Reset ${formatResetTime(resetMs)}`];
  return [`Resets in ${formatLimitDuration(resetMs - nowMs)}`, formatResetTime(resetMs)];
}

function formatCredits(balance: string): string {
  const value = Number(balance);
  return Number.isFinite(value) ? Math.floor(value).toLocaleString() : balance;
}

function capitalized(value: string): string {
  return value ? `${value[0]!.toUpperCase()}${value.slice(1)}` : value;
}

/** The tooltip's lines under its title. */
export function limitDetailLines(snapshot: AgentLimitSnapshot, nowMs: number): string[] {
  const main = mainLimitWindow(snapshot.windows);
  if (!main) return [];
  const others = snapshot.windows.filter((window) => window !== main);
  const used = limitUsedPercent(main, nowMs);
  return [
    used >= 100 ? 'Limit reached' : `${Math.round(used)}% used`,
    ...limitResetLines(main, nowMs),
    ...others.map((window) =>
      `${window.label ?? limitWindowLabel(window.minutes)}: ${Math.round(limitUsedPercent(window, nowMs))}% used. ${limitResetLines(window, nowMs)[0]}`,
    ),
    ...(snapshot.plan ? [`Plan: ${capitalized(snapshot.plan)}`] : []),
    ...(snapshot.credits ? [`Credits: ${formatCredits(snapshot.credits)}`] : []),
    `Updated ${formatLimitDuration(nowMs - Date.parse(snapshot.observedAt))} ago`,
  ];
}
