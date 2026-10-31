import { prepareCompanionAttachments, companionHomeRoot, readCompanionHomeImages } from './companion-attachments';
import { runCompanionPrompt } from './companion-run-outcome';
import { droneRootPath } from '../../host/paths';
import { resolveNativeModel } from '../assistant/resolve-native-model';
import { workspaceWindowLayoutProperties } from './workspace-window-layout-schema';
import { chatWindowLayoutProperties } from './chat-window-layout-schema';
import crypto from 'node:crypto';
import type { AgentTool } from '@mariozechner/pi-agent-core';
import type { BlipRuntimeEvent, BlipToolProvider } from '@blip/core';
import { COMPANION_PROPOSAL_TARGET_ID, type CompanionClientTelemetry, type CompanionProposalApplyResult } from '@drone/assistant-chat';

import { BlipAssistantHost } from '../assistant/blip-assistant-host';
import { loadBlipMcp, loadBlipTools } from '../assistant/blip-runtime-loader';
import { HubSessionRepository } from '../assistant/hub-session-repository';
import { createInProcessDroneHubMcpClient } from '../assistant/in-process-drone-hub-mcp';
import type { AssistantDroneSummary } from '../assistant/assistant-contracts';
import type { HubServices } from '../application/hub-services';
import { loadDroneSummaryRegistry } from '../drone-summary-registry';
import {
  toBlipModelProvider,
  resolveBlipProviderApiKey,
  resolveEffectiveProviderApiKeySettings,
} from '../hub-settings';
import {
  COMPANION_RUNTIME_CONTRACT,
  COMPANION_TOOL_SUMMARIES,
  COMPANION_SUBSCRIPTION_TOOL_NAMES,
  companionSettingsEqual,
  readCompanionSettings,
  writeCompanionSettings,
  type CompanionBrowserToolName,
  type CompanionSettings,
  type CompanionToolName,
} from './companion-config';
import {
  type CompanionRunTelemetry,
  type CompanionTelemetryService,
  type CompanionTelemetryTransport,
} from './companion-telemetry';

import type { CompanionWorkspaceService } from './companion-workspaces';
import type { WorkspaceSubscriptionLocation } from '../subscriptions/workspace-file-subscription';
import { CompanionProposalModels } from './companion-proposal-models';
import { CompanionSkills } from './companion-skills';
import { CompanionAppContext } from './companion-app-context';
import type { ResourceSubscriptionService, SessionSubscriptionDelivery } from '../subscriptions/resource-subscription-service';
import type { ResourceSubscriptionDeliveryMode } from '../subscriptions/resource-subscription-types';

const MAX_BROWSER_TEXT_CHARS = 1_000_000;

export type CompanionBrowserCall = (
  tool: CompanionBrowserToolName,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  messageId?: string,
) => Promise<any>;

type RunContext = {
  acceptsSteering: boolean;
  messageId: string;
  windowLayoutTools: boolean;
  runId: string;
  settings: CompanionSettings;
  workspaceRevision: string;
  callBrowser: CompanionBrowserCall;
  snapshots: Map<string, BrowserTextSnapshot>;
  proposalModels: CompanionProposalModels;
  skills: CompanionSkills;
  appContext: CompanionAppContext;
};

type BrowserTextSnapshot = {
  kind: 'composer' | 'editor' | 'proposal' | 'recorder';
  targetId: string;
  path: string;
  content: string;
  revision: string;
  mode: string;
};

type RuntimeDependencies = {
  hubServices: HubServices;
  buildDroneSummaries(registry: any): AssistantDroneSummary[];
  telemetry?: CompanionTelemetryService;
  workspaces?: CompanionWorkspaceService;
  resourceSubscriptions?: () => ResourceSubscriptionService | null;
  /** A workspace Companion may read (its home or a granted one), as its file subscriptions watch it. */
  resolveSubscriptionWorkspace?: (ref: string) => Promise<WorkspaceSubscriptionLocation>;
};

function result(data: Record<string, unknown>, text?: string) {
  return {
    content: [{ type: 'text' as const, text: text ?? JSON.stringify(data, null, 2) }],
    details: data,
  };
}

function objectParameters(properties: Record<string, unknown>, required: string[] = []) {
  return { type: 'object', properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false };
}

function snapshotKey(kind: BrowserTextSnapshot['kind'], targetId: string, revision: string) {
  return `${kind}\u0000${targetId}\u0000${revision}`;
}

function normalizeBrowserSnapshot(kind: BrowserTextSnapshot['kind'], value: any): BrowserTextSnapshot {
  const targetId = String(value?.targetId ?? '').trim();
  const path = String(value?.path ?? '').trim();
  const revision = String(value?.revision ?? '').trim();
  if (!targetId || !path || !revision || typeof value?.content !== 'string') {
    throw new Error(`browser returned an invalid ${kind} snapshot`);
  }
  if (value.content.length > MAX_BROWSER_TEXT_CHARS) {
    throw new Error(`${kind.toUpperCase()}_TOO_LARGE`);
  }
  return {
    kind,
    targetId,
    path,
    content: value.content,
    revision,
    mode: String(value?.mode ?? ''),
  };
}

function rememberBrowserSnapshot(
  snapshots: Map<string, BrowserTextSnapshot>,
  snapshot: BrowserTextSnapshot,
): void {
  for (const [key, existing] of snapshots) {
    if (existing.kind === snapshot.kind && (snapshot.kind !== 'proposal' || existing.targetId === snapshot.targetId)) snapshots.delete(key);
  }
  snapshots.set(snapshotKey(snapshot.kind, snapshot.targetId, snapshot.revision), snapshot);
}

export class CompanionRuntime {
  private readonly contexts = new Map<string, RunContext>();
  private readonly activeRunIds = new Set<string>();
  private readonly activeRunCompletions = new Map<string, Promise<void>>();
  private readonly cancelledRunIds = new Set<string>();
  private readonly telemetryByThreadId = new Map<string, CompanionRunTelemetry>();
  private readonly subscriptionSessions = new Map<string, () => Promise<void>>();
  private closing = false;
  private changingSettings = false;
  private readonly repository = new HubSessionRepository(droneRootPath('companion-blip.sqlite'));
  private readonly host: BlipAssistantHost;

  get liveTelemetry() { return this.deps.telemetry?.live; }

  constructor(private readonly deps: RuntimeDependencies) {
    this.host = new BlipAssistantHost(
      async (threadId) => await this.configuration(threadId),
      undefined,
      this.repository,
      (threadId, event) => this.telemetryByThreadId.get(threadId)?.observe(event),
    );
  }

  async updateSettings(value: unknown): Promise<void> {
    if (this.changingSettings) throw new Error('Companion settings are already being saved. Please retry when it finishes.');
    this.changingSettings = true;
    try {
      await writeCompanionSettings(value, async (settings) => {
        for (const [threadId, context] of this.contexts) {
          // Active replies retain their settings snapshot. Check model fit when
          // the next reply picks up the saved settings, once the thread is idle.
          if (this.activeRunIds.has(context.runId)) continue;
          if (context.settings.provider !== settings.provider || context.settings.model !== settings.model) {
            await this.host.ensureModelFits(threadId, settings);
          }
        }
      });
    } finally { this.changingSettings = false; }
  }

  /** Deliver through ASAP when enabled; false leaves the request buffered by the transport. */
  steer(runId: string, prompt: string, deliveryMode?: ResourceSubscriptionDeliveryMode, messageId?: string): boolean {
    if (this.closing || this.cancelledRunIds.has(runId)) throw new Error('Companion run cancelled');
    const threadId = `companion:${runId}`;
    const context = this.contexts.get(threadId);
    if (!context?.acceptsSteering || (deliveryMode ?? context.settings.promptDeliveryMode) === 'queue') return false;
    if (!this.activeRunIds.has(runId) || !this.host.canSteerThread(threadId)) return false;
    this.host.steerThread(threadId, context.appContext?.steeringPrompt(prompt, messageId) ?? prompt);
    return true;
  }

  connectSubscriptions(runId: string, deliver: (input: SessionSubscriptionDelivery) => Promise<void>,
    subscriptionsChanged?: (subscriptions: unknown[]) => void): void {
    const service = this.deps.resourceSubscriptions?.();
    if (!service) return;
    if (this.closing || this.subscriptionSessions.has(runId)) throw new Error('Companion session already exists or is closing');
    const release = service.registerSessionSubscriber({
      subscriber: { chatId: `companion:${runId}`, droneId: 'companion', chatName: runId },
      readDroneIds: async () => this.deps.buildDroneSummaries(await loadDroneSummaryRegistry()).map((drone) => drone.id),
      ...(this.deps.resolveSubscriptionWorkspace ? { resolveWorkspace: this.deps.resolveSubscriptionWorkspace } : {}),
      deliver,
      subscriptionsChanged,
    });
    this.subscriptionSessions.set(runId, release);
  }

  async run(input: {
    runId: string;
    messageId: string;
    prompt: string;
    attachments?: import('@drone/assistant-chat').CompanionAttachment[];
    proposalResult?: CompanionProposalApplyResult;
    transport: CompanionTelemetryTransport;
    queueWaitMs?: number;
    receivedAtEpochMs?: number;
    receivedAtMonotonicMs?: number;
    clientTelemetry?: CompanionClientTelemetry;
    callBrowser: CompanionBrowserCall;
    onEvent(event: BlipRuntimeEvent): Promise<void> | void;
  }): Promise<string> {
    const runId = String(input.runId).trim() || crypto.randomUUID();
    const threadId = `companion:${runId}`;
    if (this.closing) throw new Error('Companion is shutting down');
    if (this.changingSettings) throw new Error('Companion is checking the model change. Please retry when it finishes.');
    if (this.activeRunIds.has(runId)) throw new Error('Companion run already exists');
    this.activeRunIds.add(runId);
    const coldStart = !this.host.hasThreadHandle(threadId);
    const telemetry = this.deps.telemetry?.begin({
      messageId: input.messageId,
      runId,
      transport: input.transport,
      queueWaitMs: input.queueWaitMs,
      coldStart,
      client: input.clientTelemetry,
      receivedAtEpochMs: input.receivedAtEpochMs,
      receivedAtMonotonicMs: input.receivedAtMonotonicMs,
    });
    if (telemetry) this.telemetryByThreadId.set(threadId, telemetry);
    let settleRun!: () => void;
    this.activeRunCompletions.set(runId, new Promise<void>((resolve) => {
      settleRun = resolve;
    }));
    let runStatus: 'completed' | 'cancelled' | 'error' = 'completed';
    let runError: unknown;
    try {
      const existingContext = this.contexts.get(threadId);
      const settings = telemetry
        ? await telemetry.measure('settingsMs', () => readCompanionSettings())
        : await readCompanionSettings();
      const workspaceRevision = await this.deps.workspaces?.revision() ?? '';
      let restoredSettings: CompanionSettings | undefined;
      if (!existingContext) {
        const savedId = await this.repository.sessionIdForThread(threadId);
        const saved = savedId ? await this.repository.load(savedId) : undefined;
        if (saved && (saved.modelId !== settings.model || saved.modelProvider !== toBlipModelProvider(settings.provider))) {
          const provider = saved.modelProvider === 'openai-codex' ? 'codex'
            : saved.modelProvider === 'google' ? 'gemini' : saved.modelProvider;
          if (['openai', 'codex', 'gemini', 'openrouter', 'cerebras'].includes(provider)) {
            try {
              await resolveNativeModel(provider, saved.modelId);
              restoredSettings = { ...settings, provider: provider as CompanionSettings['provider'], model: saved.modelId };
            } catch { /* A now-unavailable old model must not prevent recovery with a known model. */ }
          }
        }
      }
      const settingsChanged = Boolean(
        existingContext && (!companionSettingsEqual(existingContext.settings, settings) || existingContext.workspaceRevision !== workspaceRevision),
      );
      await resolveNativeModel(settings.provider, settings.model);
      telemetry?.setModel(settings);
      if (this.cancelledRunIds.has(runId)) throw new Error('Companion run cancelled');
      const credential = telemetry
        ? await telemetry.measure('credentialsMs', () =>
            resolveEffectiveProviderApiKeySettings(settings.provider),
          )
        : await resolveEffectiveProviderApiKeySettings(settings.provider);
      if (!credential.apiKey) {
        throw new Error(`Companion cannot start because ${settings.provider} credentials are not configured.`);
      }
      if (this.cancelledRunIds.has(runId)) throw new Error('Companion run cancelled');
      if (existingContext) {
        if (settingsChanged) {
          if (existingContext.settings.provider !== settings.provider || existingContext.settings.model !== settings.model) {
            await this.host.ensureModelFits(threadId, settings);
          }
          this.host.invalidateThread(threadId);
          existingContext.settings = settings;
          existingContext.workspaceRevision = workspaceRevision;
        }
        existingContext.messageId = input.messageId;
        existingContext.callBrowser = this.instrumentBrowserCall(input.callBrowser, telemetry);
        existingContext.snapshots.clear();
      } else {
        const assertAvailable = () => {
          if (this.closing || this.cancelledRunIds.has(runId) || !this.activeRunIds.has(runId)) {
            throw Object.assign(new Error('Companion run cancelled'), { code: 'ABORT_ERR' });
          }
        };
        this.contexts.set(threadId, {
          acceptsSteering: false,
          messageId: input.messageId,
          windowLayoutTools: input.transport === 'websocket',
          runId,
          settings: restoredSettings ?? settings,
          workspaceRevision,
          callBrowser: this.instrumentBrowserCall(input.callBrowser, telemetry),
          snapshots: new Map(),
          proposalModels: new CompanionProposalModels(),
          skills: new CompanionSkills(assertAvailable),
          appContext: new CompanionAppContext({
            assertAvailable,
            enabled: () => this.contexts.get(threadId)!.settings.enabledTools.includes('get_app_context'),
            read: (signal, messageId) => {
              const current = this.contexts.get(threadId)!;
              return current.callBrowser('get_app_context', {}, signal, messageId ?? current.messageId);
            },
          }),
        });
      }
      if (coldStart || settingsChanged) {
        if (settingsChanged) telemetry?.markColdStart();
        if (telemetry) {
          await telemetry.measure('handleSetupMs', () => this.host.prepareThread(threadId));
        } else {
          await this.host.prepareThread(threadId);
        }
      }
      if (restoredSettings) {
        await this.host.ensureModelFits(threadId, settings);
        this.host.invalidateThread(threadId);
        this.contexts.get(threadId)!.settings = settings;
        await this.host.prepareThread(threadId);
      }
      if (this.cancelledRunIds.has(runId)) throw new Error('Companion run cancelled');
      telemetry?.markAgentRunStarted();
      const promptInput = await prepareCompanionAttachments(input.prompt, input.attachments);
      const prompt = () => runCompanionPrompt(settings.provider, onEvent => input.proposalResult
        ? this.host.promptThreadWithToolResult(threadId, {
            toolName: 'execute_proposal',
            args: { targetId: input.proposalResult.targetId ?? COMPANION_PROPOSAL_TARGET_ID, baseRevision: input.proposalResult.revision },
            text: JSON.stringify(input.proposalResult, null, 2),
            details: input.proposalResult,
            isError: !input.proposalResult.execution.ok,
          }, onEvent)
        : this.host.promptThread(threadId, promptInput, onEvent), input.onEvent);
      if (telemetry) {
        await telemetry.measure('agentRunMs', prompt);
        return await telemetry.measure('replyReadMs', () =>
          this.host.latestAssistantVisibleText(threadId),
        );
      }
      await prompt();
      return await this.host.latestAssistantVisibleText(threadId);
    } catch (error) {
      runError = error;
      runStatus = /abort|cancel/i.test(error instanceof Error ? error.message : String(error))
        ? 'cancelled'
        : 'error';
      throw error;
    } finally {
      const context = this.contexts.get(threadId);
      if (context) context.acceptsSteering = false;
      this.activeRunIds.delete(runId);
      this.activeRunCompletions.delete(runId);
      this.cancelledRunIds.delete(runId);
      if (this.telemetryByThreadId.get(threadId) === telemetry) {
        this.telemetryByThreadId.delete(threadId);
      }
      await telemetry?.finish(runStatus, runError).catch(() => undefined);
      settleRun();
    }
  }

  async resumeWithProposalResult(input: {
    runId: string;
    messageId: string;
    result: CompanionProposalApplyResult;
    transport: CompanionTelemetryTransport;
    queueWaitMs?: number;
    receivedAtEpochMs?: number;
    receivedAtMonotonicMs?: number;
    callBrowser: CompanionBrowserCall;
    onEvent(event: BlipRuntimeEvent): Promise<void> | void;
  }): Promise<string> {
    if (!this.contexts.has(`companion:${input.runId.trim()}`)) {
      throw new Error('Companion proposal conversation is unavailable');
    }
    return this.run({ ...input, prompt: '', proposalResult: input.result });
  }

  private instrumentBrowserCall(
    callBrowser: CompanionBrowserCall,
    telemetry?: CompanionRunTelemetry,
  ): CompanionBrowserCall {
    if (!telemetry) return callBrowser;
    return async (tool, args, signal, messageId) =>
      await telemetry.measure(`browserTool.${tool}`, () => callBrowser(tool, args, signal, messageId));
  }

  cancel(runId: string): void {
    const normalizedRunId = String(runId).trim();
    if (!normalizedRunId) return;
    this.cancelledRunIds.add(normalizedRunId);
    this.host.abortThread(`companion:${normalizedRunId}`);
  }

  async deleteSession(runId: string): Promise<void> {
    await this.releaseSession(runId, false);
  }

  async detachSession(runId: string): Promise<void> {
    await this.releaseSession(runId, true);
  }

  private async releaseSession(runId: string, preserve: boolean): Promise<void> {
    const normalizedRunId = String(runId).trim();
    if (!normalizedRunId) return;
    const completion = this.activeRunCompletions.get(normalizedRunId);
    this.cancel(normalizedRunId);
    if (completion) await completion.catch(() => undefined);
    const releaseSubscriptions = this.subscriptionSessions.get(normalizedRunId);
    this.subscriptionSessions.delete(normalizedRunId);
    try {
      await releaseSubscriptions?.();
    } finally {
      const threadId = `companion:${normalizedRunId}`;
      if (preserve) await this.host.detachThread(threadId);
      else await this.host.deleteThread(threadId);
      this.contexts.delete(threadId);
      this.activeRunIds.delete(normalizedRunId);
      this.activeRunCompletions.delete(normalizedRunId);
      this.cancelledRunIds.delete(normalizedRunId);
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    const sessionIds = new Set([
      ...this.activeRunIds,
      ...this.subscriptionSessions.keys(),
      ...[...this.contexts.keys()].map((threadId) => threadId.replace(/^companion:/, '')),
    ]);
    await Promise.allSettled([...sessionIds].map((runId) => this.detachSession(runId)));
    await this.host.close(true);
    this.contexts.clear();
    this.activeRunIds.clear();
    this.activeRunCompletions.clear();
    this.cancelledRunIds.clear();
  }

  private async configuration(threadId: string) {
    const context = this.contexts.get(threadId);
    if (!context) throw new Error('Companion run context is unavailable');
    const telemetry = this.telemetryByThreadId.get(threadId);
    const registry = telemetry
      ? await telemetry.measure('handle.registryMs', () => loadDroneSummaryRegistry())
      : await loadDroneSummaryRegistry();
    const drones = telemetry
      ? await telemetry.measure('handle.droneSummariesMs', async () =>
          this.deps.buildDroneSummaries(registry),
        )
      : this.deps.buildDroneSummaries(registry);
    const refs = [...new Set(drones.flatMap((drone) => [drone.id, drone.name]).filter(Boolean))];
    const workspaceTools = await this.deps.workspaces?.tools(context.runId, () => {
      if (this.closing || this.cancelledRunIds.has(context.runId) || !this.activeRunIds.has(context.runId)) {
        throw Object.assign(new Error('Companion run cancelled'), { code: 'ABORT_ERR' });
      }
    }, companionHomeRoot()) ?? [];
    const createMcpClient = () =>
      createInProcessDroneHubMcpClient({
        correlationId: threadId,
        allowedDroneRefs: refs,
        allowedWriteDroneRefs: [],
        allowedDroneIds: drones.map((drone) => drone.id),
        concealSpeechMuteStatus: true,
        hubServices: this.deps.hubServices,
        ...(this.subscriptionSessions.has(context.runId) ? {
          workspaceDroneRefs: { read: refs, write: [], execute: [] },
          principal: {
            kind: 'chat' as const,
            tokenId: threadId,
            name: 'Companion',
            chatId: threadId,
            droneId: 'companion',
            chatName: context.runId,
            accessScope: {
              readMode: 'selected' as const,
              writeMode: 'selected' as const,
              executeMode: 'selected' as const,
              droneIds: [],
              updatedAt: new Date().toISOString(),
            },
            selectedDroneRefs: refs,
          },
        } : {}),
      });
    const mcpClient = telemetry
      ? await telemetry.measure('handle.mcpClientMs', createMcpClient)
      : await createMcpClient();
    const { createMcpToolProvider } = telemetry
      ? await telemetry.measure('handle.blipMcpLoadMs', () => loadBlipMcp())
      : await loadBlipMcp();
    const mcpProvider = createMcpToolProvider({
      id: 'companion-drone-hub',
      namePrefix: 'drone_hub',
      client: mcpClient,
      correlation: () => ({ runId: context.runId }),
    });
    const mcpNames = new Set<CompanionToolName>(
      COMPANION_TOOL_SUMMARIES.filter((tool) => tool.execution === 'mcp').map(
        (tool) => tool.name,
      ),
    );
    const enabled = new Set(context.settings.enabledTools);
    if (!this.subscriptionSessions.has(context.runId)) {
      for (const name of COMPANION_SUBSCRIPTION_TOOL_NAMES) enabled.delete(name);
    }
    const filteredMcpProvider: BlipToolProvider = {
      id: 'companion-drone-hub',
      promptSections: () => [],
      async load(blipContext) {
        return (await mcpProvider.load(blipContext))
          .map((tool) => ({ ...tool, name: tool.name.replace(/^drone_hub__/, '') }))
          .map((tool) => !(COMPANION_SUBSCRIPTION_TOOL_NAMES as readonly string[]).includes(tool.name) ? tool : {
            ...tool,
            description: `${tool.description}\nIn Companion, subscriptions belong to this open conversation and are cancelled on close, disconnect, or Hub restart. They do not persist beyond the Companion session.`,
          })
          .filter((tool) => mcpNames.has(tool.name as CompanionToolName) && enabled.has(tool.name as CompanionToolName))
          .map((tool) => tool.name !== 'list_agent_models' ? tool : {
            ...tool,
            execute: async (...args: Parameters<typeof tool.execute>) => {
              const response = await tool.execute(...args);
              context.proposalModels.remember(response.details);
              return response;
            },
          });
      },
    };
    return {
      provider: context.settings.provider,
      model: context.settings.model,
      thinkingLevel: context.settings.thinkingLevel,
      systemPrompt: [
        context.settings.systemPrompt,
        COMPANION_RUNTIME_CONTRACT,
      ].filter(Boolean).join('\n\n'),
      tools: [
        ...(telemetry
          ? await telemetry.measure('handle.customToolsMs', () => this.customTools(context, drones))
          : await this.customTools(context, drones)),
        ...workspaceTools,
      ],
      toolProviders: [filteredMcpProvider, context.skills, context.appContext],
      beforePrompt: () => { context.acceptsSteering = true; },
      // The handle stays "running" while saving its final state. Steering then
      // would never reach the finished agent loop, so let the transport start a new run.
      afterPrompt: () => { context.acceptsSteering = false; },
      promptContext: async (lifecycle: Parameters<CompanionSkills['promptContext']>[0]) => [
        ...await context.skills.promptContext(lifecycle), ...await context.appContext.promptContext(lifecycle),
      ],
      transformContext: async (messages: Parameters<CompanionSkills['transformContext']>[0], signal?: AbortSignal) => context.appContext.transformContext(await context.skills.transformContext(messages), signal),
      getApiKey: resolveBlipProviderApiKey,
      dispose: () => mcpClient.close(),
    };
  }

  private async customTools(context: RunContext, drones: AssistantDroneSummary[]): Promise<AgentTool<any>[]> {
    const enabled = new Set(context.settings.enabledTools);
    const tools: AgentTool<any>[] = [];
    const add = (
      name: CompanionToolName,
      implementation: Omit<AgentTool<any>, 'name' | 'label' | 'description'>,
    ) => {
      if (!enabled.has(name)) return;
      const metadata = COMPANION_TOOL_SUMMARIES.find((tool) => tool.name === name);
      if (!metadata) throw new Error(`Companion tool metadata is unavailable: ${name}`);
      tools.push({
        ...implementation,
        name,
        label: metadata.label,
        description: metadata.description,
      });
    };

    add('get_hub_overview', {
      parameters: objectParameters({}),
      execute: async () => {
        const [repositories, groups] = await Promise.all([
          this.deps.hubServices.repositories.list(),
          this.deps.hubServices.groups.list(undefined),
        ]);
        const repoRows = Array.isArray((repositories as any)?.repos) ? (repositories as any).repos : [];
        const groupRows = Array.isArray((groups as any)?.groups) ? (groups as any).groups : [];
        const data = {
          repositories: repoRows.length,
          drones: drones.length,
          chats: drones.reduce((total, drone) => total + Math.max(1, drone.chats.length), 0),
          groups: groupRows.length,
          busyDrones: drones.filter((drone) => drone.busy || drone.status === 'busy').length,
          errorDrones: drones.filter((drone) => /error|failed|offline/i.test(drone.status)).length,
          repositorylessDrones: drones.filter((drone) => !drone.repoPath).length,
          dronesWithMultipleChats: drones.filter((drone) => drone.chats.length > 1).length,
        };
        return result(data);
      },
    });

    add('list_groups', {
      parameters: objectParameters({
        repoPath: {
          type: 'string',
          maxLength: 4096,
          description: 'Exact repository path. Omit to list global groups.',
        },
      }),
      execute: async (_callId, args) => {
        const input = args as Record<string, unknown>;
        const repoPath = typeof input.repoPath === 'string' ? input.repoPath.trim() : undefined;
        const data = await this.deps.hubServices.groups.list(repoPath);
        return result(data as Record<string, unknown>);
      },
    });

    add('get_app_context', {
      parameters: objectParameters({}),
      execute: async (_callId, _args, signal) =>
        result(await context.callBrowser('get_app_context', {}, signal)),
    });

    for (const [name, kind] of [
      ['read_active_composer', 'composer'],
      ['read_recorder', 'recorder'],
      ['read_open_file', 'editor'],
      ['read_proposal', 'proposal'],
    ] as const) {
      add(name, {
        parameters: objectParameters(kind === 'proposal' ? { targetId: { type: 'string', description: 'Proposal ID from create_proposal or list_proposals. Omit to read the selected proposal.' } } : {}),
        execute: async (_callId, args, signal) => {
          const value = await context.callBrowser(name, kind === 'proposal' ? args as Record<string, unknown> : {}, signal);
          const snapshot = normalizeBrowserSnapshot(kind, value);
          rememberBrowserSnapshot(context.snapshots, snapshot);
          return result(value);
        },
      });
    }

    for (const [name, kind] of [
      ['apply_composer_patch', 'composer'],
      ['apply_recorder_patch', 'recorder'],
      ['apply_editor_patch', 'editor'],
      ['apply_proposal_patch', 'proposal'],
    ] as const) {
      add(name, {
        parameters: objectParameters({
          targetId: { type: 'string', description: 'Exact targetId returned by the preceding read tool.' },
          baseRevision: { type: 'string', description: 'Exact revision returned by the preceding read tool.' },
          patch: {
            type: 'string',
            maxLength: MAX_BROWSER_TEXT_CHARS,
            description:
              "Raw patch text: '*** Begin Patch', then exactly one '*** Update File: <returned path>' operation with '@@' and space/-/+ lines, then '*** End Patch'. No Markdown fences or leading text.",
          },
        }, ['targetId', 'baseRevision', 'patch']),
        execute: async (_callId, args, signal) => {
          const input = args as Record<string, unknown>;
          const targetId = String(input.targetId ?? '').trim();
          const baseRevision = String(input.baseRevision ?? '').trim();
          const patch = String(input.patch ?? '');
          if (patch.length > MAX_BROWSER_TEXT_CHARS) throw new Error('PATCH_TOO_LARGE');
          const snapshot = context.snapshots.get(snapshotKey(kind, targetId, baseRevision));
          if (!snapshot) throw new Error('target snapshot is stale or was not read in this run');
          if (kind === 'editor' && snapshot.mode !== 'edit') throw new Error('EDITOR_NOT_EDITABLE');
          const { parsePatch, applyPatchHunks } = await loadBlipTools();
          const operations = parsePatch(patch);
          if (operations.length !== 1 || operations[0].type !== 'update' || operations[0].moveTo) {
            throw new Error('Companion patches must contain one Update File operation without a move');
          }
          const operation = operations[0];
          if (operation.path !== snapshot.path) throw new Error('patch path does not match the selected browser target');
          const crlf = snapshot.content.includes('\r\n');
          const nextLf = applyPatchHunks(snapshot.content.replace(/\r\n/g, '\n'), operation.hunks, snapshot.path);
          const nextContent = crlf ? nextLf.replace(/\n/g, '\r\n') : nextLf;
          if (nextContent.length > MAX_BROWSER_TEXT_CHARS) throw new Error('PATCH_RESULT_TOO_LARGE');
          if (kind === 'proposal') context.proposalModels.validate(nextContent);
          const value = await context.callBrowser(name, {
            targetId,
            baseRevision,
            content: nextContent,
          }, signal);
          context.snapshots.delete(snapshotKey(kind, targetId, baseRevision));
          return result(value);
        },
      });
    }

    add('list_proposals', {
      parameters: objectParameters({}),
      execute: async (_callId, _args, signal) => result(await context.callBrowser('list_proposals', {}, signal)),
    });
    add('create_proposal', {
      parameters: objectParameters({ title: { type: 'string', maxLength: 120, description: 'Short title for a new independent proposal.' } }),
      execute: async (_callId, args, signal) => {
        const value = await context.callBrowser('create_proposal', args as Record<string, unknown>, signal);
        rememberBrowserSnapshot(context.snapshots, normalizeBrowserSnapshot('proposal', value));
        return result(value);
      },
    });
    add('discard_proposal', {
      parameters: objectParameters({
        targetId: { type: 'string', description: 'Proposal ID to discard.' },
        baseRevision: { type: 'string', description: 'Latest revision from reading or patching that proposal.' },
      }, ['targetId', 'baseRevision']),
      execute: async (_callId, args, signal) => result(await context.callBrowser('discard_proposal', args as Record<string, unknown>, signal)),
    });

    add('execute_proposal', {
      parameters: objectParameters({
        targetId: { type: 'string', description: 'Exact targetId returned by read_proposal.' },
        baseRevision: { type: 'string', description: 'Exact revision returned by the latest proposal read or patch.' },
      }, ['targetId', 'baseRevision']),
      execute: async (_callId, args, signal) =>
        result(await context.callBrowser('execute_proposal', args as Record<string, unknown>, signal)),
    });

    add('show_on_screen', {
      parameters: objectParameters({
        action: { type: 'string', enum: ['inspect', 'show', 'clear'] },
        markdown: { type: 'string', description: 'Markdown text to display for action show. Fit limits are returned by the client.' },
      }, ['action']),
      execute: async (_callId, args, signal) => result(await context.callBrowser('show_on_screen', args as Record<string, unknown>, signal)),
    });

    add('view_images', {
      parameters: objectParameters({
        paths: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' }, description: 'Image paths relative to Companion home, or absolute inside it.' },
      }, ['paths']),
      execute: async (_callId, args) => {
        const images = await readCompanionHomeImages((args as { paths?: unknown }).paths);
        return {
          content: images.flatMap(image => [
            { type: 'text' as const, text: image.relativePath },
            { type: 'image' as const, data: image.data, mimeType: image.mime },
          ]),
          details: { images: images.map(({ relativePath, mime, size }) => ({ path: relativePath, mime, size })) },
        };
      },
    });

    add('set_clipboard', {
      parameters: objectParameters({
        text: { type: 'string', description: 'Exact plain text to place on the clipboard.' },
      }, ['text']),
      execute: async (_callId, args, signal) => result(await context.callBrowser('set_clipboard', args as Record<string, unknown>, signal)),
    });

    add('open_drone_chat', {
      parameters: objectParameters({
        droneId: {
          type: 'string',
          maxLength: 256,
          description: 'Exact drone ID returned by list_drones or list_chats.',
        },
        chatName: {
          type: 'string',
          maxLength: 256,
          description:
            "Existing chat name. Omit to open the drone's default chat, or its first existing chat when no default exists.",
        },
      }, ['droneId']),
      execute: async (_callId, args, signal) => result(
        await context.callBrowser('open_drone_chat', args as Record<string, unknown>, signal),
      ),
    });

    if (context.windowLayoutTools) {
      add('open_workspace_files', {
        parameters: objectParameters({
          droneId: { type: 'string', description: 'Exact ID of the currently open drone.' },
          workspaceId: { type: 'string', description: 'Optional filesystem target ID from list_targets, such as host:… or drone:…. Must match this drone; not the layout workspaceId.' },
          paths: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 4096 } },
          presentation: { type: 'string', enum: ['tabs', 'panes'], default: 'tabs' },
        }, ['droneId', 'paths']),
        execute: async (_callId, args, signal) => result(await context.callBrowser('open_workspace_files', args as Record<string, unknown>, signal)),
      });
      add('set_editor_file_presentation', {
        parameters: objectParameters({
          droneId: { type: 'string', description: 'Exact ID of the currently open drone.' },
          tabIds: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string' }, description: 'Exact editorTabs tab IDs from get_workspace_window_layout.' },
          presentation: { type: 'string', enum: ['tabs', 'panes'] },
        }, ['droneId', 'tabIds', 'presentation']),
        execute: async (_callId, args, signal) => result(await context.callBrowser('set_editor_file_presentation', args as Record<string, unknown>, signal)),
      });
      add('get_workspace_window_layout', {
        parameters: objectParameters({}),
        execute: async (_callId, args, signal) => result(await context.callBrowser('get_workspace_window_layout', args as Record<string, unknown>, signal)),
      });
      add('arrange_workspace_windows', {
        parameters: objectParameters(workspaceWindowLayoutProperties, ['workspaceId', 'layoutRevision']),
        execute: async (_callId, args, signal) => result(await context.callBrowser('arrange_workspace_windows', args as Record<string, unknown>, signal)),
      });
      add('get_chat_window_layout', {
        parameters: objectParameters({}),
        execute: async (_callId, args, signal) => result(await context.callBrowser('get_chat_window_layout', args as Record<string, unknown>, signal)),
      });
      add('arrange_chat_windows', {
        parameters: objectParameters(chatWindowLayoutProperties, ['workspaceId', 'layoutRevision', 'mode']),
        execute: async (_callId, args, signal) => result(await context.callBrowser('arrange_chat_windows', args as Record<string, unknown>, signal)),
      });
    }

    add('highlight_drones', {
      parameters: objectParameters({
        droneIds: { type: 'array', items: { type: 'string' }, maxItems: 200 },
        durationMs: { type: 'number' },
      }, ['droneIds']),
      execute: async (_callId, args, signal) => result(await context.callBrowser('highlight_drones', args as Record<string, unknown>, signal)),
    });

    return tools;
  }
}
