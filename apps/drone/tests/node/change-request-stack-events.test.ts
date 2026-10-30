import assert from 'node:assert/strict';
import test from 'node:test';

import { HubOutboxDispatcher, HubOutboxRepository } from '../../src/host/hub-outbox';
import { changeRequestEventFromOutbox } from '../../src/hub/change-requests/change-request-outbox';
import { SqliteChangeRequestRepository } from '../../src/hub/change-requests/change-request-repository';
import { ResourceSubscriptionRepository } from '../../src/hub/subscriptions/resource-subscription-repository';
import { ResourceSubscriptionService } from '../../src/hub/subscriptions/resource-subscription-service';
import { DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS } from '../../src/hub/subscriptions/resource-subscription-types';
import { memoryHubDatabase } from './helpers/memory-hub-database';

const at = '2026-10-29T10:00:00.000Z';

test('stack_updated reaches subscribers of the request it changed, past the version baseline', async () => {
  const { database, close } = memoryHubDatabase();
  try {
    const changeRequests = new SqliteChangeRequestRepository(database);
    const outbox = new HubOutboxRepository(database);
    const subscriptions = new ResourceSubscriptionRepository(database);
    const request = await changeRequests.insert(
      {
        id: 'request-1',
        status: 'open',
        repositoryId: 'repo_1',
        repoRoot: '/repo',
        droneId: 'drone-a',
        droneName: 'A',
        chatId: 'author-chat',
        chatName: 'default',
        source: null,
        destination: { location: { kind: 'origin' }, branch: 'main', createFrom: null },
        destinationBranch: 'main',
        revision: 1,
        title: 'Feature',
        description: '',
        createdBy: { kind: 'chat', id: 'author-chat', label: 'drone-a/default' },
        mergedBy: null,
        mergeCommitSha: null,
        lastError: null,
        createdAt: at,
        updatedAt: at,
        mergedAt: null,
        closedAt: null,
        githubMirror: null,
      },
      {
        number: 1,
        origin: { kind: 'revert', revertsRequest: 0 },
        sourceHeadSha: 'a'.repeat(40),
        destinationBranch: 'main',
        destinationSha: 'b'.repeat(40),
        baseSha: 'b'.repeat(40),
        snapshotSha: 'c'.repeat(40),
        snapshotRef: 'refs/drone/cr/request-1/rev/1',
        sourceRef: 'refs/drone/cr/request-1/source/1',
        createdBy: { kind: 'user', id: null, label: 'User' },
        createdAt: at,
      },
    );
    const subscribe = async (chatId: string) =>
      (
        await subscriptions.upsert({
          subscriber: { chatId, droneId: 'drone-a', chatName: chatId },
          provider: 'drone-hub',
          resourceType: 'change_request',
          resourceId: String(request.number),
          resourceConfig: { requestNumber: request.number, droneId: 'drone-a', stateVersion: request.stateVersion },
          events: ['change_request.stack_updated'],
          intent: 'Answer comments.',
          maxActive: 50,
        })
      ).subscription.id;
    const authorSubscription = await subscribe('author-chat');
    const reviewerSubscription = await subscribe('reviewer-chat');
    const service = new ResourceSubscriptionService({
      repository: subscriptions,
      readChatStatus: async () => ({ idle: true, reason: 'idle', latest: null }),
      wakePromptQueue: () => {},
      resolveChangeRequest: (number) => changeRequests.getByNumber(number),
      resolveChangeRequests: (numbers) => changeRequests.getByNumbers(numbers),
      readSettings: async () => DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS,
      log: () => {},
    });
    const revision = (number: number) => ({
      number,
      origin: { kind: 'stacked_landing' as const, request: 2 },
      sourceHeadSha: 'd'.repeat(40),
      destinationBranch: 'main',
      destinationSha: 'b'.repeat(40),
      baseSha: 'b'.repeat(40),
      snapshotSha: 'e'.repeat(40),
      snapshotRef: `refs/drone/cr/request-1/rev/${number}`,
      sourceRef: `refs/drone/cr/request-1/source/${number}`,
      createdBy: { kind: 'system' as const, id: null, label: 'DroneHub' },
      createdAt: at,
    });
    await changeRequests.updateWithRevision(request.id, { revision: 2, updatedAt: at }, revision(2), {
      stack: { reason: 'parent_refreshed', otherRequest: 2 },
    });
    // An ordinary update queues no stack event.
    await changeRequests.update(request.id, { title: 'Renamed', updatedAt: at });
    const dispatcher = new HubOutboxDispatcher(outbox, async (item) => {
      const event = changeRequestEventFromOutbox(item);
      if (event) await service.publishChangeRequest(event);
    });
    await dispatcher.drainOnce();
    const deliveries = database.read(
      (connection) =>
        connection
          .prepare(
            `SELECT d.subscription_id AS subscription, e.event_type AS type, e.summary AS summary, e.provider_content_json AS content
             FROM subscription_deliveries d JOIN resource_events e ON e.id = d.event_id`,
          )
          .all() as Array<{ subscription: string; type: string; summary: string; content: string }>,
    );
    for (const subscription of [authorSubscription, reviewerSubscription]) {
      const mine = deliveries.filter((delivery) => delivery.subscription === subscription);
      assert.deepEqual(
        mine.map((delivery) => delivery.type),
        ['change_request.stack_updated'],
      );
      assert.match(mine[0]!.summary, /#2, stacked on change request #1, landed into its source branch; #1 now includes it as revision 2/);
      assert.deepEqual(JSON.parse(mine[0]!.content).stack, { reason: 'parent_refreshed', otherRequest: 2, revision: 2 });
    }
  } finally {
    close();
  }
});
