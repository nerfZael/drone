import crypto from 'node:crypto';

import {
  CHANGE_REQUEST_AGENT_KINDS,
  type ChangeRequestAgentDefinition,
  type ChangeRequestAgentRun,
} from '@drone/hub-model';

import { ChangeRequestError } from '../change-request-error';
import type { ChangeRequestDomainEvent } from '../change-request-events';
import type { ChangeRequestRecord } from '../change-request-types';
import type { ChangeRequestAgentCheckout } from './change-request-agent-checkout';
import {
  changeRequestAgentDroneMetadata,
  tagChangeRequestAgentDrone,
  type ChangeRequestAgentDroneMetadata,
} from './change-request-agent-drone-metadata';
import type { ChangeRequestAgentDefinitionInput, ChangeRequestAgentStore } from './change-request-agent-store';

const MAX_NAME_LENGTH = 80;
const MAX_MESSAGE_LENGTH = 20_000;
const MAX_MODEL_LENGTH = 120;
const MAX_REASONING_LENGTH = 40;
const DRONE_READY_TIMEOUT_MS = 15 * 60_000;

export type ChangeRequestAgentServiceDependencies = {
  store: ChangeRequestAgentStore;
  changeRequests: {
    /** Throws a 404 ChangeRequestError for an unknown request. */
    record: (requestNumber: number) => ChangeRequestRecord;
    prepareAgentCheckout: (input: {
      requestNumber: number;
      droneId: string;
      drone: any;
      worktreeName: string;
    }) => Promise<ChangeRequestAgentCheckout>;
    /** Chats with a live comment on the request. */
    commentChatIds?: (requestNumber: number) => Set<string>;
  };
  /** Every real and pending drone, with its registry entry. */
  listDrones: () => Promise<Array<{ id: string; drone: any; state: 'real' | 'pending' }>>;
  /** The drone with its chats. Builds the full registry projection (seconds, ~1 GB): call it once, never in a loop. */
  resolveDrone: (droneId: string) => Promise<any>;
  /** The drone's lifecycle only (state, phase, error), from the canonical store; cheap enough to poll. */
  resolveDroneLifecycle: (droneId: string) => Promise<any>;
  localApiRequest: (method: 'POST' | 'DELETE', pathname: string, body?: unknown) => Promise<any>;
  tagDrone?: typeof tagChangeRequestAgentDrone;
  importDroneChats: (input: { droneId: string; chats: unknown }) => Promise<unknown>;
  listChats: (input: { droneId: string }) => { chats: string[] };
  createChat: (input: any) => Promise<any>;
  buildChatEntry: (input: any) => any;
  projectChats: (droneId: string) => Promise<void>;
  enqueuePrompt: (input: any) => Promise<any>;
  notifyChatWrite?: (droneId: string, chatName: string) => void;
  notifyDroneWrite?: () => void;
  /** Subscribes an agent's chat to replies by the author chat or a person, in threads it wrote in. */
  subscribeToReplies?: (input: {
    chatId: string;
    droneId: string;
    chatName: string;
    requestNumber: number;
  }) => Promise<void>;
  /** Ends that subscription, when its agent's Wake on replies is turned off. */
  unsubscribeFromReplies?: (input: { chatId: string; requestNumber: number }) => Promise<void>;
  now: () => string;
  sleep?: (ms: number) => Promise<void>;
  log: (level: 'info' | 'warn', message: string, details?: Record<string, unknown>) => void;
};

/**
 * Agents defined in settings and started on change requests. Every agent chat of one request
 * runs in one hidden container drone, made on the first start and deleted when the request is
 * merged or closed.
 */
export class ChangeRequestAgentService {
  private readonly droneCreations = new Map<number, Promise<{ id: string; drone: any }>>();
  private readonly launches = new Set<Promise<void>>();
  private readonly droneQueues = new Map<string, Promise<unknown>>();
  // Runs whose chat was subscribed to replies since the Hub started; subscribing again is harmless.
  private readonly repliesSubscribed = new Set<string>();

  constructor(private readonly deps: ChangeRequestAgentServiceDependencies) {}

  listDefinitions(): ChangeRequestAgentDefinition[] {
    return this.deps.store.listDefinitions();
  }

  async createDefinition(input: unknown): Promise<ChangeRequestAgentDefinition> {
    return await this.deps.store.createDefinition(definitionInput(input));
  }

  async updateDefinition(id: string, input: unknown): Promise<ChangeRequestAgentDefinition> {
    const before = this.deps.store.getDefinition(id);
    const updated = await this.deps.store.updateDefinition(id, definitionInput(input));
    if (!updated) throw new ChangeRequestError('Unknown change request agent.', 404, 'agent_not_found');
    // Wake on replies applies to the agent's running chats too, not only to the next ones.
    if (before && before.wakeOnReplies !== updated.wakeOnReplies) {
      await this.applyWakeOnReplies(updated).catch((error: unknown) => {
        this.deps.log('warn', 'change request agent reply subscriptions update failed', {
          agentId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    return updated;
  }

  private async applyWakeOnReplies(definition: ChangeRequestAgentDefinition): Promise<void> {
    if (definition.wakeOnReplies) {
      await this.subscribeCommentedRuns();
      return;
    }
    for (const run of this.deps.store.listRunningRuns()) {
      if (run.definitionId !== definition.id || !run.chatId) continue;
      this.repliesSubscribed.delete(run.id);
      await this.deps.unsubscribeFromReplies?.({ chatId: run.chatId, requestNumber: run.requestNumber });
    }
  }

  async deleteDefinition(id: string): Promise<void> {
    if (!(await this.deps.store.deleteDefinition(id))) {
      throw new ChangeRequestError('Unknown change request agent.', 404, 'agent_not_found');
    }
  }

  /** Runs whose container was deleted (by hand, or with the request) end with it. */
  async listRuns(requestNumber: number): Promise<ChangeRequestAgentRun[]> {
    return await this.withGoneContainersEnded(
      () => this.deps.store.listRuns(requestNumber),
    );
  }

  /** The runs of several requests, by request number, for the request list. */
  async listRunsForRequests(requestNumbers: readonly number[]): Promise<Record<number, ChangeRequestAgentRun[]>> {
    const runs = await this.withGoneContainersEnded(() => this.deps.store.listRunsForRequests(requestNumbers));
    const byRequest: Record<number, ChangeRequestAgentRun[]> = {};
    for (const run of runs) (byRequest[run.requestNumber] ??= []).push(run);
    return byRequest;
  }

  private async withGoneContainersEnded(read: () => ChangeRequestAgentRun[]): Promise<ChangeRequestAgentRun[]> {
    const runs = read();
    const live = runs.filter((run) => run.status === 'running' && run.droneId);
    if (live.length === 0) return runs;
    const droneIds = new Set((await this.deps.listDrones()).map((drone) => drone.id));
    const gone = live.filter((run) => !droneIds.has(run.droneId!));
    for (const run of gone) await this.deps.store.updateRun(run.id, { status: 'ended' });
    return gone.length === 0 ? runs : read();
  }

  /** Records the run and returns it at once; the container, branches and chat are prepared in the background. */
  async start(requestNumber: number, definitionId: string): Promise<ChangeRequestAgentRun> {
    const definition = this.deps.store.getDefinition(String(definitionId ?? '').trim());
    if (!definition) throw new ChangeRequestError('Unknown change request agent.', 404, 'agent_not_found');
    const request = this.deps.changeRequests.record(requestNumber);
    if (request.status !== 'open') {
      throw new ChangeRequestError('Agents can only be started on open change requests.', 409, 'request_not_open');
    }
    const run = await this.deps.store.createRun({
      requestId: request.id,
      requestNumber: request.number,
      definitionId: definition.id,
      agentName: definition.name,
      phase: 'Starting the container',
    });
    const launch = this.launch(run, definition, request)
      .catch(async (error: unknown) => {
        if (error instanceof RunEnded) return;
        const message = error instanceof Error ? error.message : String(error);
        this.deps.log('warn', 'change request agent failed to start', {
          requestNumber: request.number,
          runId: run.id,
          error: message,
        });
        await this.deps.store.updateStartingRun(run.id, { status: 'failed', phase: null, error: message });
      })
      .then(() => this.cleanUpIfCompleted(request))
      .finally(() => this.launches.delete(launch));
    this.launches.add(launch);
    return run;
  }

  /**
   * An agent's first comment on its request subscribes its chat to the replies, unless its
   * definition turned that off. Later comments find it subscribed.
   */
  async commented(event: ChangeRequestDomainEvent): Promise<void> {
    const author = event.comment?.author;
    if (event.eventType !== 'change_request.comment.created' || author?.kind !== 'chat' || !author.id) return;
    if (event.request.status !== 'open') return;
    const run = this.deps.store
      .listRuns(event.requestNumber)
      .find((candidate) => candidate.chatId === author.id && candidate.status === 'running');
    if (run) await this.subscribeRunToReplies(run);
  }

  /**
   * Running agents that commented before the Hub started (or before reply subscriptions existed)
   * are subscribed now, as their next comment would.
   */
  async subscribeCommentedRuns(): Promise<void> {
    const commentChatIds = this.deps.changeRequests.commentChatIds;
    if (!commentChatIds) return;
    const byRequest = new Map<number, ChangeRequestAgentRun[]>();
    for (const run of this.deps.store.listRunningRuns()) {
      byRequest.set(run.requestNumber, [...(byRequest.get(run.requestNumber) ?? []), run]);
    }
    for (const [requestNumber, runs] of byRequest) {
      let chatIds: Set<string>;
      try {
        if (this.deps.changeRequests.record(requestNumber).status !== 'open') continue;
        chatIds = commentChatIds(requestNumber);
      } catch {
        continue;
      }
      for (const run of runs) {
        if (run.chatId && chatIds.has(run.chatId)) await this.subscribeRunToReplies(run);
      }
    }
  }

  private async subscribeRunToReplies(run: ChangeRequestAgentRun): Promise<void> {
    if (!this.deps.subscribeToReplies || !run.chatId || !run.droneId || !run.chatName) return;
    if (this.repliesSubscribed.has(run.id)) return;
    const definition = run.definitionId ? this.deps.store.getDefinition(run.definitionId) : null;
    // A deleted definition keeps the default.
    if (definition && !definition.wakeOnReplies) return;
    this.repliesSubscribed.add(run.id);
    try {
      await this.deps.subscribeToReplies({
        chatId: run.chatId,
        droneId: run.droneId,
        chatName: run.chatName,
        requestNumber: run.requestNumber,
      });
    } catch (error) {
      this.repliesSubscribed.delete(run.id);
      throw error;
    }
  }

  /** Deletes the request's agent container once it is merged or closed. */
  async requestCompleted(requestNumber: number): Promise<void> {
    await this.deps.store.endRuns(requestNumber);
    for (const drone of await this.taggedDrones()) {
      if (drone.metadata.requestNumber !== requestNumber) continue;
      await this.deleteDrone(drone.id, requestNumber);
    }
  }

  /**
   * Deletes the request's agent container and its chats, for instance to start over on a new base
   * image; the next start makes a new one. Refused while an agent is still starting in it.
   */
  async deleteContainer(requestNumber: number): Promise<{ deleted: number }> {
    if (this.deps.store.listRuns(requestNumber).some((run) => run.status === 'starting')) {
      throw new ChangeRequestError(
        'An agent is still starting on this change request. Delete its container once it has started or failed.',
        409,
        'agent_starting',
      );
    }
    const drones = (await this.taggedDrones()).filter((drone) => drone.metadata.requestNumber === requestNumber);
    await this.deps.store.endRuns(requestNumber);
    for (const drone of drones) await this.deleteDrone(drone.id, requestNumber);
    return { deleted: drones.length };
  }

  /** Deletes one agent's chat from the request's container and drops it from the list; the others keep running. */
  async deleteRun(requestNumber: number, runId: string): Promise<void> {
    const run = this.deps.store.getRun(String(runId ?? '').trim());
    if (!run || run.requestNumber !== requestNumber) {
      throw new ChangeRequestError('Unknown change request agent run.', 404, 'agent_run_not_found');
    }
    if (run.status === 'starting') {
      throw new ChangeRequestError('This agent is still starting. Delete it once it has started or failed.', 409, 'agent_starting');
    }
    const chatRef = run.chatId ?? run.chatName;
    if (run.status !== 'ended' && run.droneId && chatRef) {
      try {
        await this.deps.localApiRequest(
          'DELETE',
          `/api/drones/${encodeURIComponent(run.droneId)}/chats/${encodeURIComponent(chatRef)}`,
        );
      } catch (error: any) {
        // Already gone with its container, or deleted by hand.
        if (Number(error?.status) !== 404) throw error;
      }
    }
    await this.deps.store.deleteRun(run.id);
  }

  /** Deletes agent containers whose request completed while the Hub was not watching. */
  async sweep(): Promise<void> {
    for (const drone of await this.taggedDrones()) {
      let open: boolean;
      try {
        const request = this.deps.changeRequests.record(drone.metadata.requestNumber);
        open = request.status === 'open' && request.id === drone.metadata.requestId;
      } catch (error) {
        if (!(error instanceof ChangeRequestError && error.statusCode === 404)) continue;
        open = false;
      }
      if (open) continue;
      await this.deps.store.endRuns(drone.metadata.requestNumber);
      await this.deleteDrone(drone.id, drone.metadata.requestNumber);
    }
  }

  /**
   * A request merged or closed while an agent was starting: its cleanup may have run before the
   * container was tagged, or the launch may have finished after it. Clean up again.
   */
  private async cleanUpIfCompleted(request: ChangeRequestRecord): Promise<void> {
    let open: boolean;
    try {
      const current = this.deps.changeRequests.record(request.number);
      open = current.status === 'open' && current.id === request.id;
    } catch (error) {
      if (!(error instanceof ChangeRequestError && error.statusCode === 404)) return;
      open = false;
    }
    if (!open) await this.requestCompleted(request.number);
  }

  async stop(): Promise<void> {
    await Promise.allSettled([...this.launches]);
  }

  private async launch(
    run: ChangeRequestAgentRun,
    definition: ChangeRequestAgentDefinition,
    request: ChangeRequestRecord,
  ): Promise<void> {
    const drone = await this.ensureDrone(request);
    await this.progress(run, { droneId: drone.id, phase: 'Fetching the branches' });
    const checkout = await this.deps.changeRequests.prepareAgentCheckout({
      requestNumber: request.number,
      droneId: drone.id,
      drone: drone.drone,
      worktreeName: worktreeName(definition.name, run.id),
    });
    await this.progress(run, { revision: checkout.revision, worktreePath: checkout.path, phase: 'Opening the chat' });

    const { chatName, created } = await this.serializedForDrone(drone.id, async () => {
      // Picking the name and creating the chat run together, so agents starting at once never pick the same name.
      const chatName = uniqueChatName(definition.name, this.deps.listChats({ droneId: drone.id }).chats);
      const created = await this.deps.createChat({
        droneId: drone.id,
        chatName,
        createEntry: () => ({
          ...this.deps.buildChatEntry({ droneEntry: drone.drone, createdAt: this.deps.now() }),
          agent: { kind: 'builtin', id: definition.agentId },
          ...(definition.model ? { model: definition.model } : {}),
          ...(definition.reasoning ? { reasoning: definition.reasoning } : {}),
          // Agents run unattended; a Codex approval prompt would stall them until someone clicked it.
          ...(definition.agentId === 'codex' ? { approvalPolicy: 'none' } : {}),
          changeRequestAgent: { requestId: request.id, requestNumber: request.number, runId: run.id },
          defaultCwd: checkout.path,
          currentWorktree: { path: checkout.path, branch: null },
        }),
      });
      return { chatName, created };
    });
    await this.deps.projectChats(drone.id);
    this.deps.notifyChatWrite?.(drone.id, chatName);
    const chatId = String(created?.chat?.id ?? '').trim() || null;
    await this.progress(run, { chatId, chatName });

    const enqueued = await this.deps.enqueuePrompt({
      droneId: drone.id,
      chatName,
      prompt: agentPrompt(definition, request, checkout),
      cwd: checkout.path,
      submissionSource: 'system',
    });
    if (enqueued?.kind !== 'enqueued') {
      throw new Error(enqueued?.error || 'The first message could not be queued.');
    }
    await this.progress(run, { status: 'running', phase: null, error: null });
  }

  /** Stops the launch once the run ended: its request completed and its container is going. */
  private async progress(
    run: ChangeRequestAgentRun,
    patch: Parameters<ChangeRequestAgentStore['updateRun']>[1],
  ): Promise<void> {
    if (!(await this.deps.store.updateStartingRun(run.id, patch))) throw new RunEnded();
  }

  private serializedForDrone<T>(droneId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.droneQueues.get(droneId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    const tail = next.catch(() => {});
    this.droneQueues.set(droneId, tail);
    void tail.then(() => {
      if (this.droneQueues.get(droneId) === tail) this.droneQueues.delete(droneId);
    });
    return next;
  }

  /** One container per request, however many agents start at once. */
  private ensureDrone(request: ChangeRequestRecord): Promise<{ id: string; drone: any }> {
    const inFlight = this.droneCreations.get(request.number);
    if (inFlight) return inFlight;
    const creation = this.findOrCreateDrone(request).finally(() => this.droneCreations.delete(request.number));
    this.droneCreations.set(request.number, creation);
    return creation;
  }

  private async findOrCreateDrone(request: ChangeRequestRecord): Promise<{ id: string; drone: any }> {
    const existing = (await this.taggedDrones()).find(
      (drone) => drone.metadata.requestId === request.id && drone.metadata.requestNumber === request.number,
    );
    if (existing) {
      try {
        return await this.waitForRealDrone(existing.id);
      } catch (error) {
        // Left broken, e.g. by a Hub that stopped while making it: replace it rather than fail every start.
        this.deps.log('warn', 'change request agent container unusable; replacing it', {
          requestNumber: request.number,
          droneId: existing.id,
          error: error instanceof Error ? error.message : String(error),
        });
        await this.deleteDrone(existing.id, request.number);
      }
    }

    const metadata: ChangeRequestAgentDroneMetadata = { requestId: request.id, requestNumber: request.number };
    const created = await this.deps.localApiRequest('POST', '/api/drones', {
      name: `cr-${request.number}-agents-${crypto.randomBytes(2).toString('hex')}`,
      runtime: 'container',
      draft: true,
      repoPath: request.repoRoot,
    });
    const droneId = String(created?.id ?? '').trim();
    if (!droneId) throw new Error('The agent container was created without a stable id.');
    const tag = this.deps.tagDrone ?? tagChangeRequestAgentDrone;
    try {
      await tag({ droneId, state: 'pending', metadata });
      this.deps.notifyDroneWrite?.();
      await this.deps.localApiRequest('POST', `/api/drones/${encodeURIComponent(droneId)}/publish`, {});
      const ready = await this.waitForRealDrone(droneId);
      await tag({ droneId, state: 'real', metadata });
      this.deps.notifyDroneWrite?.();
      return ready;
    } catch (error) {
      await this.deps
        .localApiRequest('DELETE', `/api/drones/${encodeURIComponent(droneId)}?keepVolume=0&forget=1`)
        .catch(() => {});
      throw error;
    }
  }

  private async waitForRealDrone(droneId: string): Promise<{ id: string; drone: any }> {
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const deadline = Date.now() + DRONE_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      // Provisioning takes minutes; polling the full resolver here blocked the Hub for all of it.
      const resolved = await this.deps.resolveDroneLifecycle(droneId);
      if (!resolved) throw new Error('The agent container no longer exists.');
      if (resolved.kind === 'real') {
        const full = await this.deps.resolveDrone(droneId);
        if (full?.kind !== 'real') throw new Error('The agent container no longer exists.');
        await this.deps.importDroneChats({ droneId, chats: full.drone?.chats ?? {} });
        return { id: droneId, drone: full.drone };
      }
      if (resolved.kind === 'pending' && String(resolved.pending?.phase) === 'error') {
        throw new Error(String(resolved.pending?.error || 'The agent container failed to start.'));
      }
      await sleep(500);
    }
    throw new Error('The agent container did not start in time.');
  }

  private async taggedDrones(): Promise<Array<{ id: string; metadata: ChangeRequestAgentDroneMetadata }>> {
    const drones = await this.deps.listDrones();
    return drones.flatMap(({ id, drone }) => {
      const metadata = changeRequestAgentDroneMetadata(drone);
      return metadata ? [{ id, metadata }] : [];
    });
  }

  private async deleteDrone(droneId: string, requestNumber: number): Promise<void> {
    try {
      await this.deps.localApiRequest('DELETE', `/api/drones/${encodeURIComponent(droneId)}?keepVolume=0&forget=1`);
      this.deps.log('info', 'deleted change request agent container', { requestNumber, droneId });
    } catch (error: any) {
      if (Number(error?.status) === 404) return;
      this.deps.log('warn', 'change request agent container delete failed', {
        requestNumber,
        droneId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

class RunEnded extends Error {
  constructor() {
    super('The change request agent run ended while it was starting.');
  }
}

function definitionInput(raw: unknown): ChangeRequestAgentDefinitionInput {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const name = String(input.name ?? '').trim();
  if (!name) throw new ChangeRequestError('name is required');
  if (name.length > MAX_NAME_LENGTH) throw new ChangeRequestError('name is too long');
  const initialMessage = String(input.initialMessage ?? '').trim();
  if (!initialMessage) throw new ChangeRequestError('initialMessage is required');
  if (initialMessage.length > MAX_MESSAGE_LENGTH) throw new ChangeRequestError('initialMessage is too long');
  const agentId = String(input.agentId ?? 'claude').trim();
  if (!CHANGE_REQUEST_AGENT_KINDS.some((kind) => kind.id === agentId)) {
    throw new ChangeRequestError(`unsupported agent: ${agentId}`);
  }
  const model = String(input.model ?? '').trim();
  if (model.length > MAX_MODEL_LENGTH) throw new ChangeRequestError('model is too long');
  const reasoning = String(input.reasoning ?? '').trim();
  if (reasoning.length > MAX_REASONING_LENGTH) throw new ChangeRequestError('reasoning is too long');
  return {
    name,
    initialMessage,
    agentId,
    model: model || null,
    reasoning: reasoning || null,
    // On unless turned off, so clients that don't send it keep the default.
    wakeOnReplies: input.wakeOnReplies !== false,
  };
}

/** The agent's name, numbered when it already ran in this container: "Security review", "Security review 2". */
export function uniqueChatName(base: string, existing: readonly string[]): string {
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  for (let index = 2; ; index++) {
    const candidate = `${base} ${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function worktreeName(agentName: string, runId: string): string {
  const slug = agentName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${slug || 'agent'}-${runId.slice(0, 8)}`;
}

/** The definition's message, then what the agent needs to know about the request and its checkout. */
export function agentPrompt(
  definition: Pick<ChangeRequestAgentDefinition, 'initialMessage'>,
  request: Pick<ChangeRequestRecord, 'number' | 'title' | 'source' | 'destination'>,
  checkout: ChangeRequestAgentCheckout,
): string {
  const n = request.number;
  const { branches } = checkout;
  const lines = [
    definition.initialMessage.trim(),
    '',
    '---',
    `You were started on change request CR #${n}: ${request.title}`,
    `Source: ${request.source?.branch ?? 'none (revert)'}. Destination: ${request.destination.branch}. Revision ${checkout.revision}.`,
    '',
    `Your working directory is ${checkout.path}, a worktree of your own. ` +
      (checkout.checkedOut === 'merged'
        ? `It holds ${branches.merged}: the destination with this request squashed onto it, exactly what landing would produce.`
        : `The request conflicts with its destination${checkout.conflictFiles.length ? ` (${checkout.conflictFiles.join(', ')})` : ''}, so it holds the source head, ${branches.source}.`),
    'Branches in this repository:',
    `- ${branches.destination}: the destination branch as it is now`,
    `- ${branches.source}: the source head, with the author's commits`,
    ...(branches.merged ? [`- ${branches.merged}: what landing would produce`] : []),
    '',
    `See the change with \`git diff ${branches.destination}...${branches.source}\` and its commits with \`git log ${branches.destination}..${branches.source}\`.`,
    '',
    `DroneHub tools: get_change_request, get_change_request_diff and list_change_request_comments read the request (requestNumber ${n}); comment_on_change_request posts a general, file or line comment on it.`,
  ];
  return lines.join('\n');
}
