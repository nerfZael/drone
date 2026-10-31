import assert from 'node:assert/strict';
import test from 'node:test';
import { ResourceSubscriptionRepository } from '../../src/hub/subscriptions/resource-subscription-repository';
import {
  ResourceSubscriptionService,
  type SessionSubscriptionDelivery,
} from '../../src/hub/subscriptions/resource-subscription-service';
import { DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS } from '../../src/hub/subscriptions/resource-subscription-types';
import type { WorkspaceSubscriptionLocation } from '../../src/hub/subscriptions/workspace-file-subscription';
import type { WorkspaceFileWatchListener } from '../../src/workspace-file-watch';
import { memoryHubDatabase } from './helpers/memory-hub-database';

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test('a Companion session watches its own workspaces, not a chat catalog, and stops hearing about one it lost', async () => {
  const { database, close } = memoryHubDatabase();
  const home: WorkspaceSubscriptionLocation = { id: 'companion-home', name: 'Companion home', runtime: 'host', root: '/data/companion/home' };
  const watches: Array<{ location: WorkspaceSubscriptionLocation; listener: WorkspaceFileWatchListener; stopped: boolean }> = [];
  const deliveries: SessionSubscriptionDelivery[] = [];
  let readable = true;
  const service = new ResourceSubscriptionService({
    repository: new ResourceSubscriptionRepository(database),
    readChatStatus: async () => ({ idle: true, reason: 'idle', latest: null }),
    readSettings: async () => ({ ...DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS, batchWindowMs: 0 }),
    // A Companion session is no chat: the chat resolver must not be asked.
    resolveWorkspace: async () => {
      throw new Error('This chat cannot read a workspace');
    },
    watchWorkspace: (location, listener) => {
      const watch = { location, listener, stopped: false };
      watches.push(watch);
      return () => {
        watch.stopped = true;
      };
    },
    wakePromptQueue: () => {
      throw new Error('Companion must not enqueue a drone prompt');
    },
    log: () => {},
  });
  const subscriber = { chatId: 'companion:run-1', droneId: 'companion', chatName: 'run-1' };
  const release = service.registerSessionSubscriber({
    subscriber,
    readDroneIds: async () => [],
    resolveWorkspace: async (ref) => {
      if (!readable || (ref !== 'Companion home' && ref !== home.id)) throw new Error(`Companion cannot read a workspace "${ref}".`);
      return home;
    },
    deliver: async (delivery) => {
      deliveries.push(delivery);
    },
  });
  const other = { chatId: 'companion:run-2', droneId: 'companion', chatName: 'run-2' };
  const releaseOther = service.registerSessionSubscriber({ subscriber: other, readDroneIds: async () => [], deliver: async () => {} });
  try {
    const subscribe = (who: typeof subscriber, resourceId: string) =>
      service.subscribe({
        subscriber: who,
        provider: 'drone-hub',
        resourceType: 'workspace',
        resourceId,
        events: ['workspace.files_changed'],
        intent: 'Read new thoughts.',
        paths: ['notes/**'],
      });
    await assert.rejects(subscribe(subscriber, 'Secrets'), /Companion cannot read a workspace "Secrets"/);
    // A session that cannot name its workspaces cannot watch any.
    await assert.rejects(subscribe(other, 'Companion home'), /cannot watch workspace files/);

    const { subscription } = await subscribe(subscriber, 'Companion home');
    assert.equal(subscription.resourceId, home.id);
    await service.tick();
    assert.equal(watches.length, 1);
    assert.equal(watches[0]!.location.root, home.root);

    watches[0]!.listener.onChanges([{ path: 'notes/thoughts.md' }, { path: 'uploads/photo.png' }], 0);
    await settle();
    await service.tick();
    await settle();
    assert.equal(deliveries.length, 1);
    assert.match(deliveries[0]!.prompt, /notes\/thoughts\.md/);
    assert.doesNotMatch(deliveries[0]!.prompt, /photo\.png/);

    // The user took the workspace away: the change is not delivered.
    readable = false;
    watches[0]!.listener.onChanges([{ path: 'notes/later.md' }], 0);
    await settle();
    await service.tick();
    await settle();
    assert.equal(deliveries.length, 1);

    await release();
    await service.tick();
    assert.equal(watches[0]!.stopped, true);
  } finally {
    await release();
    await releaseOther();
    await service.stop();
    close();
  }
});
