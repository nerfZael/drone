import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getHubDatabase, closeHubDatabase } from '../../src/host/hub-database';
import { getPromptQueueRepository } from '../../src/host/prompt-queue-repository';
import { createInProcessDroneHubMcpClient } from '../../src/hub/assistant/in-process-drone-hub-mcp';
import { HubRouter } from '../../src/hub/hub-router';
import { normalizeMcpChatAccessScope } from '../../src/hub/mcp-chat-access';
import { registerResourceSubscriptionRoutes } from '../../src/hub/routes/resource-subscription-routes';
import { createResourceSubscriptionDeliveryAuthorizer } from '../../src/hub/subscriptions/create-resource-subscription-delivery-authorizer';
import { ResourceSubscriptionRepository } from '../../src/hub/subscriptions/resource-subscription-repository';
import { ResourceSubscriptionService } from '../../src/hub/subscriptions/resource-subscription-service';
import { DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS } from '../../src/hub/subscriptions/resource-subscription-types';
import type { WorkspaceSubscriptionLocation } from '../../src/hub/subscriptions/workspace-file-subscription';
import type { WorkspaceFileWatchListener } from '../../src/workspace-file-watch';

test('MCP workspace subscriptions watch the workspace, filter paths, and take a settle time', async () => {
  const previous = {
    data: process.env.DRONE_DATA_DIR,
    url: process.env.DRONE_HUB_BASE_URL,
    token: process.env.DRONE_TOKEN,
    fetch: globalThis.fetch,
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-subscriptions-'));
  process.env.DRONE_DATA_DIR = directory;
  process.env.DRONE_HUB_BASE_URL = 'http://workspace-subscriptions.test';
  process.env.DRONE_TOKEN = 'test-token';
  const subscriber = { chatId: 'chat-a', droneId: 'drone-a', chatName: 'default' };
  const notes: WorkspaceSubscriptionLocation = { id: 'host:notes', name: 'Notes', runtime: 'host', root: '/work/notes' };
  let readable = true;
  const watches: Array<{ location: WorkspaceSubscriptionLocation; listener: WorkspaceFileWatchListener; stopped: boolean }> = [];
  let client: Awaited<ReturnType<typeof createInProcessDroneHubMcpClient>> | undefined;
  let service: ResourceSubscriptionService | undefined;
  try {
    const database = getHubDatabase()!;
    const repository = new ResourceSubscriptionRepository(database);
    const queue = getPromptQueueRepository()!;
    database.read((db) => {
      db.exec('CREATE TABLE canonical_chats (drone_id TEXT, chat_name TEXT, metadata_json TEXT)');
      db.prepare('INSERT INTO canonical_chats VALUES (?, ?, ?)').run(
        subscriber.droneId,
        subscriber.chatName,
        JSON.stringify({ id: subscriber.chatId }),
      );
    });
    const scope = normalizeMcpChatAccessScope({ readMode: 'selected', droneIds: [] }, subscriber.droneId);
    const settings = { ...DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS, batchWindowMs: 0 };
    service = new ResourceSubscriptionService({
      repository,
      readChatStatus: async () => {
        throw new Error('workspace subscriptions should not poll chats');
      },
      readSettings: async () => settings,
      authorizeDelivery: createResourceSubscriptionDeliveryAuthorizer({
        resolveChatResource: (id) => repository.resolveChatResource(id),
        canReadWorkspace: async () => readable,
        loadRegistry: async () => ({}),
      }),
      resolveWorkspace: async (chat, ref) => {
        assert.equal(chat.chatId, subscriber.chatId);
        if (ref !== 'Notes' && ref !== notes.id) throw new Error(`This chat cannot read a workspace "${ref}".`);
        return notes;
      },
      watchWorkspace: (location, listener) => {
        const watch = { location, listener, stopped: false };
        watches.push(watch);
        return () => {
          watch.stopped = true;
        };
      },
      wakePromptQueue: () => {},
      log: () => {},
    });
    const router = new HubRouter(
      (res, status, body) => {
        (res as any).response = Response.json(body, { status });
      },
      async (req) => JSON.parse((req as any).body ?? '{}'),
    );
    registerResourceSubscriptionRoutes(router, service);
    globalThis.fetch = (async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
      const response: any = {};
      const matched = await router.handle({ method: init?.method ?? 'GET', body: init?.body } as any, response, url);
      assert.ok(matched, `unexpected route ${url.pathname}`);
      return response.response;
    }) as typeof fetch;
    client = await createInProcessDroneHubMcpClient({
      correlationId: subscriber.chatId,
      allowedDroneRefs: [],
      allowedWriteDroneRefs: [],
      allowedDroneIds: [],
      principal: {
        kind: 'chat',
        tokenId: subscriber.chatId,
        name: subscriber.chatId,
        ...subscriber,
        accessScope: scope,
        selectedDroneRefs: scope.droneIds,
      },
    });
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client!.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      return result.structuredContent as any;
    };

    const denied = await client.callTool({
      name: 'subscribe_to_resource_events',
      arguments: { provider: 'drone-hub', resourceType: 'workspace', resourceId: 'Secrets', events: ['workspace.files_changed'] },
    });
    assert.equal(denied.isError, true);

    const subscribed = await call('subscribe_to_resource_events', {
      provider: 'drone-hub',
      resourceType: 'workspace',
      resourceId: 'Notes',
      events: ['workspace.files_changed'],
      intent: 'Review edited plans.',
      paths: ['plans/**'],
      settleSeconds: 30,
    });
    assert.equal(subscribed.subscription.resourceId, notes.id);
    assert.equal(subscribed.subscription.resourceLabel, 'Notes');
    assert.equal(subscribed.subscription.settleSeconds, 30);
    assert.deepEqual(subscribed.subscription.resourceConfig.paths, ['plans/**']);

    await service.tick();
    assert.equal(watches.length, 1);
    assert.equal(watches[0]!.location.root, '/work/notes');
    watches[0]!.listener.onChanges([{ path: 'README.md' }], 0);
    watches[0]!.listener.onChanges([{ path: 'plans/q4.md' }, { path: 'scratch.txt', removed: true }], 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Held for the settle time.
    await service.tick();
    assert.equal(queue.listPending(subscriber).length, 0);

    const updated = await call('update_resource_subscription', {
      subscriptionId: subscribed.subscription.id,
      settleSeconds: null,
    });
    assert.equal(updated.subscription.settleSeconds, null);
    await service.tick();
    const prompts = queue.listPending(subscriber);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!.prompt, /Review edited plans\./);
    assert.match(prompts[0]!.prompt, /plans\/q4\.md/);
    // Paths outside the subscription's patterns are left out, even from an event that also changed a matching one.
    assert.doesNotMatch(prompts[0]!.prompt, /scratch\.txt|README\.md/);

    watches[0]!.listener.onLive(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match(repository.get(subscribed.subscription.id)!.lastError ?? '', /Not watching this workspace/);
    // Subscribing again resets the error, but the workspace is still not watched, so the next tick says so again.
    await call('subscribe_to_resource_events', {
      provider: 'drone-hub',
      resourceType: 'workspace',
      resourceId: 'Notes',
      events: ['workspace.files_changed'],
      intent: 'Review edited plans.',
      paths: ['plans/**'],
    });
    assert.equal(repository.get(subscribed.subscription.id)!.lastError, null);
    await service.tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match(repository.get(subscribed.subscription.id)!.lastError ?? '', /Not watching this workspace/);
    watches[0]!.listener.onLive(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(repository.get(subscribed.subscription.id)!.lastError, null);

    // A chat that lost the workspace no longer hears about it.
    readable = false;
    watches[0]!.listener.onChanges([{ path: 'plans/q1.md' }], 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await service.tick();
    assert.equal(queue.listPending(subscriber).length, 1);
    assert.doesNotMatch(queue.listPending(subscriber)[0]!.prompt, /q1\.md/);

    await call('cancel_resource_subscription', { subscriptionId: subscribed.subscription.id });
    await service.tick();
    assert.equal(watches[0]!.stopped, true);
  } finally {
    await client?.close();
    await service?.stop();
    globalThis.fetch = previous.fetch;
    await closeHubDatabase();
    for (const [name, value] of [
      ['DRONE_DATA_DIR', previous.data],
      ['DRONE_HUB_BASE_URL', previous.url],
      ['DRONE_TOKEN', previous.token],
    ]) {
      if (value === undefined) delete process.env[name!];
      else process.env[name!] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
