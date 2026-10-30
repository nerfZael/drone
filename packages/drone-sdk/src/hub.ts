import { ConflictError, NotFoundError, TimeoutError, TransportError, ValidationError } from './errors';
import type {
  ChatMessage,
  ChatSummary,
  CreateDroneBatchItem,
  CreateManyResult,
  DroneGroupSummary,
  DroneRecord,
  DroneTransport,
  ListDronesInput,
  ListMessagesInput,
  MessageInput,
  RequestOptions,
  RunRecord,
  RunStatus,
  SendOptions,
  RemoveDroneInput,
  SetDroneGroupResult,
} from './types';

type HubTransportOptions = {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
};

type JsonValue = null | boolean | number | string | JsonObject | JsonValue[];
type JsonObject = { [key: string]: JsonValue };

function joinUrl(baseUrl: string, pathname: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return new URL(pathname.replace(/^\//, ''), base).toString();
}

function mergeSignal(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  if (!a) return b;
  if (!b) return a;
  const controller = new AbortController();
  const abort = () => controller.abort();
  a.addEventListener('abort', abort, { once: true });
  b.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

function normalizeRunStatus(value: unknown): RunStatus {
  const status = String(value ?? '').trim().toLowerCase();
  if (status === 'done') return 'done';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled' || status === 'canceled') return 'canceled';
  if (status === 'queued') return 'queued';
  return 'running';
}

function applyMessageFilters(messages: ChatMessage[], input?: ListMessagesInput): ChatMessage[] {
  let list = [...messages];
  if (input?.cursor) {
    const cursorIndex = list.findIndex((message) => message.id === input.cursor);
    if (cursorIndex >= 0) list = list.slice(cursorIndex + 1);
  }
  if (input?.order === 'desc') list.reverse();
  if (typeof input?.limit === 'number' && input.limit >= 0) list = list.slice(0, input.limit);
  return list;
}

function normalizePromptId(key?: string): string | undefined {
  if (!key) return undefined;
  const trimmed = key.trim();
  if (!trimmed) return undefined;
  const safe = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (safe.length >= 6 && safe.length <= 96) return safe;
  let hash = 0;
  for (let index = 0; index < trimmed.length; index += 1) {
    hash = (hash * 31 + trimmed.charCodeAt(index)) >>> 0;
  }
  return `msg-${hash.toString(16).padStart(8, '0')}`;
}

function normalizePrompt(message: MessageInput): string {
  if (typeof message === 'string') {
    const value = message.trim();
    if (!value) throw new ValidationError('message content cannot be empty');
    return value;
  }
  const value = String(message.content ?? '').trim();
  if (!value) throw new ValidationError('message content cannot be empty');
  return value;
}

type BuiltinSeedAgentId = 'cursor' | 'codex' | 'claude' | 'opencode' | 'pi' | 'blip';
type SeedAgentBody =
  | { kind: 'builtin'; id: BuiltinSeedAgentId }
  | { kind: 'custom'; id: string; label: string; command: string };

function normalizeBuiltinSeedAgentId(raw: unknown): BuiltinSeedAgentId | null {
  const id = String(raw ?? '').trim().toLowerCase();
  if (id === 'cursor' || id === 'codex' || id === 'claude' || id === 'opencode' || id === 'pi' || id === 'blip') return id;
  return null;
}

function normalizeCreateSeedAgent(raw: unknown): SeedAgentBody | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'string') {
    const id = normalizeBuiltinSeedAgentId(raw);
    if (!id) throw new ValidationError(`invalid built-in agent id: ${raw}`);
    return { kind: 'builtin', id };
  }
  if (typeof raw !== 'object') {
    throw new ValidationError('agent must be a built-in id string or an agent object');
  }

  const kind = String((raw as any).kind ?? '').trim().toLowerCase();
  if (kind === 'builtin') {
    const id = normalizeBuiltinSeedAgentId((raw as any).id);
    if (!id) throw new ValidationError('invalid built-in agent id');
    return { kind: 'builtin', id };
  }

  const idRaw = String((raw as any).id ?? '').trim();
  const label = String((raw as any).label ?? '').trim();
  const command = String((raw as any).command ?? '').trim();

  // Accept object shorthand for built-ins: { id: "codex" }.
  if (!kind && !label && !command) {
    const builtinId = normalizeBuiltinSeedAgentId(idRaw);
    if (builtinId) return { kind: 'builtin', id: builtinId };
  }

  if (kind === 'custom' || !kind) {
    if (!idRaw || !label || !command) {
      throw new ValidationError('custom agent requires id, label, and command');
    }
    return { kind: 'custom', id: idRaw, label, command };
  }

  throw new ValidationError('agent.kind must be "builtin" or "custom"');
}

function normalizeCreateAgentPermissionMode(
  raw: unknown,
): 'read' | 'write' | 'execute' | undefined {
  const value = String(raw ?? '').trim();
  if (!value) return undefined;
  if (value === 'execute' || value === 'write' || value === 'read') return value;
  throw new ValidationError(
    'agentPermissionMode must be "read", "write", or "execute"',
  );
}

function normalizeCreateApprovalPolicy(
  raw: unknown,
): 'ask' | 'auto' | 'none' | undefined {
  const value = String(raw ?? '').trim();
  if (!value) return undefined;
  if (value === 'ask' || value === 'auto' || value === 'none') return value;
  throw new ValidationError(
    'approvalPolicy must be "ask", "auto", or "none"',
  );
}

function resolveCreateSeedFields(input: CreateDroneBatchItem): {
  seedAgent?: SeedAgentBody;
  seedModel?: string;
  seedAgentPermissionMode?: 'read' | 'write' | 'execute';
  seedApprovalPolicy?: 'ask' | 'auto' | 'none';
} {
  const seedAgent = normalizeCreateSeedAgent(input.agent);
  const seedModel = String(input.model ?? '').trim() || undefined;
  const seedAgentPermissionMode = normalizeCreateAgentPermissionMode(input.agentPermissionMode);
  const seedApprovalPolicy = normalizeCreateApprovalPolicy(input.approvalPolicy);
  return {
    ...(seedAgent ? { seedAgent } : {}),
    ...(seedModel ? { seedModel } : {}),
    ...(seedAgentPermissionMode ? { seedAgentPermissionMode } : {}),
    ...(seedApprovalPolicy ? { seedApprovalPolicy } : {}),
  };
}

async function requestJson<T extends JsonValue>(
  options: HubTransportOptions,
  pathname: string,
  init: RequestInit = {},
  requestOptions?: RequestOptions,
): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = requestOptions?.timeoutMs ?? 5000;
  const signal = mergeSignal(controller.signal, mergeSignal(init.signal as AbortSignal | undefined, requestOptions?.signal));
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await (options.fetch ?? fetch)(joinUrl(options.baseUrl, pathname), {
      ...init,
      signal,
      headers: {
        authorization: `Bearer ${options.token}`,
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const message = String(data?.error ?? text ?? `${init.method ?? 'GET'} ${pathname} failed`).trim();
      if (response.status === 404) throw new NotFoundError(message);
      if (response.status === 409) throw new ConflictError(message);
      throw new TransportError(message, response.status);
    }
    return data as T;
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      throw new TimeoutError(`request timeout after ${timeoutMs}ms: ${init.method ?? 'GET'} ${pathname}`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function toDroneRecord(drone: any): DroneRecord {
  return {
    id: String(drone?.id ?? ''),
    name: String(drone?.name ?? ''),
    group: typeof drone?.group === 'string' && drone.group.trim() ? String(drone.group).trim() : undefined,
    groupId: typeof drone?.groupId === 'string' && drone.groupId.trim() ? String(drone.groupId).trim() : undefined,
    runtime: 'container',
    persistVolume: typeof drone?.persistVolume === 'boolean' ? drone.persistVolume : undefined,
    createdAt: typeof drone?.createdAt === 'string' ? drone.createdAt : undefined,
    repoPath: typeof drone?.repoPath === 'string' ? drone.repoPath : undefined,
    cwd: typeof drone?.cwd === 'string' ? drone.cwd : undefined,
  };
}

function toSetDroneGroupResult(response: any): SetDroneGroupResult {
  return {
    group: typeof response?.group === 'string' && response.group.trim() ? response.group.trim() : null,
    moved: Array.isArray(response?.moved)
      ? response.moved.map((item: any) => ({
          id: String(item?.id ?? ''),
          name: String(item?.name ?? ''),
          previousGroup: typeof item?.previousGroup === 'string' && item.previousGroup.trim() ? String(item.previousGroup).trim() : null,
          group: typeof item?.group === 'string' && item.group.trim() ? String(item.group).trim() : null,
        }))
      : [],
    rejected: Array.isArray(response?.rejected)
      ? response.rejected.map((item: any) => ({
          id: String(item?.id ?? ''),
          error: String(item?.error ?? 'rejected'),
        }))
      : [],
    total: Number.isFinite(Number(response?.total)) ? Number(response.total) : 0,
  };
}

function transcriptToMessages(chatName: string, transcripts: any[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const transcript of transcripts) {
    const promptId = typeof transcript?.id === 'string' && transcript.id.trim() ? String(transcript.id).trim() : undefined;
    const promptAt = typeof transcript?.promptAt === 'string' ? transcript.promptAt : transcript?.at;
    const completedAt = typeof transcript?.completedAt === 'string' ? transcript.completedAt : transcript?.at;
    const prompt = String(transcript?.prompt ?? '').trim();
    const output = String(transcript?.output ?? '').trim();
    if (prompt) {
      messages.push({
        id: `${promptId ?? `${messages.length}`}:user`,
        chat: chatName,
        role: 'user',
        content: prompt,
        createdAt: String(promptAt ?? new Date().toISOString()),
        runId: promptId,
      });
    }
    if (output) {
      messages.push({
        id: `${promptId ?? `${messages.length}`}:assistant`,
        chat: chatName,
        role: 'assistant',
        content: output,
        createdAt: String(completedAt ?? promptAt ?? new Date().toISOString()),
        runId: promptId,
      });
    }
    if (!transcript?.ok && !output) {
      messages.push({
        id: `${promptId ?? `${messages.length}`}:assistant-error`,
        chat: chatName,
        role: 'assistant',
        content: String(transcript?.error ?? 'failed'),
        createdAt: String(completedAt ?? promptAt ?? new Date().toISOString()),
        runId: promptId,
      });
    }
  }
  return messages;
}

async function resolveDeleteMode(
  options: HubTransportOptions,
  requestOptions?: RequestOptions,
): Promise<'trash' | 'legacy-archive' | 'permanent'> {
  const response = await requestJson<any>(options, '/api/settings/delete-action', { method: 'GET' }, requestOptions);
  const mode = response?.deleteAction?.mode;
  // Hubs from before the archive was renamed to trash report 'archive' and only know its old route.
  if (mode === 'archive') return 'legacy-archive';
  return mode === 'trash' ? 'trash' : 'permanent';
}

export function hubTransport(options: HubTransportOptions): DroneTransport {
  return {
    async createDrone(input: CreateDroneBatchItem, requestOptions?: RequestOptions): Promise<DroneRecord> {
      const { seedAgent, seedModel, seedAgentPermissionMode, seedApprovalPolicy } =
        resolveCreateSeedFields(input);
      const body: JsonObject = {
        name: input.name,
        runtime: input.runtime ?? 'container',
      };
      if (seedAgent) body.seedAgent = seedAgent as unknown as JsonObject;
      if (seedModel) body.seedModel = seedModel;
      if (seedAgentPermissionMode) body.seedAgentPermissionMode = seedAgentPermissionMode;
      if (seedApprovalPolicy) body.seedApprovalPolicy = seedApprovalPolicy;
      if (input.groupId) body.groupId = input.groupId;
      else if (input.group) body.group = input.group;
      if (input.cwd) body.cwd = input.cwd;
      if (input.repoPath) body.repoPath = input.repoPath;
      if (typeof input.persistVolume === 'boolean') body.persistVolume = input.persistVolume;
      if (input.cloneFrom) body.cloneFrom = input.cloneFrom;
      if (typeof input.cloneChats === 'boolean') body.cloneChats = input.cloneChats;
      const response = await requestJson<any>(
        options,
        '/api/drones',
        { method: 'POST', body: JSON.stringify(body) },
        requestOptions,
      );
      return {
        id: String(response?.id ?? ''),
        name: String(response?.name ?? input.name),
        group: typeof response?.group === 'string' ? response.group : input.group,
        groupId: typeof response?.groupId === 'string' ? response.groupId : input.groupId,
        runtime: input.runtime ?? 'container',
        persistVolume: input.persistVolume,
      };
    },

    async createDrones(inputs: CreateDroneBatchItem[], requestOptions?: RequestOptions): Promise<CreateManyResult> {
      const response = await requestJson<any>(
        options,
        '/api/drones/batch',
        {
          method: 'POST',
          body: JSON.stringify({
            drones: inputs.map((item) => ({
              ...resolveCreateSeedFields(item),
              name: item.name,
              runtime: item.runtime ?? 'container',
              ...(item.groupId ? { groupId: item.groupId } : item.group ? { group: item.group } : {}),
              ...(item.cwd ? { cwd: item.cwd } : {}),
              ...(item.repoPath ? { repoPath: item.repoPath } : {}),
              ...(typeof item.persistVolume === 'boolean' ? { persistVolume: item.persistVolume } : {}),
              ...(item.cloneFrom ? { cloneFrom: item.cloneFrom } : {}),
              ...(typeof item.cloneChats === 'boolean' ? { cloneChats: item.cloneChats } : {}),
            })),
          }),
        },
        requestOptions,
      );
      return {
        accepted: Array.isArray(response?.accepted)
          ? response.accepted.map((item: any) => ({
              id: String(item?.id ?? ''),
              name: String(item?.name ?? ''),
              group: typeof item?.group === 'string' && item.group.trim()
                ? String(item.group).trim()
                : inputs.find((input) => input.name === String(item?.name ?? ''))?.group,
              groupId: typeof item?.groupId === 'string' && item.groupId.trim()
                ? String(item.groupId).trim()
                : inputs.find((input) => input.name === String(item?.name ?? ''))?.groupId,
              runtime: 'container',
              persistVolume: typeof item?.persistVolume === 'boolean' ? item.persistVolume : undefined,
            }))
          : [],
        rejected: Array.isArray(response?.rejected)
          ? response.rejected.map((item: any) => ({
              name: String(item?.name ?? ''),
              error: String(item?.error ?? 'rejected'),
            }))
          : [],
      };
    },

    async getDrone(idOrName: string, requestOptions?: RequestOptions): Promise<DroneRecord | null> {
      const drones = await this.listDrones(undefined, requestOptions);
      return drones.find((drone) => drone.id === idOrName || drone.name === idOrName) ?? null;
    },

    async listDrones(input?: ListDronesInput, requestOptions?: RequestOptions): Promise<DroneRecord[]> {
      const response = await requestJson<any>(options, '/api/drones', { method: 'GET' }, requestOptions);
      let drones = Array.isArray(response?.drones) ? response.drones.map(toDroneRecord) : [];
      if (input?.group) drones = drones.filter((drone: DroneRecord) => drone.group === input.group);
      if (input?.names?.length) {
        const wanted = new Set(input.names);
        drones = drones.filter((drone: DroneRecord) => wanted.has(drone.name) || wanted.has(drone.id));
      }
      return drones;
    },

    async listGroups(requestOptions?: RequestOptions): Promise<DroneGroupSummary[]> {
      const response = await requestJson<any>(options, '/api/groups', { method: 'GET' }, requestOptions);
      return Array.isArray(response?.groups)
        ? response.groups.map((group: any) => ({
            id: String(group?.id ?? ''),
            repoPath: String(group?.repoPath ?? ''),
            name: String(group?.name ?? ''),
            label: String(group?.label ?? group?.name ?? ''),
            parentId: typeof group?.parentId === 'string' && group.parentId ? group.parentId : null,
            count: Number(group?.totalCount ?? 0),
          }))
        : [];
    },

    async setDroneGroup(droneIds: string[], group: string | null, requestOptions?: RequestOptions): Promise<SetDroneGroupResult> {
      const response = await requestJson<any>(
        options,
        '/api/drones/group-set',
        { method: 'POST', body: JSON.stringify({ droneIds, group: group ?? null }) },
        requestOptions,
      );
      return toSetDroneGroupResult(response);
    },

    async renameDrone(idOrName: string, nextName: string, requestOptions?: RequestOptions): Promise<DroneRecord> {
      await requestJson<any>(
        options,
        `/api/drones/${encodeURIComponent(idOrName)}/rename`,
        { method: 'POST', body: JSON.stringify({ newName: nextName }) },
        requestOptions,
      );
      const updated = await this.getDrone(idOrName, requestOptions);
      if (updated) return updated;
      return { id: idOrName, name: nextName, runtime: 'container' };
    },

    async trashDrone(idOrName: string, requestOptions?: RequestOptions): Promise<void> {
      await requestJson<any>(
        options,
        `/api/drones/${encodeURIComponent(idOrName)}/trash`,
        { method: 'POST', body: JSON.stringify({}) },
        requestOptions,
      );
    },

    async removeDrone(idOrName: string, input?: RemoveDroneInput, requestOptions?: RequestOptions): Promise<void> {
      const mode =
        input?.mode && input.mode !== 'auto' ? input.mode : await resolveDeleteMode(options, requestOptions);
      if (mode === 'trash') {
        await this.trashDrone(idOrName, requestOptions);
        return;
      }
      if (mode === 'legacy-archive') {
        await requestJson<any>(
          options,
          `/api/drones/${encodeURIComponent(idOrName)}/archive`,
          { method: 'POST', body: JSON.stringify({}) },
          requestOptions,
        );
        return;
      }
      const search = new URLSearchParams();
      if (input?.keepVolume) search.set('keepVolume', '1');
      const suffix = search.size > 0 ? `?${search.toString()}` : '';
      await requestJson<any>(
        options,
        `/api/drones/${encodeURIComponent(idOrName)}${suffix}`,
        { method: 'DELETE' },
        requestOptions,
      );
    },

    async listChats(droneIdOrName: string, requestOptions?: RequestOptions): Promise<ChatSummary[]> {
      const response = await requestJson<any>(
        options,
        `/api/drones/${encodeURIComponent(droneIdOrName)}/chats`,
        { method: 'GET' },
        requestOptions,
      );
      const draftByChat: Record<string, boolean> =
        response?.draftChats && typeof response.draftChats === 'object' && !Array.isArray(response.draftChats)
          ? Object.fromEntries(
              Object.entries(response.draftChats)
                .map(([name, draft]) => [String(name).trim(), draft === true] as const)
                .filter(([name, draft]) => Boolean(name) && draft),
            )
          : {};
      for (const item of Array.isArray(response?.chatDetails) ? response.chatDetails : []) {
        const name = String(item?.chat ?? item?.name ?? '').trim();
        if (name && item?.draft === true) draftByChat[name] = true;
      }
      return Array.isArray(response?.chats)
        ? response.chats
            .map((item: any) => {
              const name = typeof item === 'string' ? item : String(item?.chat ?? item?.name ?? '');
              const cleanName = String(name ?? '').trim();
              if (!cleanName) return null;
              const draft = (typeof item === 'object' && item?.draft === true) || draftByChat[cleanName] === true;
              return {
                name: cleanName,
                ...(draft ? { draft: true } : {}),
              };
            })
            .filter(Boolean) as ChatSummary[]
        : [];
    },

    async ensureChat(droneIdOrName: string, chatName: string, requestOptions?: RequestOptions): Promise<ChatSummary> {
      try {
        await requestJson<any>(
          options,
          `/api/drones/${encodeURIComponent(droneIdOrName)}/chats`,
          {
            method: 'POST',
            body: JSON.stringify({ name: chatName }),
          },
          requestOptions,
        );
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
      }
      return { name: chatName };
    },

    async removeChat(droneIdOrName: string, chatName: string, requestOptions?: RequestOptions): Promise<void> {
      await requestJson<any>(
        options,
        `/api/drones/${encodeURIComponent(droneIdOrName)}/chats/${encodeURIComponent(chatName)}`,
        { method: 'DELETE' },
        requestOptions,
      );
    },

    async sendMessage(
      droneIdOrName: string,
      chatName: string,
      message: MessageInput,
      requestOptions?: SendOptions,
    ): Promise<RunRecord> {
      const prompt = normalizePrompt(message);
      const promptId = normalizePromptId(requestOptions?.idempotencyKey);
      const response = await requestJson<any>(
        options,
        `/api/drones/${encodeURIComponent(droneIdOrName)}/chats/${encodeURIComponent(chatName)}/prompt`,
        {
          method: 'POST',
          body: JSON.stringify({
            prompt,
            ...(promptId ? { promptId } : {}),
          }),
        },
        requestOptions,
      );
      return {
        id: String(response?.promptId ?? promptId ?? ''),
        droneId: String(response?.id ?? droneIdOrName),
        chatName: String(response?.chat ?? chatName),
        status: normalizeRunStatus(response?.pendingState),
      };
    },

    async getRun(
      droneIdOrName: string,
      chatName: string,
      runId: string,
      requestOptions?: RequestOptions,
    ): Promise<RunRecord> {
      const state = await requestJson<any>(
        options,
        `/api/drones/${encodeURIComponent(droneIdOrName)}/chats/${encodeURIComponent(chatName)}/state?turn=all`,
        { method: 'GET' },
        requestOptions,
      ).catch((error) => {
        if (!(error instanceof TransportError) || error.status !== 410) throw error;
        return requestJson<any>(
          options,
          `/api/drones/${encodeURIComponent(droneIdOrName)}/chats/${encodeURIComponent(chatName)}/state?transcript=none`,
          { method: 'GET' },
          requestOptions,
        );
      });

      const pendingMatch = Array.isArray(state?.pending)
        ? state.pending.find((item: any) => String(item?.id ?? '').trim() === runId)
        : null;
      const transcriptMatch = Array.isArray(state?.transcripts)
        ? state.transcripts.find((item: any) => String(item?.id ?? '').trim() === runId)
        : null;

      if (transcriptMatch) {
        return {
          id: runId,
          droneId: String(state?.id ?? droneIdOrName),
          chatName,
          status: transcriptMatch?.ok === false ? 'failed' : 'done',
          startedAt:
            typeof transcriptMatch?.startedAt === 'string'
              ? transcriptMatch.startedAt
              : typeof transcriptMatch?.promptAt === 'string'
                ? transcriptMatch.promptAt
                : transcriptMatch?.at,
          finishedAt:
            typeof transcriptMatch?.completedAt === 'string'
              ? transcriptMatch.completedAt
              : typeof transcriptMatch?.at === 'string'
                ? transcriptMatch.at
                : undefined,
          error: transcriptMatch?.ok === false ? String(transcriptMatch?.error ?? 'failed') : undefined,
        };
      }

      if (pendingMatch) {
        return {
          id: runId,
          droneId: String(state?.id ?? droneIdOrName),
          chatName,
          status: normalizeRunStatus(pendingMatch?.state),
          startedAt:
            typeof pendingMatch?.startedAt === 'string' ? pendingMatch.startedAt : undefined,
          error: typeof pendingMatch?.error === 'string' ? pendingMatch.error : undefined,
        };
      }

      return {
        id: runId,
        droneId: String(state?.id ?? droneIdOrName),
        chatName,
        status: 'running',
      };
    },

    async cancelRun(
      droneIdOrName: string,
      chatName: string,
      runId: string,
      requestOptions?: RequestOptions,
    ): Promise<void> {
      try {
        await requestJson<any>(
          options,
          `/api/drones/${encodeURIComponent(droneIdOrName)}/chats/${encodeURIComponent(chatName)}/pending/${encodeURIComponent(runId)}`,
          { method: 'DELETE' },
          requestOptions,
        );
      } catch (error) {
        if (error instanceof NotFoundError) return;
        throw error;
      }
    },

    async listMessages(
      droneIdOrName: string,
      chatName: string,
      input?: ListMessagesInput,
      requestOptions?: RequestOptions,
    ): Promise<ChatMessage[]> {
      try {
        const transcript = await requestJson<any>(
          options,
          `/api/drones/${encodeURIComponent(droneIdOrName)}/chats/${encodeURIComponent(chatName)}/state?turn=all&transcript=selected&pending=none`,
          { method: 'GET' },
          requestOptions,
        );
        const messages = transcriptToMessages(chatName, Array.isArray(transcript?.transcripts) ? transcript.transcripts : []);
        return applyMessageFilters(messages, input);
      } catch (error) {
        if (!(error instanceof TransportError) || error.status !== 410) throw error;
        const output = await requestJson<any>(
          options,
          `/api/drones/${encodeURIComponent(droneIdOrName)}/chats/${encodeURIComponent(chatName)}/output`,
          { method: 'GET' },
          requestOptions,
        );
        const raw = String(output?.output ?? '').trim();
        const messages = raw
          ? [
              {
                id: `${chatName}:output`,
                chat: chatName,
                role: 'assistant' as const,
                content: raw,
                createdAt: new Date().toISOString(),
              },
            ]
          : [];
        return applyMessageFilters(messages, input);
      }
    },
  };
}
