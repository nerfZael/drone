import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

import type { AgentLimitSnapshot, AgentLimitWindow } from '@drone/assistant-chat';

import { CodexAppServerConnection } from '../../codex-app-server';

const execFileAsync = promisify(execFile);

/** Each read starts a CLI process for a couple of CPU-seconds, so not more often than this. */
const READ_INTERVAL_MS = 5 * 60_000;
const CODEX_TIMEOUT_MS = 20_000;
const CLAUDE_TIMEOUT_MS = 30_000;

const WEEK_MINUTES = 10_080;
const SESSION_MINUTES = 300;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_MS = 24 * 60 * 60_000;

/**
 * `/usage` prints times like "Nov 12, 6am (Europe/Zagreb)" or "6:30pm" in the host's zone, which is the Hub's own.
 * Null when the wording isn't one of these: the bar still works, with the reset time unknown.
 */
export function parseClaudeResetTime(text: string, now: Date): string | null {
  const match = /^(?:([a-z]{3})[a-z]* (\d{1,2})(?:,| at) )?(\d{1,2})(?::(\d{2}))? ?(am|pm)\b/i.exec(text.trim());
  if (!match) return null;
  const hour = (Number(match[3]) % 12) + (match[5]!.toLowerCase() === 'pm' ? 12 : 0);
  const minute = Number(match[4] ?? 0);
  if (!match[1]) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
    if (today.getTime() <= now.getTime()) today.setDate(today.getDate() + 1);
    return today.toISOString();
  }
  const month = MONTHS.indexOf(match[1].toLowerCase());
  if (month < 0) return null;
  const date = new Date(now.getFullYear(), month, Number(match[2]), hour, minute);
  // A December read of a January reset.
  if (date.getTime() < now.getTime() - 30 * DAY_MS) date.setFullYear(date.getFullYear() + 1);
  return date.toISOString();
}

/** The limit windows in `/usage` text; null when it has none, as with an API-key login or a failed read. */
export function parseClaudeUsageReport(text: string, now: Date): AgentLimitWindow[] | null {
  const windows = text.split('\n').flatMap((line): AgentLimitWindow[] => {
    const match = /^\s*Current (week|session)(?: \((.+?)\))?: (\d+(?:\.\d+)?)% used(?: · resets (.+))?\s*$/.exec(line);
    if (!match) return [];
    const weekly = match[1] === 'week';
    const scope = match[2] && match[2] !== 'all models' ? match[2] : null;
    const usedPercent = Number(match[3]);
    return [{
      id: `${match[1]}${scope ? `:${scope}` : ''}`,
      minutes: weekly ? WEEK_MINUTES : SESSION_MINUTES,
      usedPercent,
      resetsAt: match[4] ? parseClaudeResetTime(match[4], now) : null,
      ...(scope ? { label: `${scope} ${weekly ? 'weekly' : '5-hour'} limit` } : {}),
    }];
  });
  // The account-wide weekly limit first, whatever order the lines come in: it's the one the bar shows.
  windows.sort((a, b) => Number(Boolean(a.label)) - Number(Boolean(b.label)));
  return windows.length ? windows : null;
}

function isoFromEpochSeconds(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? new Date(value * 1000).toISOString() : null;
}

/** Codex's `account/rateLimits/read` answer; null when it has no windows, as with an API-key login. */
export function parseCodexLimits(result: any, observedAt: string): AgentLimitSnapshot | null {
  const limits = result?.rateLimits;
  const windows = [['primary', limits?.primary], ['secondary', limits?.secondary]].flatMap(
    ([id, window]: any): AgentLimitWindow[] =>
      typeof window?.usedPercent === 'number' && Number.isFinite(window.usedPercent)
        ? [{
            id,
            minutes: typeof window.windowDurationMins === 'number' ? window.windowDurationMins : null,
            usedPercent: window.usedPercent,
            resetsAt: isoFromEpochSeconds(window.resetsAt),
          }]
        : [],
  );
  if (!windows.length) return null;
  const balance = limits?.credits?.hasCredits && !limits.credits.unlimited ? limits.credits.balance : undefined;
  return {
    agent: 'codex',
    windows,
    observedAt,
    ...(typeof limits?.planType === 'string' ? { plan: limits.planType } : {}),
    ...(typeof balance === 'string' ? { credits: balance } : {}),
  };
}

async function readCodexLimitsFromAppServer(): Promise<unknown> {
  const connection = new CodexAppServerConnection({ launchScript: 'exec codex app-server' });
  // The call's own timeout starts after the App Server's startup handshake, which this one covers too.
  const deadline = setTimeout(() => connection.stop(), CODEX_TIMEOUT_MS);
  deadline.unref?.();
  try {
    return await connection.call('account/rateLimits/read', { excludeResetCreditDetails: true }, CODEX_TIMEOUT_MS);
  } finally {
    clearTimeout(deadline);
    connection.stop();
  }
}

/**
 * `claude -p /usage` runs in the CLI and never reaches a model. Everything optional is off (settings, hooks, MCP
 * servers, session files) so that a background check starts fast and leaves nothing behind.
 * An API key would replace the subscription login, and the report with it, so it is unset after the login profile.
 */
async function readClaudeUsageFromCli(): Promise<string> {
  const { stdout } = await execFileAsync(
    'bash',
    ['-lc', `unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN; exec claude -p /usage --model haiku --output-format json --no-session-persistence --strict-mcp-config --mcp-config '{"mcpServers":{}}' --setting-sources "" < /dev/null`],
    { cwd: os.tmpdir(), timeout: CLAUDE_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
  );
  return stdout;
}

/**
 * How much of each weekly limit is used, for the sidebar. Both CLIs answer for the whole account, wherever it was
 * spent. Reads happen only while the sidebar asks, and failures keep the last known numbers.
 */
export class AgentLimitsService {
  private claude: AgentLimitSnapshot | null = null;
  private codex: AgentLimitSnapshot | null = null;
  private readAt = 0;
  private reading: Promise<void> | null = null;
  private claudeStopped = false;
  private readonly lastFailure = new Map<string, string>();

  constructor(
    private readonly deps: {
      readClaudeUsage?: () => Promise<string>;
      readCodexLimits?: () => Promise<unknown>;
      now?: () => number;
    } = {},
  ) {}

  snapshot(): AgentLimitSnapshot[] {
    return [this.claude, this.codex].filter((item): item is AgentLimitSnapshot => item !== null);
  }

  /** Brings the numbers up to date when a read is due. */
  async refresh(): Promise<void> {
    const now = this.now();
    if (now - this.readAt >= READ_INTERVAL_MS && !this.reading) {
      this.readAt = now;
      this.reading = Promise.all([
        this.read('Claude', () => this.readClaude()),
        this.read('Codex', () => this.readCodex()),
      ]).then(() => undefined).finally(() => { this.reading = null; });
    }
    await this.reading;
  }

  /** A CLI that isn't installed fails the same way at every read, so only a new failure is logged. */
  private async read(agent: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
      this.lastFailure.delete(agent);
    } catch (error: any) {
      const message = String(error?.message ?? error);
      if (this.lastFailure.get(agent) !== message) console.warn(`${agent} limits unavailable:`, message);
      this.lastFailure.set(agent, message);
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async readClaude(): Promise<void> {
    if (this.claudeStopped) return;
    const stdout = await (this.deps.readClaudeUsage ?? readClaudeUsageFromCli)();
    // The CLI's JSON is one line, the last: a login shell's profile can print ahead of it.
    const output = JSON.parse(stdout.trim().split('\n').pop() ?? '');
    // A CLI that stopped treating /usage as a command would answer it with the model, spending the account's limit
    // every few minutes. Better no bar until the Hub restarts.
    if (Number(output?.num_turns) > 0 || Number(output?.total_cost_usd) > 0) {
      this.claudeStopped = true;
      this.claude = null;
      console.warn('Claude /usage reached the model; no longer checking Claude limits until the Hub restarts.');
      return;
    }
    const observed = new Date(this.now());
    const windows = parseClaudeUsageReport(String(output?.result ?? ''), observed);
    if (windows) this.claude = { agent: 'claude', windows, observedAt: observed.toISOString() };
  }

  private async readCodex(): Promise<void> {
    const result = await (this.deps.readCodexLimits ?? readCodexLimitsFromAppServer)();
    // An answer without windows isn't a failure: the login changed, so the old numbers no longer apply.
    this.codex = parseCodexLimits(result, new Date(this.now()).toISOString());
  }
}

let service: AgentLimitsService | null = null;

export function getAgentLimitsService(): AgentLimitsService {
  service ??= new AgentLimitsService();
  return service;
}
