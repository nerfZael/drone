import { describe, expect, test } from 'bun:test';

import { AgentModelCatalogService } from '../src/hub/agent-model-catalog/service';
import { registerAgentModelCatalogRoutes } from '../src/hub/agent-model-catalog/routes';
import {
  parseAgentModelList,
  parseClaudeEmbeddedModels,
  parseClaudeModelHelp,
  parseClaudeModels,
  parseCodexModelCache,
  parseCodexModelCacheFetchedAt,
} from '../src/hub/agent-model-catalog/parsers';
import { modelListCommands } from '../src/hub/agent-model-catalog/adapters';
import type { AgentModelCatalogRuntime } from '../src/hub/agent-model-catalog/types';
import { HubRouter } from '../src/hub/hub-router';

describe('agent model catalog', () => {
  test('normalizes JSON catalogs with defaults and model-specific reasoning', () => {
    expect(
      parseAgentModelList(
        JSON.stringify({
          models: [
            {
              id: 'gpt-test',
              label: 'GPT Test',
              default: true,
              reasoning_levels: ['low', 'high', 'high'],
              default_reasoning_level: 'high',
            },
          ],
        }),
      ),
    ).toEqual([
      {
        id: 'gpt-test',
        label: 'GPT Test',
        isDefault: true,
        reasoningLevels: ['low', 'high'],
        defaultReasoningLevel: 'high',
      },
    ]);
  });

  test('reads Codex model cache metadata', () => {
    const cache = JSON.stringify({
      fetched_at: '2026-09-05T00:01:02.123456789Z',
      current_model: 'gpt-current',
      models: [
        {
          slug: 'gpt-current',
          display_name: 'GPT Current',
          visibility: 'list',
          priority: 1,
          supported_reasoning_levels: [
            { effort: 'medium', description: 'Balanced' },
            { effort: 'high', description: 'Deeper reasoning' },
          ],
          default_reasoning_level: 'medium',
        },
      ],
    });
    expect(parseCodexModelCacheFetchedAt(cache)).toBe('2026-09-05T00:01:02.123Z');
    expect(parseCodexModelCache(cache)).toEqual([
      {
        id: 'gpt-current',
        label: 'GPT Current',
        isCurrent: true,
        reasoningLevels: ['medium', 'high'],
        defaultReasoningLevel: 'medium',
      },
    ]);
  });

  test('discovers versioned Claude models without treating a prompt as a command', async () => {
    const commands: string[] = [];
    const help = `
      --model <model>  Model for the current session. Provide an alias for the latest model
                       (e.g. 'fable', 'opus', or 'sonnet') or a model's full name
                       (e.g. 'claude-fable-5').
    `;
    expect(parseClaudeModelHelp(help).map((model) => model.id)).toEqual([
      'fable',
      'opus',
      'sonnet',
    ]);
    expect(modelListCommands('claude', help)).toEqual([]);
    const embeddedModels = [
      'id:"claude-sonnet-4-6",family:"sonnet",display_name:"Sonnet 4.6"',
      'id:"claude-sonnet-5",family:"sonnet",display_name:"Sonnet 5"',
      'id:"claude-fable-5",family:"fable",display_name:"Fable 5"',
      'id:"claude-fable-5-1",family:"fable",display_name:"Fable 5.1"',
      'id:"claude-opus-4-8",family:"opus",display_name:"Opus 4.8"',
      'id:"claude-opus-5",family:"opus",display_name:"Opus 5"',
      'id:"claude-haiku-4-5",family:"haiku",display_name:"Haiku 4.5"',
    ].join('\n');
    expect(parseClaudeEmbeddedModels(embeddedModels).map((model) => model.id)).toEqual([
      'claude-sonnet-5',
      'claude-fable-5-1',
      'claude-opus-5',
      'claude-haiku-4-5',
    ]);

    const runtime: AgentModelCatalogRuntime = {
      async runContainer(_containerName, command) {
        commands.push(command);
        if (command.startsWith('command -v')) return { code: 0 };
        if (command === 'claude --help') return { code: 0, stdout: help };
        if (command === 'claude --version') return { code: 0, stdout: '2.1.260' };
        if (command.includes('grep -aoE')) return { code: 0, stdout: embeddedModels };
        throw new Error(`Unexpected Claude discovery command: ${command}`);
      },
      async runHost() {
        return { code: 1 };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };

    const result = await new AgentModelCatalogService(runtime).get({
      agentId: 'claude',
      target: { runtime: 'container', containerName: 'drone-a' },
    });

    expect(result.models.map((model) => model.id)).toEqual([
      'claude-sonnet-5',
      'claude-fable-5-1',
      'claude-opus-5',
      'claude-haiku-4-5',
    ]);
    // Claude Code takes --effort for each model; unset, it uses the user's own setting.
    for (const model of result.models) {
      expect(model.reasoningLevels).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
      expect(model.defaultReasoningLevel).toBe('');
    }
    expect(commands.slice(0, 3)).toEqual([
      'command -v claude >/dev/null 2>&1',
      'claude --help',
      'claude --version',
    ]);
    expect(commands[3]).toContain('grep -aoE');
  });

  test('Claude takes the newest model of each family from the host CLI when the catalog probe has an older one', async () => {
    const container = [
      'id:"claude-opus-5",family:"opus",display_name:"Opus 5"',
      'id:"claude-sonnet-5",family:"sonnet",display_name:"Sonnet 5"',
    ].join('\n');
    const host = [
      'id:"claude-opus-5-5",family:"opus",display_name:"Opus 5.5"',
      'id:"claude-opus-5",family:"opus",display_name:"Opus 5"',
      'id:"claude-sonnet-5",family:"sonnet",display_name:"Sonnet 5"',
    ].join('\n');
    const runtime: AgentModelCatalogRuntime = {
      async runContainer(_containerName, command) {
        if (command.startsWith('command -v')) return { code: 0 };
        if (command === 'claude --help') return { code: 0, stdout: '' };
        if (command === 'claude --version') return { code: 0, stdout: '2.1.263' };
        if (command.includes('grep -aoE')) return { code: 0, stdout: container };
        throw new Error(`Unexpected command: ${command}`);
      },
      async runHost(command) {
        return command.includes('grep -aoE') ? { code: 0, stdout: host } : { code: 1 };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };
    const result = await new AgentModelCatalogService(runtime).get({
      agentId: 'claude',
      target: { runtime: 'container', containerName: 'probe' },
    });
    expect(result.models.map((model) => model.id)).toEqual(['claude-sonnet-5', 'claude-opus-5-5']);
  });

  test("Claude's cached model catalog wins over the embedded table: main section first, runnable versions only", () => {
    const catalog = (fetchedAt: number, models: unknown[]) =>
      `@@claude-catalog ${JSON.stringify({ version: 2, fetchedAt, catalog: { config: { id: 'cc', models } } })}`;
    const current = catalog(2_000, [
      { id: 'claude-opus-5-5', name: 'Opus 5.5', section: 'main', min_claude_code_version: '2.1.280' },
      { id: 'claude-fable-5-1', name: 'Fable 5.1', section: 'overflow', min_claude_code_version: '2.1.251' },
      { id: 'claude-fable-5-2', name: 'Fable 5.2', section: 'main', min_claude_code_version: '2.1.290' },
      { id: 'claude-next', name: 'Next', section: 'main', min_claude_code_version: '2.1.400' },
      { id: 'claude-haiku-5-5', name: 'Haiku 5.5', section: 'main' },
    ]);
    const embedded = 'id:"claude-fable-5-1",family:"fable",display_name:"Fable 5.1"';
    const output = (version: string, ...lines: string[]) => [`@@claude-version ${version} (Claude Code)`, ...lines, embedded].join('\n');

    expect(parseClaudeModels(output('2.1.319', current)).map((model) => [model.id, model.label])).toEqual([
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-fable-5-2', 'Fable 5.2'],
      ['claude-haiku-5-5', 'Haiku 5.5'],
      ['claude-fable-5-1', 'Fable 5.1'],
    ]);
    // The newest catalog wins whichever CLI cached it, filtered by that CLI's version.
    const older = catalog(1_000, [{ id: 'claude-opus-5', name: 'Opus 5', section: 'main' }]);
    expect(parseClaudeModels([output('2.1.285', current), output('2.1.400', older)].join('\n')).map((model) => model.id))
      .toEqual(['claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-1']);
    // No catalog, or a half-written one: the embedded table.
    expect(parseClaudeModels(output('2.1.319', '@@claude-catalog {"version":2,"fetch')).map((model) => model.id))
      .toEqual(['claude-fable-5-1']);
  });

  test("Claude uses the host's cached model catalog when the catalog probe has none", async () => {
    const host = [
      '@@claude-version 2.1.319 (Claude Code)',
      `@@claude-catalog ${JSON.stringify({ fetchedAt: 1, catalog: { config: { models: [
        { id: 'claude-fable-5-2', name: 'Fable 5.2', section: 'main' },
        { id: 'claude-fable-5-1', name: 'Fable 5.1', section: 'overflow' },
      ] } } })}`,
      'id:"claude-fable-5-1",family:"fable",display_name:"Fable 5.1"',
    ].join('\n');
    const runtime: AgentModelCatalogRuntime = {
      async runContainer(_containerName, command) {
        if (command.startsWith('command -v')) return { code: 0 };
        if (command === 'claude --help') return { code: 0, stdout: '' };
        if (command === 'claude --version') return { code: 0, stdout: '2.1.300' };
        if (command.includes('grep -aoE')) {
          return { code: 0, stdout: '@@claude-version 2.1.300 (Claude Code)\nid:"claude-fable-5-1",family:"fable",display_name:"Fable 5.1"' };
        }
        throw new Error(`Unexpected command: ${command}`);
      },
      async runHost(command) {
        return command.includes('grep -aoE') ? { code: 0, stdout: host } : { code: 1 };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };
    const result = await new AgentModelCatalogService(runtime).get({
      agentId: 'claude',
      target: { runtime: 'container', containerName: 'probe' },
    });
    expect(result.models.map((model) => model.id)).toEqual(['claude-fable-5-2', 'claude-fable-5-1']);
  });

  test('uses an updated Codex cache even while the Drone Hub catalog is still fresh', async () => {
    const discoveredAt = '2026-01-01T00:00:00.000Z';
    let containerCalls = 0;
    const hostCommands: string[] = [];
    const runtime: AgentModelCatalogRuntime = {
      async runContainer() {
        containerCalls += 1;
        return { code: 1 };
      },
      async runHost(command) {
        hostCommands.push(command);
        return {
          code: 0,
          stdout: JSON.stringify({
            fetched_at: '2026-01-01T00:01:00.000Z',
            models: [
              { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol', visibility: 'list' },
              { slug: 'gpt-5.6-terra', display_name: 'GPT-5.6-Terra', visibility: 'list' },
              { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6-Luna', visibility: 'list' },
            ],
          }),
        };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
      now: () => Date.parse('2026-01-01T00:01:00.000Z'),
    };
    const service = new AgentModelCatalogService(runtime, {
      read: () => ({
        key: 'v3:shared:codex',
        agentId: 'codex',
        runtime: 'container',
        models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }] as any,
        discoveredAt,
      }),
      async write() {},
    });

    const result = await service.get({
      agentId: 'codex',
      target: { runtime: 'container', containerName: 'drone-a' },
    });

    expect(result.models.map((model) => model.id)).toEqual([
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-5.6-luna',
    ]);
    expect(result.source).toBe('cache');
    expect(result.discoveredAt).toBe('2026-01-01T00:01:00.000Z');
    expect(containerCalls).toBe(0);
    expect(hostCommands).toHaveLength(1);
    expect(hostCommands[0]).toContain('CODEX_HOME');
    expect(hostCommands[0]).not.toContain('/dvm-data/home/.codex/models_cache.json');
    expect(hostCommands[0]).not.toContain('stat -c %Y');
  });

  test('does not roll a Codex catalog back to an older host cache snapshot', async () => {
    const runtime: AgentModelCatalogRuntime = {
      async runContainer() {
        return { code: 1 };
      },
      async runHost() {
        return {
          code: 0,
          stdout: JSON.stringify({
            fetched_at: '2026-09-05T00:00:00.000Z',
            models: [{ slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol' }],
          }),
        };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };
    const service = new AgentModelCatalogService(runtime, {
      read: () => ({
        key: 'v5:shared:codex',
        agentId: 'codex',
        runtime: 'host',
        models: [{ id: 'gpt-6-astra', label: 'GPT-6-Astra' }] as any,
        discoveredAt: '2026-09-05T01:00:00.000Z',
        installationFingerprint: 'host:codex-cache',
      }),
      async write() {
        throw new Error('an older snapshot must not be written');
      },
    });

    const result = await service.get({
      agentId: 'codex',
      target: { runtime: 'container', containerName: 'drone-a' },
      forceRefresh: true,
    });

    expect(result.models.map((model) => model.id)).toEqual(['gpt-6-astra']);
    expect(result.source).toBe('cache');
  });

  test('uses Codex visibility and priority metadata', () => {
    expect(
      parseCodexModelCache(
        JSON.stringify({
          models: [
            {
              slug: 'gpt-legacy',
              display_name: 'GPT Legacy',
              visibility: 'list',
              supported_in_api: true,
              priority: 10,
            },
            {
              slug: 'codex-auto-review',
              display_name: 'Codex Auto Review',
              visibility: 'hide',
              supported_in_api: true,
              priority: 1,
            },
            {
              slug: 'gpt-chatgpt-only',
              display_name: 'GPT ChatGPT Only',
              visibility: 'list',
              supported_in_api: false,
              priority: 2,
            },
            {
              slug: 'gpt-5.6-sol',
              display_name: 'GPT-5.6-Sol',
              visibility: 'list',
              supported_in_api: true,
              priority: 3,
            },
          ],
        }),
      ),
    ).toEqual([
      {
        id: 'gpt-chatgpt-only',
        label: 'GPT ChatGPT Only',
        reasoningLevels: [],
        defaultReasoningLevel: '',
      },
      {
        id: 'gpt-5.6-sol',
        label: 'GPT-5.6-Sol',
        reasoningLevels: [],
        defaultReasoningLevel: '',
      },
      {
        id: 'gpt-legacy',
        label: 'GPT Legacy',
        reasoningLevels: [],
        defaultReasoningLevel: '',
      },
    ]);
  });

  test('shares one in-flight probe and caches it across containers', async () => {
    let modelListCalls = 0;
    const runtime: AgentModelCatalogRuntime = {
      async runContainer(_containerName, command) {
        if (command.startsWith('command -v')) return { code: 0 };
        if (command.endsWith('--help')) return { code: 0, stdout: '--list-models' };
        if (command.endsWith('--version')) return { code: 0, stdout: 'codex 1.2.3' };
        if (command.endsWith('--list-models')) {
          modelListCalls += 1;
          return {
            code: 0,
            stdout: JSON.stringify({ models: [{ id: 'gpt-shared', default: true }] }),
          };
        }
        return { code: 1 };
      },
      async runHost() {
        return { code: 1 };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };
    const service = new AgentModelCatalogService(runtime);
    const request = {
      agentId: 'codex' as const,
      target: {
        runtime: 'container' as const,
        containerName: 'drone-a',
      },
    };

    const [first, second] = await Promise.all([service.get(request), service.get(request)]);
    const fromAnotherDrone = await service.get({
      ...request,
      target: { ...request.target, containerName: 'drone-b' },
    });

    expect(first.models[0]?.id).toBe('gpt-shared');
    expect(second.models).toEqual(first.models);
    expect(fromAnotherDrone.source).toBe('cache');
    expect(modelListCalls).toBe(1);
  });

  test('shares one catalog across host and container discovery', async () => {
    let hostModelListCalls = 0;
    let containerCalls = 0;
    const runtime: AgentModelCatalogRuntime = {
      async runContainer() {
        containerCalls += 1;
        return { code: 1 };
      },
      async runHost(command) {
        if (command.startsWith('command -v')) return { code: 0 };
        if (command.endsWith('--help')) return { code: 0, stdout: '--list-models' };
        if (command.endsWith('--version')) return { code: 0, stdout: 'codex 1.2.3' };
        if (command.endsWith('--list-models')) {
          hostModelListCalls += 1;
          return {
            code: 0,
            stdout: JSON.stringify({ models: [{ id: 'gpt-shared' }] }),
          };
        }
        return { code: 1 };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };
    const service = new AgentModelCatalogService(runtime);

    const host = await service.get({
      agentId: 'codex',
      target: { runtime: 'host' },
      forceRefresh: true,
    });
    const container = await service.get({
      agentId: 'codex',
      target: {
        runtime: 'container',
        containerName: 'drone-a',
      },
    });

    expect(host.models[0]?.id).toBe('gpt-shared');
    expect(container.models).toEqual(host.models);
    expect(container.source).toBe('cache');
    expect(hostModelListCalls).toBe(1);
    expect(containerCalls).toBe(0);
  });

  test('keeps the last good catalog when a refresh fails', async () => {
    let now = Date.parse('2026-01-01T00:00:00.000Z');
    let failing = false;
    let modelListCalls = 0;
    const runtime: AgentModelCatalogRuntime = {
      async runContainer(_containerName, command) {
        if (command.startsWith('command -v')) return { code: 0 };
        if (command.endsWith('--help')) return { code: 0, stdout: '--list-models' };
        if (command.endsWith('--version')) return { code: 0, stdout: 'agent 1.2.3' };
        if (command.endsWith('--list-models')) {
          modelListCalls += 1;
          return failing
            ? { code: 1, stderr: 'temporary failure' }
            : { code: 0, stdout: JSON.stringify({ models: [{ id: 'stable-model' }] }) };
        }
        return { code: 1 };
      },
      async runHost() {
        return { code: 1 };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
      now: () => now,
    };
    const service = new AgentModelCatalogService(runtime);
    const request = {
      agentId: 'pi' as const,
      target: {
        runtime: 'container' as const,
        containerName: 'drone-a',
      },
    };

    expect((await service.get(request)).models[0]?.id).toBe('stable-model');
    now += 7 * 60 * 60 * 1000;
    failing = true;
    const failedRefresh = await service.get({ ...request, forceRefresh: true });
    const callsAfterFailure = modelListCalls;
    const cached = await service.get(request);

    expect(failedRefresh.models[0]?.id).toBe('stable-model');
    expect(failedRefresh.stale).toBe(true);
    expect(cached.models[0]?.id).toBe('stable-model');
    expect(cached.error).toContain('No models discovered');
    expect(modelListCalls).toBe(callsAfterFailure);
  });

  test('normalizes catalogs loaded from older persisted cache entries', async () => {
    const discoveredAt = new Date().toISOString();
    const runtime: AgentModelCatalogRuntime = {
      async runContainer() {
        return { code: 1 };
      },
      async runHost() {
        return { code: 1 };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };
    const service = new AgentModelCatalogService(runtime, {
      read: () => ({
        key: 'v2:host:codex',
        agentId: 'codex',
        runtime: 'host',
        models: [{ id: 'cached-model', label: 'Cached Model' }] as any,
        discoveredAt,
      }),
      async write() {},
    });

    expect(
      (
        await service.get({
          agentId: 'codex',
          target: { runtime: 'host' },
        })
      ).models,
    ).toEqual([
      {
        id: 'cached-model',
        label: 'Cached Model',
        reasoningLevels: [],
        defaultReasoningLevel: '',
      },
    ]);
  });

  test('does not parse failed command output as a model', async () => {
    const runtime: AgentModelCatalogRuntime = {
      async runContainer(_containerName, command) {
        if (command.startsWith('command -v')) return { code: 0 };
        if (command.endsWith('--help')) return { code: 0, stdout: '--list-models' };
        if (command.endsWith('--version')) return { code: 0, stdout: 'pi 1.2.3' };
        return { code: 1, stderr: 'error' };
      },
      async runHost() {
        return { code: 1, stderr: 'error' };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };
    const service = new AgentModelCatalogService(runtime);
    const result = await service.get({
      agentId: 'pi',
      target: {
        runtime: 'container',
        containerName: 'drone-a',
      },
    });

    expect(result.models).toEqual([]);
    expect(result.error).toContain('No models discovered');
  });

  test('discovers models from an agent installed on the host', async () => {
    const hostCommands: string[] = [];
    const runtime: AgentModelCatalogRuntime = {
      async runContainer() {
        return { code: 1 };
      },
      async runHost(command) {
        hostCommands.push(command);
        if (command.startsWith('command -v')) return { code: 0 };
        if (command === 'opencode --help') return { code: 0, stdout: 'models  list models' };
        if (command === 'opencode --version') return { code: 0, stdout: '1.2.3' };
        if (command === 'opencode models --json') {
          return { code: 0, stdout: JSON.stringify({ models: [{ id: 'host-model' }] }) };
        }
        return { code: 1 };
      },
      hostModelListCommand: () => null,
      timeoutMs: () => 1_000,
    };

    const result = await new AgentModelCatalogService(runtime).get({
      agentId: 'opencode',
      target: { runtime: 'host' },
      forceRefresh: true,
    });

    expect(result.models[0]?.id).toBe('host-model');
    expect(result.source).toBe('live');
    expect(hostCommands).toContain('command -v opencode >/dev/null 2>&1');
  });

  test('refreshes every installed host agent and reports skipped agents', async () => {
    const responses: Array<{ status: number; body: any }> = [];
    const discoveredAgents: string[] = [];
    const router = new HubRouter(
      (_response, status, body) => responses.push({ status, body }),
      async () => ({}),
    );
    registerAgentModelCatalogRoutes(router, {
      normalizeBuiltinAgentId: (value: string) => value,
      nativeModelCatalog: async () => ({ models: [] }),
      loadLifecycleRegistry: async () => ({ drones: {} }),
      droneRuntime: () => 'host',
      hostAgentInstalled: async (agentId: string) => agentId === 'codex' || agentId === 'opencode',
      discoverModels: async ({ agentId, forceRefresh, runtime }: any) => {
        expect(forceRefresh).toBe(true);
        expect(runtime).toBe('host');
        discoveredAgents.push(agentId);
        return {
          models: [{ id: `${agentId}-model`, label: `${agentId} model` }],
          source: 'live',
          discoveredAt: '2026-01-01T00:00:00.000Z',
        };
      },
    });

    await router.handle(
      { method: 'POST' } as any,
      {} as any,
      new URL('http://hub.test/api/model-catalog/refresh'),
    );

    expect(discoveredAgents.sort()).toEqual(['codex', 'opencode']);
    expect(responses[0]?.status).toBe(200);
    expect(responses[0]?.body).toMatchObject({
      ok: true,
      runtime: 'host',
      catalogs: [
        { agent: 'cursor', installed: false, models: [] },
        { agent: 'codex', installed: true, models: [{ id: 'codex-model' }] },
        { agent: 'claude', installed: false, models: [] },
        { agent: 'opencode', installed: true, models: [{ id: 'opencode-model' }] },
        { agent: 'pi', installed: false, models: [] },
        { agent: 'blip', installed: false, models: [] },
      ],
    });
  });

  test('passes an explicit provider to native model discovery', async () => {
    const responses: Array<{ status: number; body: any }> = [];
    const providers: Array<string | undefined> = [];
    const router = new HubRouter(
      (_response, status, body) => responses.push({ status, body }),
      async () => ({}),
    );
    registerAgentModelCatalogRoutes(router, {
      normalizeBuiltinAgentId: () => null,
      nativeModelCatalog: async (provider?: string) => {
        providers.push(provider);
        return {
          provider,
          models: [{
            provider,
            id: 'gemini-model',
            reasoningLevels: ['high'],
            defaultReasoningLevel: 'high',
          }],
        };
      },
      loadLifecycleRegistry: async () => ({ drones: {} }),
      droneRuntime: () => 'container',
      hostAgentInstalled: async () => false,
      discoverModels: async () => ({ models: [] }),
    });

    await router.handle(
      { method: 'GET' } as any,
      {} as any,
      new URL('http://hub.test/api/model-catalog?agent=native&provider=openrouter'),
    );

    expect(providers).toEqual(['openrouter']);
    expect(responses[0]).toMatchObject({
      status: 200,
      body: {
        ok: true,
        agent: 'native',
        provider: 'openrouter',
        models: [{ id: 'gemini-model', reasoningLevels: ['high'] }],
      },
    });
  });

  test('asks native discovery for every provider when a picker wants them all', async () => {
    const providers: Array<string | undefined> = [];
    const router = new HubRouter(() => {}, async () => ({}));
    registerAgentModelCatalogRoutes(router, {
      normalizeBuiltinAgentId: () => null,
      nativeModelCatalog: async (provider?: string) => {
        providers.push(provider);
        return { models: [] };
      },
      loadLifecycleRegistry: async () => ({ drones: {} }),
      droneRuntime: () => 'container',
      hostAgentInstalled: async () => false,
      discoverModels: async () => ({ models: [] }),
    });
    for (const query of ['agent=native&providers=all', 'agent=native&providers=all&provider=gemini', 'agent=native']) {
      await router.handle({ method: 'GET' } as any, {} as any, new URL(`http://hub.test/api/model-catalog?${query}`));
    }
    // An explicit provider still narrows it, and without providers=all the catalog is the one provider's, as before.
    expect(providers).toEqual(['all', 'gemini', undefined]);
  });

  test('host catalogs do not hydrate the drone registry', async () => {
    const responses: any[] = [];
    const router = new HubRouter((_response, status, body) => responses.push({ status, body }), async () => ({}));
    registerAgentModelCatalogRoutes(router, {
      normalizeBuiltinAgentId: () => 'codex',
      nativeModelCatalog: async () => ({ models: [] }),
      loadLifecycleRegistry: async () => { throw new Error('Host catalogs must not load drones'); },
      droneRuntime: (drone: any) => drone.runtime,
      hostAgentInstalled: async () => true,
      discoverModels: async () => ({ models: [{ id: 'test-model' }], source: 'live' }),
    });
    await router.handle({ method: 'GET' } as any, {} as any,
      new URL('http://hub.test/api/model-catalog?agent=codex&runtime=host'));
    expect(responses[0]).toMatchObject({ status: 200, body: { models: [{ id: 'test-model' }] } });
  });

  test('uses another shared container when the first catalog probe fails', async () => {
    const responses: Array<{ status: number; body: any }> = [];
    const calls: Array<{ containerName: string; forceRefresh: boolean }> = [];
    const router = new HubRouter(
      (_response, status, body) => responses.push({ status, body }),
      async () => ({}),
    );
    registerAgentModelCatalogRoutes(router, {
      normalizeBuiltinAgentId: (value: string) => value === 'codex' ? 'codex' : null,
      nativeModelCatalog: async () => ({ models: [] }),
      loadLifecycleRegistry: async () => ({
        drones: {
          'drone-a': { runtime: 'container', containerName: 'container-a' },
          'drone-b': { runtime: 'container', containerName: 'container-b' },
        },
      }),
      droneRuntime: (drone: any) => drone.runtime,
      hostAgentInstalled: async () => false,
      discoverModels: async (request: any) => {
        calls.push({
          containerName: request.containerName,
          forceRefresh: request.forceRefresh,
        });
        return request.containerName === 'container-a'
          ? {
              models: [],
              source: 'none',
              discoveredAt: '2026-01-01T00:00:00.000Z',
              error: 'container unavailable',
            }
          : {
              models: [{ id: 'gpt-shared', label: 'GPT Shared' }],
              source: 'live',
              discoveredAt: '2026-01-01T00:00:01.000Z',
            };
      },
    });

    await router.handle(
      { method: 'GET' } as any,
      {} as any,
      new URL('http://hub.test/api/model-catalog?agent=codex&runtime=container'),
    );

    expect(calls).toEqual([
      { containerName: 'container-a', forceRefresh: false },
      { containerName: 'container-b', forceRefresh: true },
    ]);
    expect(responses).toEqual([{
      status: 200,
      body: {
        ok: true,
        agent: 'codex',
        runtime: 'container',
        models: [{ id: 'gpt-shared', label: 'GPT Shared' }],
        source: 'live',
        discoveredAt: '2026-01-01T00:00:01.000Z',
      },
    }]);
  });
});
