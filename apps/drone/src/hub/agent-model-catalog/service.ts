import { CLAUDE_EFFORT_LEVELS, normalizeExternalModelCatalogModels } from '@drone/assistant-chat';

import { agentModelCatalogAdapter, modelListCommands } from './adapters';
import {
  parseAgentModelList,
  parseClaudeModels,
  parseClaudeModelHelp,
  parseCodexModelCache,
  parseCodexModelCacheFetchedAt,
} from './parsers';
import type {
  AgentModelCatalogCacheEntry,
  AgentModelCatalogRequest,
  AgentModelCatalogResult,
  AgentModelCatalogRuntime,
  AgentModelCatalogStore,
} from './types';

const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;
const MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
// 6: Claude's list takes the newest model of each family from the host's CLI too.
// 7: Claude models list the effort levels Claude Code accepts.
const CACHE_SCHEMA_VERSION = 7;
const CODEX_SUCCESS_TTL_MS = 30 * 60 * 1000;
const CODEX_LIVE_FINGERPRINT = 'host:codex-app-server';

function cacheKey(request: AgentModelCatalogRequest): string {
  return `v${CACHE_SCHEMA_VERSION}:shared:${request.agentId}`;
}

function resultFromEntry(
  entry: AgentModelCatalogCacheEntry,
  source: 'cache' | 'live' | 'none',
  stale = false,
): AgentModelCatalogResult {
  return {
    models: entry.models,
    source,
    discoveredAt: entry.discoveredAt,
    ...(stale ? { stale: true } : {}),
    ...(entry.installationFingerprint
      ? { installationFingerprint: entry.installationFingerprint }
      : {}),
    ...(entry.error ? { error: entry.error } : {}),
  };
}

function commandOutput(result: { stdout?: string; stderr?: string }): string {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
}

export class AgentModelCatalogService {
  private readonly memory = new Map<string, AgentModelCatalogCacheEntry>();
  private readonly inFlight = new Map<string, Promise<AgentModelCatalogResult>>();
  private readonly failedRefreshes = new Map<string, { atMs: number; error: string }>();

  constructor(
    private readonly runtime: AgentModelCatalogRuntime,
    private readonly store: AgentModelCatalogStore | null = null,
  ) {}

  async get(request: AgentModelCatalogRequest): Promise<AgentModelCatalogResult> {
    const key = cacheKey(request);
    const cached = this.readCache(key);
    if (request.agentId === 'codex' && this.runtime.discoverCodexModels) {
      return this.getCodexCatalog(key, request, cached);
    }
    // Compatibility for runtimes without app-server discovery.
    const currentCodexSnapshot =
      request.agentId === 'codex' ? await this.readHostCodexModelCache() : null;
    if (currentCodexSnapshot) {
      if (
        !request.forceRefresh &&
        cached &&
        JSON.stringify(cached.models) === JSON.stringify(currentCodexSnapshot.models)
      ) {
        return resultFromEntry(cached, 'cache');
      }
      const snapshotTimestamp = currentCodexSnapshot.fetchedAt
        ? Date.parse(currentCodexSnapshot.fetchedAt)
        : NaN;
      const cachedTimestamp = cached?.discoveredAt ? Date.parse(cached.discoveredAt) : NaN;
      if (
        cached?.models.length &&
        Number.isFinite(snapshotTimestamp) &&
        Number.isFinite(cachedTimestamp) &&
        snapshotTimestamp <= cachedTimestamp
      ) {
        return resultFromEntry(cached, 'cache');
      }
      const entry: AgentModelCatalogCacheEntry = {
        key,
        agentId: request.agentId,
        runtime: 'host',
        models: currentCodexSnapshot.models,
        discoveredAt:
          currentCodexSnapshot.fetchedAt ??
          new Date(this.runtime.now?.() ?? Date.now()).toISOString(),
        installationFingerprint: 'host:codex-cache',
      };
      this.failedRefreshes.delete(key);
      await this.remember(entry);
      return resultFromEntry(entry, 'cache');
    }
    const now = this.runtime.now?.() ?? Date.now();
    const age = cached ? now - Date.parse(cached.discoveredAt) : Number.POSITIVE_INFINITY;
    const ttl = cached?.models.length ? SUCCESS_TTL_MS : FAILURE_TTL_MS;

    if (!request.forceRefresh && cached && Number.isFinite(age) && age < ttl) {
      return resultFromEntry(cached, 'cache');
    }
    const failedRefresh = this.failedRefreshes.get(key);
    if (
      !request.forceRefresh &&
      cached?.models.length &&
      failedRefresh &&
      now - failedRefresh.atMs < FAILURE_TTL_MS
    ) {
      return {
        ...resultFromEntry(cached, 'cache', true),
        error: failedRefresh.error,
      };
    }
    if (
      !request.forceRefresh &&
      cached?.models.length &&
      Number.isFinite(age) &&
      age < MAX_STALE_MS
    ) {
      void this.refresh(key, request, cached).catch(() => undefined);
      return resultFromEntry(cached, 'cache', true);
    }
    return this.refresh(key, request, cached);
  }

  private async getCodexCatalog(
    key: string,
    request: AgentModelCatalogRequest,
    cached: AgentModelCatalogCacheEntry | null,
  ): Promise<AgentModelCatalogResult> {
    const now = this.runtime.now?.() ?? Date.now();
    const failedRefresh = this.failedRefreshes.get(key);
    if (!request.forceRefresh && failedRefresh && now - failedRefresh.atMs < FAILURE_TTL_MS && cached?.models.length) {
      return { ...resultFromEntry(cached, 'cache', true), error: failedRefresh.error };
    }

    const age = cached ? now - Date.parse(cached.discoveredAt) : Infinity;
    const verified = cached?.installationFingerprint === CODEX_LIVE_FINGERPRINT && cached.models.length > 0;
    if (!request.forceRefresh && cached && Number.isFinite(age) && age >= 0) {
      if ((verified && !failedRefresh && age < CODEX_SUCCESS_TTL_MS) || (!cached.models.length && age < FAILURE_TTL_MS)) {
        return resultFromEntry(cached, cached.models.length ? 'cache' : 'none');
      }
      if (verified && age < MAX_STALE_MS) {
        void this.refresh(key, request, cached).catch(() => undefined);
        return resultFromEntry(cached, 'cache', true);
      }
    }

    // A file timestamp does not prove a live discovery succeeded. In particular,
    // another CLI process can rewrite the file with a smaller bundled catalog.
    // Never let that file replace a successful app-server result or reset its TTL.
    let fallback = cached;
    if (!fallback?.models.length) {
      const snapshot = await this.readHostCodexModelCache();
      // Another caller may have finished discovery while the file was being read.
      fallback = this.readCache(key) ?? fallback;
      if (!fallback?.models.length && snapshot) {
        fallback = {
          key, agentId: 'codex', runtime: 'host', models: snapshot.models,
          discoveredAt: snapshot.fetchedAt ?? new Date(0).toISOString(),
          installationFingerprint: 'host:codex-cache',
        };
      }
    }
    return this.refresh(key, request, fallback);
  }

  private async readHostCodexModelCache(): Promise<{
    models: AgentModelCatalogResult['models'];
    fetchedAt: string | null;
  } | null> {
    const command = agentModelCatalogAdapter('codex').modelCacheCommand;
    if (!command) return null;
    try {
      const result = await this.runtime.runHost(command, this.runtime.timeoutMs());
      const raw = String(result.stdout ?? '');
      const models = result.code === 0 ? parseCodexModelCache(raw) : [];
      return models.length > 0
        ? { models, fetchedAt: parseCodexModelCacheFetchedAt(raw) }
        : null;
    } catch {
      return null;
    }
  }

  private readCache(key: string): AgentModelCatalogCacheEntry | null {
    const memoryEntry = this.memory.get(key);
    if (memoryEntry) return memoryEntry;
    const stored = this.store?.read(key) ?? null;
    if (!stored) return null;
    const normalized = {
      ...stored,
      models: normalizeExternalModelCatalogModels(stored.models),
    };
    this.memory.set(key, normalized);
    return normalized;
  }

  private refresh(
    key: string,
    request: AgentModelCatalogRequest,
    fallback: AgentModelCatalogCacheEntry | null,
  ): Promise<AgentModelCatalogResult> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const refresh = this.probe(key, request, fallback).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, refresh);
    return refresh;
  }

  private async probe(
    key: string,
    request: AgentModelCatalogRequest,
    fallback: AgentModelCatalogCacheEntry | null,
  ): Promise<AgentModelCatalogResult> {
    const discoveredAt = new Date(this.runtime.now?.() ?? Date.now()).toISOString();
    try {
      const probed = await this.probeTarget(request);
      const entry: AgentModelCatalogCacheEntry = {
        key,
        agentId: request.agentId,
        runtime: request.target.runtime,
        models: request.agentId === 'claude' ? withClaudeEffortLevels(probed.models) : probed.models,
        discoveredAt,
        ...(probed.installationFingerprint
          ? { installationFingerprint: probed.installationFingerprint }
          : {}),
        ...(probed.error ? { error: probed.error } : {}),
      };
      if (entry.models.length > 0) {
        this.failedRefreshes.delete(key);
        await this.remember(entry);
        return resultFromEntry(entry, 'live');
      }
      if (fallback?.models.length) {
        const error = entry.error ?? 'Model discovery did not return any models.';
        this.failedRefreshes.set(key, {
          atMs: this.runtime.now?.() ?? Date.now(),
          error,
        });
        await this.remember(fallback);
        return {
          ...resultFromEntry(fallback, 'cache', true),
          error,
        };
      }
      await this.remember(entry);
      return resultFromEntry(entry, entry.models.length > 0 ? 'live' : 'none');
    } catch (error: any) {
      const message = String(error?.message ?? error ?? 'Model discovery failed.').trim();
      if (fallback?.models.length) {
        this.failedRefreshes.set(key, {
          atMs: this.runtime.now?.() ?? Date.now(),
          error: message,
        });
        await this.remember(fallback);
        return { ...resultFromEntry(fallback, 'cache', true), error: message };
      }
      const entry: AgentModelCatalogCacheEntry = {
        key,
        agentId: request.agentId,
        runtime: request.target.runtime,
        models: [],
        discoveredAt,
        error: message,
      };
      await this.remember(entry);
      return resultFromEntry(entry, 'none');
    }
  }

  private async remember(entry: AgentModelCatalogCacheEntry): Promise<void> {
    this.memory.set(entry.key, entry);
    try {
      await this.store?.write(entry);
    } catch {
      // Persistence is best-effort; the in-memory catalog remains usable.
    }
  }

  private async probeTarget(request: AgentModelCatalogRequest): Promise<{
    models: AgentModelCatalogResult['models'];
    installationFingerprint?: string;
    error?: string;
  }> {
    if (request.agentId === 'codex' && this.runtime.discoverCodexModels) {
      return { models: await this.runtime.discoverCodexModels(), installationFingerprint: CODEX_LIVE_FINGERPRINT };
    }
    const adapter = agentModelCatalogAdapter(request.agentId);
    const timeoutMs = this.runtime.timeoutMs();
    if (request.target.runtime === 'host') {
      if (!adapter.hostSupported) {
        return {
          models: [],
          error: `${adapter.binary} model discovery is not supported for host runtime`,
        };
      }
      const command = this.runtime.hostModelListCommand(request.agentId);
      if (command) {
        const result = await this.runtime.runHost(command, timeoutMs);
        const models = result.code === 0 ? parseAgentModelList(commandOutput(result)) : [];
        return {
          models,
          installationFingerprint: `host:${request.agentId}`,
          ...(models.length > 0
            ? {}
            : { error: commandOutput(result) || `No models discovered for ${request.agentId}` }),
        };
      }

      const installed = await this.runtime.runHost(
        `command -v ${adapter.binary} >/dev/null 2>&1`,
        timeoutMs,
      );
      if (installed.code !== 0) {
        return { models: [], error: `${adapter.binary} is not installed on the host` };
      }

      const [help, version] = await Promise.all([
        this.runtime.runHost(`${adapter.binary} --help`, timeoutMs),
        this.runtime.runHost(`${adapter.binary} --version`, timeoutMs),
      ]);
      const versionText = commandOutput(version).replace(/\s+/g, ' ').slice(0, 200);
      const installationFingerprint = `host:${request.agentId}:${versionText || 'unknown-version'}`;
      const helpText = commandOutput(help);
      const claudeHelpModels =
        request.agentId === 'claude' ? parseClaudeModelHelp(helpText) : [];
      const commands = modelListCommands(request.agentId, helpText);
      for (const modelCommand of commands) {
        const result = await this.runtime.runHost(modelCommand, timeoutMs);
        if (result.code !== 0) continue;
        const models = parseAgentModelList(commandOutput(result));
        if (models.length > 0) return { models, installationFingerprint };
      }

      if (adapter.modelCacheCommand) {
        const result = await this.runtime.runHost(adapter.modelCacheCommand, timeoutMs);
        if (result.code === 0) {
          const models =
            request.agentId === 'claude'
              ? parseClaudeModels(String(result.stdout ?? ''))
              : parseCodexModelCache(String(result.stdout ?? ''));
          if (models.length > 0) return { models, installationFingerprint };
        }
      }
      if (claudeHelpModels.length > 0) {
        return { models: claudeHelpModels, installationFingerprint };
      }

      return {
        models: [],
        installationFingerprint,
        error:
          commands.length > 0
            ? `No models discovered for ${request.agentId} (${commands.length} commands tried)`
            : `No model discovery command is available for ${request.agentId}`,
      };
    }

    const containerName = String(request.target.containerName ?? '').trim();
    if (!containerName) {
      return { models: [], error: 'No container is available for model discovery.' };
    }
    let installed = await this.runtime.runContainer(
      containerName,
      `command -v ${adapter.binary} >/dev/null 2>&1`,
      timeoutMs,
    );
    if (installed.code !== 0 && this.runtime.ensureContainerAgent) {
      await this.runtime.ensureContainerAgent(request.agentId, request.target);
      installed = await this.runtime.runContainer(
        containerName,
        `command -v ${adapter.binary} >/dev/null 2>&1`,
        timeoutMs,
      );
    }
    if (installed.code !== 0) {
      return { models: [], error: `${adapter.binary} is not installed in the catalog probe` };
    }

    const [help, version] = await Promise.all([
      this.runtime.runContainer(containerName, `${adapter.binary} --help`, timeoutMs),
      this.runtime.runContainer(containerName, `${adapter.binary} --version`, timeoutMs),
    ]);
    const versionText = commandOutput(version).replace(/\s+/g, ' ').slice(0, 200);
    const installationFingerprint = `container:${request.agentId}:${versionText || 'unknown-version'}`;
    const helpText = commandOutput(help);
    const claudeHelpModels =
      request.agentId === 'claude' ? parseClaudeModelHelp(helpText) : [];
    const commands = modelListCommands(request.agentId, helpText);
    for (const command of commands) {
      const result = await this.runtime.runContainer(containerName, command, timeoutMs);
      if (result.code !== 0) continue;
      const models = parseAgentModelList(commandOutput(result));
      if (models.length > 0) return { models, installationFingerprint };
    }

    if (adapter.modelCacheCommand) {
      const result = await this.runtime.runContainer(
        containerName,
        adapter.modelCacheCommand,
        timeoutMs,
      );
      if (request.agentId === 'claude') {
        // One list serves host and container drones alike, and the catalog probe's Claude CLI can be older (and
        // never signed in, so without a model catalog): take the newest catalog either one cached, else the newest
        // embedded model of each family either one knows. Claude Code passes the id to the API.
        const host = await this.runtime.runHost(adapter.modelCacheCommand, timeoutMs).catch(() => null);
        const models = parseClaudeModels(
          [result.code === 0 ? result.stdout : '', host?.code === 0 ? host.stdout : ''].map((out) => String(out ?? '')).join('\n'),
        );
        if (models.length > 0) return { models, installationFingerprint };
      } else if (result.code === 0) {
        const models = parseCodexModelCache(String(result.stdout ?? ''));
        if (models.length > 0) return { models, installationFingerprint };
      }
    }
    if (claudeHelpModels.length > 0) {
      return { models: claudeHelpModels, installationFingerprint };
    }

    return {
      models: [],
      installationFingerprint,
      error:
        commands.length > 0
          ? `No models discovered for ${request.agentId} (${commands.length} commands tried)`
          : `No model discovery command is available for ${request.agentId}`,
    };
  }
}

/**
 * Claude Code takes `--effort` for any model it runs. With no effort picked it
 * uses the user's own setting, so these models have no default level.
 */
function withClaudeEffortLevels(models: AgentModelCatalogResult['models']): AgentModelCatalogResult['models'] {
  return models.map((model) => ({
    ...model,
    reasoningLevels: [...CLAUDE_EFFORT_LEVELS],
    defaultReasoningLevel: '',
  }));
}
