import { describe, expect, test } from 'bun:test';

import type { AgentLimitSnapshot, AgentLimitWindow } from '@drone/assistant-chat';

import {
  formatLimitDuration,
  limitBarColor,
  limitDetailLines,
  limitUsedPercent,
  limitWindowLabel,
  mainLimitWindow,
} from '../src/droneHub/usage/agent-limits-format';

const NOW = Date.parse('2026-11-09T12:00:00.000Z');
const window = (over: Partial<AgentLimitWindow> = {}): AgentLimitWindow => ({
  id: 'seven_day',
  minutes: 10_080,
  usedPercent: 12.4,
  resetsAt: '2026-11-12T05:00:00.000Z',
  ...over,
});

describe('agent limit bars', () => {
  test('show the weekly window, else the longest', () => {
    const hours = window({ id: 'five_hour', minutes: 300 });
    const weekly = window();
    expect(mainLimitWindow([hours, weekly])).toBe(weekly);
    expect(mainLimitWindow([hours, window({ id: 'day', minutes: 1440 })])?.id).toBe('day');
    expect(mainLimitWindow([])).toBeNull();
  });

  test('start over once the reset time has passed', () => {
    expect(limitUsedPercent(window(), NOW)).toBeCloseTo(12.4);
    expect(limitUsedPercent(window({ resetsAt: '2026-11-09T11:00:00.000Z' }), NOW)).toBe(0);
    expect(limitUsedPercent(window({ usedPercent: 130 }), NOW)).toBe(100);
  });

  test('turn yellow at 80 and red at 95', () => {
    expect(limitBarColor(79)).toBe('var(--accent)');
    expect(limitBarColor(80)).toBe('var(--yellow)');
    expect(limitBarColor(95)).toBe('var(--red)');
  });

  test('name windows and durations plainly', () => {
    expect(limitWindowLabel(10_080)).toBe('Weekly limit');
    expect(limitWindowLabel(300)).toBe('5-hour limit');
    expect(formatLimitDuration(2 * 86_400_000 + 15 * 3_600_000 + 60_000)).toBe('2d 15h');
    expect(formatLimitDuration(3 * 3_600_000 + 20 * 60_000)).toBe('3h 20m');
    expect(formatLimitDuration(30_000)).toBe('under a minute');
  });

  test('explain the numbers in the tooltip', () => {
    const snapshot: AgentLimitSnapshot = {
      agent: 'codex',
      windows: [window()],
      observedAt: '2026-11-09T11:55:00.000Z',
      plan: 'pro',
      credits: '62073.13',
    };
    const lines = limitDetailLines(snapshot, NOW);
    expect(lines[0]).toBe('12% used');
    expect(lines[1]).toBe('Resets in 2d 17h');
    expect(lines).toContain('Plan: Pro');
    expect(lines).toContain(`Credits: ${(62073).toLocaleString()}`);
    expect(lines).toContain('Updated 5m ago');
  });

  test('name a model\'s own limit in the tooltip', () => {
    const lines = limitDetailLines({
      agent: 'claude',
      windows: [window(), window({ id: 'week:Fable', label: 'Fable weekly limit', usedPercent: 0 })],
      observedAt: '2026-11-09T11:55:00.000Z',
    }, NOW);
    expect(lines).toContain('Fable weekly limit: 0% used. Resets in 2d 17h');
  });

  test('say so when the limit is reached', () => {
    const lines = limitDetailLines({ agent: 'claude', windows: [window({ usedPercent: 100 })], observedAt: '2026-11-09T11:55:00.000Z' }, NOW);
    expect(lines[0]).toBe('Limit reached');
    expect(lines.at(-1)).toBe('Updated 5m ago');
  });
});
