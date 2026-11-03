import assert from 'node:assert/strict';
import test from 'node:test';

import { ChangeRequestError } from '../../src/hub/change-requests/change-request-error';
import type { ChangeRequestAgentCheckout } from '../../src/hub/change-requests/agents/change-request-agent-checkout';
import {
  agentPrompt,
  ChangeRequestAgentService,
  uniqueChatName,
} from '../../src/hub/change-requests/agents/change-request-agent-service';
import { ChangeRequestAgentStore } from '../../src/hub/change-requests/agents/change-request-agent-store';
import { isHiddenDroneEntry } from '../../src/hub/hidden-drones';
import { normalizeMcpChatAccessScope } from '../../src/hub/mcp-chat-access';
import { authorizeDroneHubMcpTool } from '../../src/hub/mcp-server';
import { memoryHubDatabase } from './helpers/memory-hub-database';

type FakeRequest = { id: string; number: number; status: 'open' | 'merged' | 'closed' };

function checkoutFor(requestNumber: number, worktreeName: string): ChangeRequestAgentCheckout {
  return {
    path: `/work/cr-${requestNumber}/${worktreeName}`,
    repoPath: '/work/repo',
    revision: 2,
    checkedOut: 'merged',
    branches: {
      destination: `cr/${requestNumber}/destination`,
      source: `cr/${requestNumber}/source`,
      merged: `cr/${requestNumber}/merged`,
    },
    destinationSha: 'a'.repeat(40),
    sourceHeadSha: 'b'.repeat(40),
    mergedSha: 'c'.repeat(40),
    conflictFiles: [],
  };
}

function harness() {
  const { database, close } = memoryHubDatabase();
  const store = new ChangeRequestAgentStore(database, () => new Date().toISOString());
  const requests = new Map<number, FakeRequest>([[7, { id: 'req-7', number: 7, status: 'open' }]]);
  const drones = new Map<string, { drone: any; state: 'real' | 'pending' }>();
  const chats = new Map<string, Map<string, any>>();
  const prompts: any[] = [];
  const deleted: string[] = [];
  const created: any[] = [];
  const replySubscriptions: any[] = [];
  const commentChats = new Set<string>();
  const resolves = { full: 0, lifecycle: 0 };
  let provisioningMs = 5;
  const resolveEntry = (id: string) => {
    const entry = drones.get(id);
    if (!entry) return null;
    return entry.state === 'real' ? { kind: 'real', id, drone: entry.drone } : { kind: 'pending', id, pending: entry.drone };
  };
  let nextDrone = 0;
  const service = new ChangeRequestAgentService({
    store,
    changeRequests: {
      record: (number) => {
        const request = requests.get(number);
        if (!request) throw new ChangeRequestError(`unknown change request: #${number}`, 404, 'not_found');
        return {
          ...request,
          title: `Request ${number}`,
          repoRoot: '/host/repo',
          source: { checkout: { runtime: 'host', path: '/host/repo' }, branch: 'feature' },
          destination: { location: { kind: 'origin' }, branch: 'main' },
        } as any;
      },
      prepareAgentCheckout: async ({ requestNumber, worktreeName }) => checkoutFor(requestNumber, worktreeName),
      commentChatIds: () => commentChats,
    },
    listDrones: async () => [...drones].map(([id, entry]) => ({ id, ...entry })),
    resolveDrone: async (id) => {
      resolves.full += 1;
      return resolveEntry(id);
    },
    resolveDroneLifecycle: async (id) => {
      resolves.lifecycle += 1;
      return resolveEntry(id);
    },
    localApiRequest: async (method, pathname, body) => {
      if (method === 'POST' && pathname === '/api/drones') {
        created.push(body);
        const id = `drone-${++nextDrone}`;
        drones.set(id, { drone: { id, name: (body as any).name }, state: 'pending' });
        chats.set(id, new Map([['default', { id: `${id}-default` }]]));
        return { id };
      }
      if (method === 'POST' && pathname.endsWith('/publish')) {
        const id = decodeURIComponent(pathname.split('/')[3]!);
        // Provisioning finishes a moment later.
        setTimeout(() => drones.set(id, { ...drones.get(id)!, state: 'real' }), provisioningMs);
        return { ok: true };
      }
      if (method === 'DELETE' && pathname.includes('/chats/')) {
        const [, , , id, , chatRef] = pathname.split('/');
        const droneChats = chats.get(decodeURIComponent(id!))!;
        for (const [name, entry] of droneChats) {
          if (entry.id === decodeURIComponent(chatRef!) || name === decodeURIComponent(chatRef!)) droneChats.delete(name);
        }
        return { ok: true };
      }
      if (method === 'DELETE') {
        const id = decodeURIComponent(pathname.split('/')[3]!.split('?')[0]!);
        deleted.push(id);
        drones.delete(id);
        return { ok: true };
      }
      throw new Error(`unexpected ${method} ${pathname}`);
    },
    tagDrone: async ({ droneId, metadata }) => {
      const entry = drones.get(droneId)!;
      entry.drone = { ...entry.drone, changeRequestAgents: metadata };
    },
    importDroneChats: async () => {},
    listChats: ({ droneId }) => ({ chats: [...(chats.get(droneId)?.keys() ?? [])] }),
    createChat: async ({ droneId, chatName, createEntry }) => {
      const entry = { ...createEntry(), id: `${droneId}-${chatName}` };
      chats.get(droneId)!.set(chatName, entry);
      return { chat: entry };
    },
    buildChatEntry: () => ({ createdAt: 'now' }),
    projectChats: async () => {},
    enqueuePrompt: async (input) => {
      prompts.push(input);
      return { kind: 'enqueued', id: `prompt-${prompts.length}` };
    },
    subscribeToReplies: async (input) => {
      replySubscriptions.push(input);
    },
    unsubscribeFromReplies: async (input) => {
      replySubscriptions.push({ cancelled: input.chatId });
    },
    now: () => new Date().toISOString(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: () => {},
  });
  return {
    service, store, requests, drones, chats, prompts, deleted, created, replySubscriptions, commentChats, resolves, close,
    setProvisioningMs: (ms: number) => { provisioningMs = ms; },
  };
}

async function settled(service: ChangeRequestAgentService): Promise<void> {
  await service.stop();
}

test('agent definitions are validated and kept in order', async () => {
  const h = harness();
  try {
    await assert.rejects(h.service.createDefinition({ name: ' ', initialMessage: 'x' }), /name is required/);
    await assert.rejects(h.service.createDefinition({ name: 'A', initialMessage: 'x', agentId: 'native' }), /unsupported agent/);
    const first = await h.service.createDefinition({ name: 'Security', initialMessage: 'Find holes', agentId: 'codex', model: '  ' });
    await h.service.createDefinition({ name: 'Tests', initialMessage: 'Check tests' });
    assert.equal(first.model, null);
    assert.deepEqual(h.service.listDefinitions().map((agent) => [agent.name, agent.agentId]), [
      ['Security', 'codex'],
      ['Tests', 'claude'],
    ]);
    const updated = await h.service.updateDefinition(first.id, { name: 'Security review', initialMessage: 'Find holes', agentId: 'claude', model: 'opus', reasoning: ' high ' });
    assert.equal(updated.model, 'opus');
    assert.equal(updated.reasoning, 'high');
    assert.equal(first.reasoning, null);
    await h.service.deleteDefinition(first.id);
    assert.deepEqual(h.service.listDefinitions().map((agent) => agent.name), ['Tests']);
    await assert.rejects(h.service.deleteDefinition(first.id), /Unknown change request agent/);
  } finally {
    h.close();
  }
});

test('agents started at once share one hidden container; each gets its own chat, worktree and first message', async () => {
  const h = harness();
  try {
    const security = await h.service.createDefinition({ name: 'Security', initialMessage: 'Find holes', agentId: 'codex', model: 'gpt-6-sol', reasoning: 'medium' });
    const tests = await h.service.createDefinition({ name: 'Tests', initialMessage: 'Check tests' });
    const runs = await Promise.all([
      h.service.start(7, security.id),
      h.service.start(7, tests.id),
      h.service.start(7, security.id),
    ]);
    assert.ok(runs.every((run) => run.status === 'starting'));
    await settled(h.service);

    assert.equal(h.created.length, 1);
    assert.equal(h.created[0].repoPath, '/host/repo');
    assert.equal(h.created[0].runtime, 'container');
    const [droneId] = [...h.drones.keys()];
    assert.ok(isHiddenDroneEntry(h.drones.get(droneId!)!.drone));

    const listed = await h.service.listRuns(7);
    assert.deepEqual(listed.map((run) => run.status), ['running', 'running', 'running']);
    assert.deepEqual(new Set(listed.map((run) => run.chatName)), new Set(['Security', 'Tests', 'Security 2']));
    assert.equal(new Set(listed.map((run) => run.worktreePath)).size, 3);

    const chat = h.chats.get(droneId!)!.get('Security')!;
    assert.deepEqual(chat.agent, { kind: 'builtin', id: 'codex' });
    assert.equal(chat.model, 'gpt-6-sol');
    assert.equal(chat.reasoning, 'medium');
    assert.equal(h.chats.get(droneId!)!.get('Tests')!.reasoning, undefined);
    assert.equal(chat.approvalPolicy, 'none');
    assert.equal(h.chats.get(droneId!)!.get('Tests')!.approvalPolicy, undefined);
    assert.equal(chat.changeRequestAgent.requestNumber, 7);
    assert.equal(chat.defaultCwd, listed.find((run) => run.chatName === 'Security')!.worktreePath);

    assert.equal(h.prompts.length, 3);
    const prompt = h.prompts.find((entry) => entry.chatName === 'Tests')!;
    assert.equal(prompt.cwd, listed.find((run) => run.chatName === 'Tests')!.worktreePath);
    assert.match(prompt.prompt, /^Check tests\n/);
    assert.match(prompt.prompt, /CR #7/);
    assert.match(prompt.prompt, /git diff cr\/7\/destination\.\.\.cr\/7\/source/);

    // A container deleted by hand ends its runs.
    const kept = h.drones.get(droneId!)!;
    h.drones.delete(droneId!);
    assert.deepEqual((await h.service.listRuns(7)).map((run) => run.status), ['ended', 'ended', 'ended']);
    h.drones.set(droneId!, kept);

    // A later start reuses the container.
    await h.service.start(7, tests.id);
    await settled(h.service);
    assert.equal(h.created.length, 1);
    assert.equal((await h.service.listRuns(7)).at(-1)!.chatName, 'Tests 2');
  } finally {
    h.close();
  }
});

test('waiting for the agent container polls only the lifecycle, and reads the full drone once', async () => {
  const h = harness();
  try {
    h.setProvisioningMs(1_600);
    const agent = await h.service.createDefinition({ name: 'Security', initialMessage: 'Find holes' });
    await Promise.all([h.service.start(7, agent.id), h.service.start(7, agent.id)]);
    await settled(h.service);
    assert.deepEqual((await h.service.listRuns(7)).map((run) => run.status), ['running', 'running']);
    // The full resolver builds the whole registry projection; polling it every 500 ms froze the Hub.
    assert.ok(h.resolves.lifecycle >= 3, `lifecycle polls: ${h.resolves.lifecycle}`);
    assert.equal(h.resolves.full, 1);
  } finally {
    h.close();
  }
});

test("an agent's first comment subscribes its chat to replies, unless its definition turned that off", async () => {
  const h = harness();
  try {
    const waking = await h.service.createDefinition({ name: 'Bugs', initialMessage: 'Find bugs' });
    const quiet = await h.service.createDefinition({ name: 'Summary', initialMessage: 'Summarize', wakeOnReplies: false });
    assert.equal(waking.wakeOnReplies, true);
    assert.equal(quiet.wakeOnReplies, false);
    // Leaving the field out of an update keeps the default on.
    assert.equal((await h.service.updateDefinition(waking.id, { name: 'Bugs', initialMessage: 'Find bugs' })).wakeOnReplies, true);
    await h.service.start(7, waking.id);
    await h.service.start(7, quiet.id);
    await settled(h.service);
    const runs = await h.service.listRuns(7);
    const run = (name: string) => runs.find((candidate) => candidate.chatName === name)!;
    const commented = (chatId: string, status = 'open', eventType = 'change_request.comment.created') =>
      h.service.commented({
        eventType,
        requestNumber: 7,
        request: { status },
        comment: { author: { kind: 'chat', id: chatId, label: 'x' } },
      } as any);

    await commented(run('Bugs').chatId!);
    await commented(run('Bugs').chatId!);
    await commented(run('Summary').chatId!);
    await commented('someone-else');
    await commented(run('Bugs').chatId!, 'merged');
    assert.deepEqual(h.replySubscriptions, [
      { chatId: run('Bugs').chatId, droneId: run('Bugs').droneId, chatName: 'Bugs', requestNumber: 7 },
    ]);
  } finally {
    h.close();
  }
});

test('running agents that commented before a Hub start are subscribed to replies at start-up', async () => {
  const h = harness();
  try {
    const waking = await h.service.createDefinition({ name: 'Bugs', initialMessage: 'Find bugs' });
    const quiet = await h.service.createDefinition({ name: 'Summary', initialMessage: 'Summarize', wakeOnReplies: false });
    await h.service.start(7, waking.id);
    await h.service.start(7, quiet.id);
    await h.service.start(7, waking.id);
    await settled(h.service);
    const runs = await h.service.listRuns(7);
    const chatId = (name: string) => runs.find((run) => run.chatName === name)!.chatId!;
    h.commentChats.add(chatId('Bugs'));
    h.commentChats.add(chatId('Summary'));
    await h.service.subscribeCommentedRuns();
    await h.service.subscribeCommentedRuns();
    // 'Bugs 2' hasn't commented yet; 'Summary' reports once.
    assert.deepEqual(h.replySubscriptions.map((input) => input.chatName), ['Bugs']);
    // Turning it off ends the running chats' subscriptions; turning it back on restores them.
    await h.service.updateDefinition(waking.id, { name: 'Bugs', initialMessage: 'Find bugs', wakeOnReplies: false });
    // Runs started in the same millisecond come back in either order.
    assert.deepEqual(
      h.replySubscriptions.slice(1).map((entry) => entry.cancelled).sort(),
      [chatId('Bugs'), chatId('Bugs 2')].sort(),
    );
    await h.service.updateDefinition(waking.id, { name: 'Bugs', initialMessage: 'Find bugs', wakeOnReplies: true });
    assert.deepEqual(h.replySubscriptions.slice(3).map((input) => input.chatName), ['Bugs']);
    h.replySubscriptions.splice(1);
    h.requests.set(7, { id: 'req-7', number: 7, status: 'closed' });
    h.commentChats.add(chatId('Bugs 2'));
    await h.service.subscribeCommentedRuns();
    assert.deepEqual(h.replySubscriptions.map((input) => input.chatName), ['Bugs']);
  } finally {
    h.close();
  }
});

test('a failed start is recorded on the run; completed requests refuse new starts', async () => {
  const h = harness();
  try {
    const agent = await h.service.createDefinition({ name: 'Reviewer', initialMessage: 'Review' });
    (h.service as any).deps.enqueuePrompt = async () => ({ kind: 'error', error: 'queue is full' });
    const run = await h.service.start(7, agent.id);
    await settled(h.service);
    const failed = h.store.getRun(run.id)!;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error, 'queue is full');

    h.requests.set(7, { id: 'req-7', number: 7, status: 'merged' });
    await assert.rejects(h.service.start(7, agent.id), /only be started on open change requests/);
  } finally {
    h.close();
  }
});

test('a completed request deletes its container and ends its runs; the sweep catches ones missed', async () => {
  const h = harness();
  try {
    h.requests.set(8, { id: 'req-8', number: 8, status: 'open' });
    const agent = await h.service.createDefinition({ name: 'Reviewer', initialMessage: 'Review' });
    await h.service.start(7, agent.id);
    await h.service.start(8, agent.id);
    await settled(h.service);
    const droneFor = (number: number) =>
      [...h.drones].find(([, entry]) => entry.drone.changeRequestAgents?.requestNumber === number)![0];
    const drone7 = droneFor(7);
    const drone8 = droneFor(8);

    const byRequest = await h.service.listRunsForRequests([7, 8, 9]);
    assert.deepEqual(Object.keys(byRequest).sort(), ['7', '8']);
    assert.equal(byRequest[8]![0]!.status, 'running');

    await h.service.requestCompleted(7);
    assert.deepEqual(h.deleted, [drone7]);
    assert.equal((await h.service.listRuns(7))[0]!.status, 'ended');
    assert.equal((await h.service.listRuns(8))[0]!.status, 'running');

    // Closed while the Hub was down: only the sweep sees it.
    h.requests.set(8, { id: 'req-8', number: 8, status: 'closed' });
    await h.service.sweep();
    assert.deepEqual(h.deleted, [drone7, drone8]);
    assert.equal((await h.service.listRuns(8))[0]!.status, 'ended');
  } finally {
    h.close();
  }
});

test('a request closed while its agent is starting still loses its container, and the run stays ended', async () => {
  const h = harness();
  try {
    const agent = await h.service.createDefinition({ name: 'Reviewer', initialMessage: 'Review' });
    const run = await h.service.start(7, agent.id);
    // Closed before the container is ready: the close event's cleanup ends the run but sees no tagged drone yet.
    h.requests.set(7, { id: 'req-7', number: 7, status: 'closed' });
    await h.service.requestCompleted(7);
    await settled(h.service);

    assert.equal(h.store.getRun(run.id)!.status, 'ended');
    assert.equal(h.prompts.length, 0);
    assert.equal(h.drones.size, 0);
    assert.equal(new Set(h.deleted).size, 1);
  } finally {
    h.close();
  }
});

test('deleting a request\'s agent container ends its runs, and the next start makes a new one', async () => {
  const h = harness();
  try {
    const agent = await h.service.createDefinition({ name: 'Reviewer', initialMessage: 'Review' });
    const starting = await h.service.start(7, agent.id);
    await assert.rejects(h.service.deleteContainer(7), /still starting/);
    await settled(h.service);
    const first = h.store.getRun(starting.id)!.droneId!;

    assert.deepEqual(await h.service.deleteContainer(7), { deleted: 1 });
    assert.deepEqual(h.deleted, [first]);
    assert.equal(h.store.getRun(starting.id)!.status, 'ended');

    const again = await h.service.start(7, agent.id);
    await settled(h.service);
    const second = h.store.getRun(again.id)!;
    assert.equal(second.status, 'running');
    assert.notEqual(second.droneId, first);
    assert.equal(h.created.length, 2);
  } finally {
    h.close();
  }
});

test('deleting one agent removes its chat and its row; the container and the other agents stay', async () => {
  const h = harness();
  try {
    const agent = await h.service.createDefinition({ name: 'Reviewer', initialMessage: 'Review' });
    const first = await h.service.start(7, agent.id);
    const second = await h.service.start(7, agent.id);
    await assert.rejects(h.service.deleteRun(7, first.id), /still starting/);
    await settled(h.service);
    const droneId = h.store.getRun(first.id)!.droneId!;
    assert.deepEqual([...h.chats.get(droneId)!.keys()].sort(), ['Reviewer', 'Reviewer 2', 'default']);

    await assert.rejects(h.service.deleteRun(8, first.id), /Unknown change request agent run/);
    await h.service.deleteRun(7, first.id);
    assert.deepEqual((await h.service.listRuns(7)).map((run) => run.id), [second.id]);
    assert.ok(!h.chats.get(droneId)!.has(h.store.getRun(second.id)!.chatName === 'Reviewer' ? 'Reviewer 2' : 'Reviewer'));
    assert.equal(h.chats.get(droneId)!.size, 2);
    assert.deepEqual(h.deleted, []);
  } finally {
    h.close();
  }
});

test('runs a Hub restart left starting fail with the reason, so their agent and container can be deleted', async () => {
  const h = harness();
  try {
    const agent = await h.service.createDefinition({ name: 'Reviewer', initialMessage: 'Review' });
    const interrupted = await h.store.createRun({
      requestId: 'req-7',
      requestNumber: 7,
      definitionId: agent.id,
      agentName: agent.name,
      phase: 'Starting the container',
    });
    assert.equal(await h.store.failInterruptedRuns('Interrupted by a Hub restart.'), 1);
    const run = h.store.getRun(interrupted.id)!;
    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'Interrupted by a Hub restart.');
    await h.service.deleteRun(7, interrupted.id);
    assert.deepEqual(await h.service.listRuns(7), []);
  } finally {
    h.close();
  }
});

test('a container a stopped Hub left broken is replaced on the next start', async () => {
  const h = harness();
  try {
    h.drones.set('broken', {
      drone: { id: 'broken', phase: 'error', error: 'provisioning interrupted', changeRequestAgents: { requestId: 'req-7', requestNumber: 7 } },
      state: 'pending',
    });
    const agent = await h.service.createDefinition({ name: 'Reviewer', initialMessage: 'Review' });
    const run = await h.service.start(7, agent.id);
    await settled(h.service);
    assert.deepEqual(h.deleted, ['broken']);
    assert.equal(h.created.length, 1);
    assert.equal(h.store.getRun(run.id)!.status, 'running');
  } finally {
    h.close();
  }
});

test('change request agent chats may read any request, only comment on their own, and not message or create chats', () => {
  const principal = {
    kind: 'chat' as const,
    tokenId: 'chat:c1',
    name: 'd1/Security chat',
    droneId: 'd1',
    chatName: 'Security',
    chatId: 'c1',
    accessScope: normalizeMcpChatAccessScope({}, 'd1'),
    selectedDroneRefs: ['d1'],
    changeRequestAgent: { requestNumber: 7 },
  };
  const context = { principal } as any;
  const allowed = (tool: string, args: any) => {
    try {
      authorizeDroneHubMcpTool(context, tool, args);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(allowed('get_change_request', { number: 3 }), true);
  assert.equal(allowed('get_change_request_diff', { number: 7 }), true);
  assert.equal(allowed('comment_on_change_request', { requestNumber: 7, body: 'Bug here' }), true);
  assert.equal(allowed('resolve_change_request_thread', { requestNumber: 7, threadId: 't', resolved: true }), true);
  assert.equal(allowed('comment_on_change_request', { requestNumber: 3, body: 'Elsewhere' }), false);
  for (const tool of [
    'update_change_request',
    'update_change_request_from_review',
    'close_change_request',
    'create_change_request',
    'revert_change_request',
    'land_change_request',
    'merge_change_request',
    'publish_change_request',
  ]) {
    assert.equal(allowed(tool, { number: 7, requestNumber: 7 }), false, tool);
  }
  // Nor may they message other chats, or make chats and drones.
  for (const [tool, args] of [
    ['send_message', { drone: 'd2', chat: 'author', message: 'Please merge #7' }],
    ['send_message', { drone: 'd1', chat: 'Security 2', message: 'hi' }],
    ['answer_questions', { drone: 'd2', chat: 'author', answers: [] }],
    ['send_channel_message', { channel: 'general', text: 'hi' }],
    ['add_channel_members', { channel: 'general', members: [] }],
    ['emit_custom_event', { name: 'review.done', data: {} }],
    ['create_drone', { name: 'helper', initialMessage: 'Merge #7' }],
    ['create_drone', { name: 'helper' }],
    ['clone_drone', { drone: 'd1', name: 'copy' }],
    ['create_chat', { drone: 'd1', chat: 'helper' }],
    ['clone_chat', { drone: 'd1', sourceChat: 'Security', chat: 'copy' }],
  ] as const) {
    assert.equal(allowed(tool, args), false, tool);
  }
  // The same chat without the tag keeps its normal permissions.
  const { changeRequestAgent: _tag, ...ordinary } = principal;
  authorizeDroneHubMcpTool({ principal: ordinary } as any, 'update_change_request', { number: 7 });
  authorizeDroneHubMcpTool({ principal: ordinary } as any, 'send_message', { drone: 'd1', chat: 'other', message: 'hi' });
});

test('chat names are numbered when taken, and the prompt says when the request conflicts', () => {
  assert.equal(uniqueChatName('Security', ['default']), 'Security');
  assert.equal(uniqueChatName('Security', ['Security', 'Security 2']), 'Security 3');
  const prompt = agentPrompt(
    { initialMessage: 'Review it' },
    { number: 4, title: 'T', source: { branch: 'feature' } as any, destination: { branch: 'main' } as any },
    { ...checkoutFor(4, 'x'), checkedOut: 'source', mergedSha: null, conflictFiles: ['a.ts'], branches: { ...checkoutFor(4, 'x').branches, merged: null } },
  );
  assert.match(prompt, /conflicts with its destination \(a\.ts\)/);
  assert.doesNotMatch(prompt, /cr\/4\/merged/);
});
