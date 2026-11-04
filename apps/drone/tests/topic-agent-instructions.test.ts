import { afterEach, expect, test } from 'bun:test';
import { droneHubMcpInstructions } from '../src/hub/mcp-server';
import { setTopicsEnabledForAgents } from '../src/hub/topics/topic-hooks';

afterEach(() => setTopicsEnabledForAgents(false));

test('agents are told about Topics only while Topics are on', () => {
  setTopicsEnabledForAgents(false);
  expect(droneHubMcpInstructions()).not.toContain('list_my_topics');
  expect(droneHubMcpInstructions()).toContain('set_current_worktree');
  setTopicsEnabledForAgents(true);
  expect(droneHubMcpInstructions()).toContain('list_my_topics');
});
