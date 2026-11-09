import { describe, expect, test } from 'bun:test';

import {
  AgentLimitsService,
  parseClaudeResetTime,
  parseClaudeUsageReport,
  parseCodexLimits,
} from '../src/hub/usage/AgentLimits';

const NOW = new Date(2026, 10, 9, 15, 0);
const REPORT = `You are currently using your subscription to power your Claude Code usage

Current week (all models): 13% used · resets Nov 12, 6am (Europe/Zagreb)
Current week (Fable): 0% used · resets Nov 12, 6am (Europe/Zagreb)

What's contributing to your usage?
Last 24h · 333 requests · 3 sessions
  90%  Start fresh when you switch tasks · run /clear`;

const cliOutput = (result: string, extra: object = {}) =>
  JSON.stringify({ type: 'result', result, num_turns: 0, total_cost_usd: 0, ...extra });

describe('Claude /usage report', () => {
  test('reads the weekly windows, account-wide first', () => {
    const windows = parseClaudeUsageReport(REPORT, NOW)!;
    expect(windows.map((window) => window.id)).toEqual(['week', 'week:Fable']);
    expect(windows[0]).toEqual({
      id: 'week',
      minutes: 10_080,
      usedPercent: 13,
      resetsAt: new Date(2026, 10, 12, 6, 0).toISOString(),
    });
    expect(windows[1]?.label).toBe('Fable weekly limit');
  });

  test('reads a session window and a reached limit', () => {
    const [window] = parseClaudeUsageReport('Current session: 100% used · resets 6:30pm (Europe/Zagreb)', NOW)!;
    expect(window).toMatchObject({ id: 'session', minutes: 300, usedPercent: 100 });
    expect(window?.resetsAt).toBe(new Date(2026, 10, 9, 18, 30).toISOString());
  });

  test('has nothing to show without limit lines', () => {
    expect(parseClaudeUsageReport('You are using an API key', NOW)).toBeNull();
    expect(parseClaudeUsageReport('Last 24h · 90% something', NOW)).toBeNull();
  });

  test('keeps the percent when the reset time is worded differently', () => {
    const [window] = parseClaudeUsageReport('Current week (all models): 40% used · resets soon', NOW)!;
    expect(window).toMatchObject({ usedPercent: 40, resetsAt: null });
  });

  test('places bare times on their next occurrence and early-year dates in the next year', () => {
    expect(parseClaudeResetTime('6am', NOW)).toBe(new Date(2026, 10, 10, 6, 0).toISOString());
    expect(parseClaudeResetTime('12pm', new Date(2026, 10, 9, 9, 0))).toBe(new Date(2026, 10, 9, 12, 0).toISOString());
    expect(parseClaudeResetTime('Jan 2, 12am', new Date(2026, 11, 30, 9, 0))).toBe(new Date(2027, 0, 2, 0, 0).toISOString());
  });
});

describe('Codex limits', () => {
  test('reads windows, plan and credits', () => {
    const snapshot = parseCodexLimits({
      ordinaryUsageAllowed: true,
      rateLimits: {
        primary: { usedPercent: 2, windowDurationMins: 10_080, resetsAt: 1794393940 },
        secondary: null,
        credits: { hasCredits: true, unlimited: false, balance: '62073.13' },
        planType: 'pro',
      },
    }, '2026-11-09T10:00:00.000Z');
    expect(snapshot).toMatchObject({ agent: 'codex', plan: 'pro', credits: '62073.13' });
    expect(snapshot?.windows).toEqual([
      { id: 'primary', minutes: 10_080, usedPercent: 2, resetsAt: new Date(1794393940 * 1000).toISOString() },
    ]);
  });

  test('has nothing to show without windows', () => {
    expect(parseCodexLimits({ rateLimits: { primary: null, secondary: null } }, '2026-11-09T10:00:00.000Z')).toBeNull();
  });
});

describe('AgentLimitsService', () => {
  const noCodex = async () => ({ rateLimits: { primary: null, secondary: null } });

  test('reads at most once per interval', async () => {
    let now = 1_000_000;
    let calls = 0;
    const limits = new AgentLimitsService({
      now: () => now,
      readCodexLimits: noCodex,
      readClaudeUsage: async () => { calls += 1; return cliOutput(REPORT); },
    });
    await limits.refresh();
    now += 60_000;
    await limits.refresh();
    expect(calls).toBe(1);
    now += 5 * 60_000;
    await limits.refresh();
    expect(calls).toBe(2);
    expect(limits.snapshot()[0]?.windows[0]?.usedPercent).toBe(13);
  });

  test('keeps the last numbers when a read fails', async () => {
    let now = 1_000_000;
    let fail = false;
    const limits = new AgentLimitsService({
      now: () => now,
      readClaudeUsage: async () => { if (fail) throw new Error('offline'); return cliOutput(REPORT); },
      readCodexLimits: async () => {
        if (fail) throw new Error('offline');
        return { rateLimits: { primary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: 1794393940 } } };
      },
    });
    await limits.refresh();
    fail = true;
    now += 5 * 60_000;
    await limits.refresh();
    expect(limits.snapshot().map((item) => item.agent)).toEqual(['claude', 'codex']);
    expect(limits.snapshot()[1]?.windows[0]?.usedPercent).toBe(40);
  });

  test('drops Codex numbers when a read answers without windows', async () => {
    let now = 1_000_000;
    let windows: object = { primary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: 1794393940 } };
    const limits = new AgentLimitsService({
      now: () => now,
      readClaudeUsage: async () => cliOutput('You are using an API key'),
      readCodexLimits: async () => ({ rateLimits: windows }),
    });
    await limits.refresh();
    expect(limits.snapshot().map((item) => item.agent)).toEqual(['codex']);
    windows = { primary: null, secondary: null };
    now += 5 * 60_000;
    await limits.refresh();
    expect(limits.snapshot()).toEqual([]);
  });

  test('reads the CLI\'s JSON past whatever a login shell printed first', async () => {
    const limits = new AgentLimitsService({
      readCodexLimits: noCodex,
      readClaudeUsage: async () => `Welcome back\n${cliOutput(REPORT)}\n`,
    });
    await limits.refresh();
    expect(limits.snapshot()[0]?.windows[0]?.usedPercent).toBe(13);
  });

  test('drops the bar when /usage starts reaching the model', async () => {
    let now = 1_000_000;
    let reply = cliOutput(REPORT);
    const limits = new AgentLimitsService({
      now: () => now,
      readCodexLimits: noCodex,
      readClaudeUsage: async () => reply,
    });
    await limits.refresh();
    expect(limits.snapshot()).toHaveLength(1);
    reply = cliOutput('Sure, what usage?', { num_turns: 1, total_cost_usd: 0.001 });
    now += 5 * 60_000;
    await limits.refresh();
    expect(limits.snapshot()).toEqual([]);
  });

  test('stops checking Claude if /usage ever reaches the model', async () => {
    let now = 1_000_000;
    let calls = 0;
    const limits = new AgentLimitsService({
      now: () => now,
      readCodexLimits: noCodex,
      readClaudeUsage: async () => { calls += 1; return cliOutput('Sure, what usage?', { num_turns: 1, total_cost_usd: 0.001 }); },
    });
    await limits.refresh();
    now += 5 * 60_000;
    await limits.refresh();
    expect(calls).toBe(1);
    expect(limits.snapshot()).toEqual([]);
  });
});
