import assert from 'node:assert/strict';
import test from 'node:test';

import { HubOutboxDispatcher, HubOutboxRepository } from '../../src/host/hub-outbox';
import { changeRequestEventFromOutbox } from '../../src/hub/change-requests/change-request-outbox';
import { SqliteChangeRequestRepository } from '../../src/hub/change-requests/change-request-repository';
import { ResourceSubscriptionRepository } from '../../src/hub/subscriptions/resource-subscription-repository';
import { ResourceSubscriptionService } from '../../src/hub/subscriptions/resource-subscription-service';
import { DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS } from '../../src/hub/subscriptions/resource-subscription-types';
import { memoryHubDatabase } from './helpers/memory-hub-database';

const at = '2026-08-12T10:00:00.000Z';

function requestInput() {
  return {
    id: 'request-internal-id',
    status: 'open' as const,
    repositoryId: 'repo_1',
    repoRoot: '/repo',
    droneId: 'drone-b',
    droneName: 'Review worker',
    chatId: 'chat-b',
    chatName: 'default',
    source: {
      checkout: { runtime: 'container' as const, droneId: 'drone-b', path: '/work/repo' },
      branch: 'feature',
    },
    destination: { location: { kind: 'origin' as const }, branch: 'main', createFrom: null },
    destinationBranch: 'main',
    revision: 1,
    title: 'Initial title',
    description: '',
    createdBy: { kind: 'user' as const, id: null, label: 'User' },
    mergedBy: null,
    mergeCommitSha: null,
    lastError: null,
    createdAt: at,
    updatedAt: at,
    mergedAt: null,
    closedAt: null,
    githubMirror: null,
  };
}

function revisionInput() {
  return {
    number: 1,
    origin: { kind: 'revert' as const, revertsRequest: 0 },
    sourceHeadSha: 'source-sha',
    destinationBranch: 'main',
    destinationSha: 'destination-sha',
    baseSha: 'base-sha',
    snapshotSha: 'snapshot-sha',
    snapshotRef: 'refs/drone/cr/request-internal-id/rev/1',
    sourceRef: 'refs/drone/cr/request-internal-id/source/1',
    createdBy: { kind: 'user' as const, id: null, label: 'User' },
    createdAt: at,
  };
}

test('stores state-versioned change request events in the shared outbox', async () => {
  const { database, close } = memoryHubDatabase();
  try {
    const repository = new SqliteChangeRequestRepository(database);
    const outbox = new HubOutboxRepository(database);
    const created = await repository.insert(requestInput(), revisionInput());
    const updated = await repository.update(created.id, {
      title: 'Updated title',
      updatedAt: '2026-08-12T10:01:00.000Z',
    });
    const emitted = await repository.emitEvent(
      created.id,
      'change_request.updated',
      '2026-08-12T10:02:00.000Z',
    );

    assert.equal(created.stateVersion, 1);
    assert.equal(updated.stateVersion, 2);
    assert.equal(emitted.stateVersion, 3);
    assert.deepEqual(repository.getByNumbers([created.number, 999]).get(created.number), emitted);
    assert.deepEqual(
      outbox
        .list({ status: 'pending' })
        .map((item) => [
          item.topic,
          item.eventType,
          item.aggregateId,
          (item.payload as any).stateVersion,
        ]),
      [
        ['change-request.events', 'change_request.created', '1', 1],
        ['change-request.events', 'change_request.updated', '1', 2],
        ['change-request.events', 'change_request.updated', '1', 3],
      ],
    );
  } finally {
    close();
  }
});

test('uses shared outbox retry semantics for change request delivery', async () => {
  const { database, close } = memoryHubDatabase();
  try {
    const repository = new SqliteChangeRequestRepository(database);
    const outbox = new HubOutboxRepository(database);
    await repository.insert(requestInput(), revisionInput());

    const failing = new HubOutboxDispatcher(
      outbox,
      async () => {
        throw new Error('temporarily unavailable');
      },
      'failed-consumer',
    );
    assert.deepEqual(await failing.drainOnce({ now: at }), {
      claimed: 1,
      delivered: 0,
      failed: 1,
      deadLettered: 0,
    });

    const delivered: string[] = [];
    const recovering = new HubOutboxDispatcher(
      outbox,
      (item) => {
        const event = changeRequestEventFromOutbox(item);
        if (event) delivered.push(event.eventType);
      },
      'recovering-consumer',
    );
    await recovering.drainOnce({ now: '2026-08-12T10:00:02.000Z' });
    assert.deepEqual(delivered, ['change_request.created']);
    assert.equal(outbox.list({ status: 'delivered' }).length, 1);
  } finally {
    close();
  }
});

test('fans shared outbox events into resource subscriptions without polling', async () => {
  const { database, close } = memoryHubDatabase();
  try {
    const changeRequests = new SqliteChangeRequestRepository(database);
    const outbox = new HubOutboxRepository(database);
    const subscriptions = new ResourceSubscriptionRepository(database);
    const request = await changeRequests.insert(requestInput(), revisionInput());
    await subscriptions.upsert({
      subscriber: { chatId: 'subscriber-chat', droneId: 'drone-a', chatName: 'default' },
      provider: 'drone-hub',
      resourceType: 'change_request',
      resourceId: String(request.number),
      resourceConfig: {
        requestNumber: request.number,
        droneId: request.droneId,
        stateVersion: request.stateVersion,
      },
      events: ['change_request.updated'],
      intent: 'Continue the review.',
      maxActive: 50,
    });
    const subscriptionService = new ResourceSubscriptionService({
      repository: subscriptions,
      readChatStatus: async () => ({ idle: true, reason: 'idle', latest: null }),
      wakePromptQueue: () => {},
      resolveChangeRequest: (number) => changeRequests.getByNumber(number),
      resolveChangeRequests: (numbers) => changeRequests.getByNumbers(numbers),
      readSettings: async () => DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS,
      log: () => {},
    });
    const emitted = await changeRequests.update(request.id, {
      title: 'Updated title',
      updatedAt: '2026-08-12T10:01:00.000Z',
    });
    const dispatcher = new HubOutboxDispatcher(outbox, async (item) => {
      const event = changeRequestEventFromOutbox(item);
      if (!event) return;
      await subscriptionService.publishChangeRequest({
        ...event,
        request: {
          ...event.request,
          stale: true,
          conflicted: false,
          destinationExists: true,
          destinationSha: 'destination-sha',
          conflictFiles: [],
          lineStats: { files: 2, additions: 3, modifications: 1, deletions: 1, total: 5 },
        },
      });
    });
    await dispatcher.drainOnce();

    const batch = await subscriptions.claimBatch(
      { ...DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS, batchWindowMs: 0 },
      new Date(Date.now() + 1_000),
    );
    assert.equal(batch?.items.length, 1);
    assert.equal(batch?.items[0]?.event.providerContent.title, 'Updated title');
    assert.equal(batch?.items[0]?.event.providerContent.stateVersion, emitted.stateVersion);
    assert.equal(batch?.items[0]?.event.providerContent.stale, true);
    assert.deepEqual(batch?.items[0]?.event.providerContent.lineStats, {
      files: 2,
      additions: 3,
      modifications: 1,
      deletions: 1,
      total: 5,
    });
  } finally {
    close();
  }
});
