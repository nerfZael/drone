import assert from 'node:assert/strict';
import test from 'node:test';

import { HubOutboxDispatcher, HubOutboxRepository } from '../../src/host/hub-outbox';
import { mapLineRange, parseHunks } from '../../src/hub/change-requests/change-request-comments';
import { changeRequestEventFromOutbox } from '../../src/hub/change-requests/change-request-outbox';
import { SqliteChangeRequestRepository } from '../../src/hub/change-requests/change-request-repository';
import { ResourceSubscriptionRepository } from '../../src/hub/subscriptions/resource-subscription-repository';
import { ResourceSubscriptionService } from '../../src/hub/subscriptions/resource-subscription-service';
import { DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS } from '../../src/hub/subscriptions/resource-subscription-types';
import { memoryHubDatabase } from './helpers/memory-hub-database';

const at = '2026-10-29T10:00:00.000Z';

test('line ranges move with unchanged lines and go outdated when touched', () => {
  const hunks = (diff: string) => parseHunks(diff);
  // Two lines inserted after line 2: lines 5-6 move to 7-8.
  assert.deepEqual(mapLineRange(hunks('@@ -2,0 +3,2 @@\n'), 5, 6), { startLine: 7, endLine: 8 });
  // Line 1 deleted: lines 5-6 move up.
  assert.deepEqual(mapLineRange(hunks('@@ -1 +0,0 @@\n'), 5, 6), { startLine: 4, endLine: 5 });
  // A change after the range doesn't move it.
  assert.deepEqual(mapLineRange(hunks('@@ -10 +10 @@\n'), 5, 6), { startLine: 5, endLine: 6 });
  // A change inside the range makes it outdated.
  assert.equal(mapLineRange(hunks('@@ -6 +6 @@\n'), 5, 6), null);
  // An insertion between the range's lines makes it outdated; at its edges it doesn't.
  assert.equal(mapLineRange(hunks('@@ -5,0 +6 @@\n'), 5, 6), null);
  assert.deepEqual(mapLineRange(hunks('@@ -6,0 +7 @@\n'), 5, 6), { startLine: 5, endLine: 6 });
  assert.deepEqual(mapLineRange(hunks('@@ -4,0 +5,3 @@\n'), 5, 6), { startLine: 8, endLine: 9 });
  // Several hunks before the range add up.
  assert.deepEqual(mapLineRange(hunks('@@ -1,0 +2 @@\n@@ -3,2 +4 @@\n'), 10, 10), { startLine: 10, endLine: 10 });
});

test('comment events reach subscribers but never their author, and ignore the version baseline', async () => {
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
          events: ['change_request.comment.created'],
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
    const comment = (id: string, chatId: string, threadId = id) => ({
      id,
      requestId: request.id,
      threadId,
      replyTo: threadId === id ? null : threadId,
      body: `comment ${id}`,
      author: { kind: 'chat' as const, id: chatId, label: chatId },
      createdAt: at,
      editedAt: null,
      deleted: false,
    });
    await changeRequests.insertComment({
      thread: { threadId: 'c1', requestId: request.id, revision: 1, anchor: { kind: 'request' }, createdAt: at },
      comment: comment('c1', 'reviewer-chat'),
    });
    await changeRequests.insertComment({ thread: null, comment: comment('c2', 'author-chat', 'c1') });
    assert.equal(changeRequests.get(request.id)!.stateVersion, request.stateVersion, 'comments do not bump the version');
    const dispatcher = new HubOutboxDispatcher(outbox, async (item) => {
      const event = changeRequestEventFromOutbox(item);
      if (event) await service.publishChangeRequest(event);
    });
    await dispatcher.drainOnce();
    const deliveries = database.read(
      (connection) =>
        connection
          .prepare(
            `SELECT d.subscription_id AS subscription, e.provider_content_json AS content
             FROM subscription_deliveries d JOIN resource_events e ON e.id = d.event_id`,
          )
          .all() as Array<{ subscription: string; content: string }>,
    );
    const bodies = (subscription: string) =>
      deliveries
        .filter((delivery) => delivery.subscription === subscription)
        .map((delivery) => JSON.parse(delivery.content).comment.body)
        .sort();
    assert.deepEqual(bodies(authorSubscription), ['comment c1']);
    assert.deepEqual(bodies(reviewerSubscription), ['comment c2']);
    assert.deepEqual(changeRequests.commentCounts(request.id), { openThreads: 1, comments: 2, updatedAt: at });

    // Resolving and editing tell open views to reload; the edit's own event reaches only chats subscribed to edits.
    const later = '2026-10-29T11:00:00.000Z';
    await changeRequests.setThreadResolved('c1', {
      resolved: true,
      actor: { kind: 'user', id: null, label: 'User' },
      at: later,
    });
    await changeRequests.updateComment('c2', { body: 'edited', at: later });
    const seen: string[] = [];
    await new HubOutboxDispatcher(outbox, async (item) => {
      const event = changeRequestEventFromOutbox(item);
      if (!event) return;
      seen.push(event.eventType);
      await service.publishChangeRequest(event);
    }).drainOnce();
    assert.deepEqual(seen, [
      'change_request.comments.changed',
      'change_request.comments.changed',
      'change_request.comment.edited',
    ]);
    assert.equal(
      database.read(
        (connection) =>
          (connection.prepare('SELECT COUNT(*) AS count FROM subscription_deliveries').get() as { count: number }).count,
      ),
      2,
    );
    assert.deepEqual(changeRequests.commentCounts(request.id), { openThreads: 0, comments: 2, updatedAt: later });
    assert.equal(changeRequests.getComment('c2')!.editedAt, later);
  } finally {
    close();
  }
});

test('edits keep earlier versions, tell other subscribers with old and new text, and deletes drop them', async () => {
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
    const subscribe = async (chatId: string, extra: { mentionsOnly?: boolean } = {}) =>
      (
        await subscriptions.upsert({
          subscriber: { chatId, droneId: 'drone-a', chatName: chatId },
          provider: 'drone-hub',
          resourceType: 'change_request',
          resourceId: String(request.number),
          resourceConfig: { requestNumber: request.number, droneId: 'drone-a', stateVersion: request.stateVersion, ...extra },
          events: extra.mentionsOnly ? ['change_request.comment.created', 'change_request.comment.edited'] : ['change_request.comment.edited'],
          intent: 'Answer comments.',
          maxActive: 50,
        })
      ).subscription.id;
    const authorSubscription = await subscribe('author-chat');
    const reviewerSubscription = await subscribe('reviewer-chat');
    const plannerSubscription = await subscribe('planner-chat', { mentionsOnly: true });
    const service = new ResourceSubscriptionService({
      repository: subscriptions,
      readChatStatus: async () => ({ idle: true, reason: 'idle', latest: null }),
      wakePromptQueue: () => {},
      resolveChangeRequest: (number) => changeRequests.getByNumber(number),
      resolveChangeRequests: (numbers) => changeRequests.getByNumbers(numbers),
      readSettings: async () => DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS,
      log: () => {},
    });
    const comment = (id: string, chatId: string, body: string) => ({
      id,
      requestId: request.id,
      threadId: id,
      replyTo: null,
      body,
      author: { kind: 'chat' as const, id: chatId, label: chatId },
      createdAt: at,
      editedAt: null,
      deleted: false,
    });
    await changeRequests.insertComment({
      thread: { threadId: 'r1', requestId: request.id, revision: 1, anchor: { kind: 'request' }, createdAt: at },
      comment: comment('r1', 'reviewer-chat', 'Four findings.'),
    });
    await changeRequests.insertComment({
      thread: { threadId: 'a1', requestId: request.id, revision: 1, anchor: { kind: 'request' }, createdAt: at },
      comment: comment('a1', 'author-chat', 'Note.'),
    });
    const t1 = '2026-10-29T11:00:00.000Z';
    const t2 = '2026-10-29T12:00:00.000Z';
    await changeRequests.updateComment('r1', { body: 'Re-reviewed: one finding.', at: t1 });
    await changeRequests.updateComment('r1', { body: 'Re-reviewed: one finding.', at: t2 });
    await changeRequests.updateComment('r1', { body: 'Re-reviewed again.', at: t2 });
    await changeRequests.updateComment('a1', { body: 'Note, edited.', at: t1 });
    // A mentions subscriber hears the comment that mentions it, not an edit that keeps the mention.
    await changeRequests.insertComment({
      thread: { threadId: 'm1', requestId: request.id, revision: 1, anchor: { kind: 'request' }, createdAt: at },
      comment: comment('m1', 'reviewer-chat', '[@planner](chat://planner-chat) can you check the plan?'),
    });
    await changeRequests.updateComment('m1', { body: '[@planner](chat://planner-chat) can you check the plan, please?', at: t2 });

    assert.deepEqual(changeRequests.listCommentVersions('r1'), [
      { body: 'Four findings.', writtenAt: at, replacedAt: t1 },
      { body: 'Re-reviewed: one finding.', writtenAt: t1, replacedAt: t2 },
      { body: 'Re-reviewed again.', writtenAt: t2, replacedAt: null },
    ]);
    // An edit that leaves the text as it was is not a version.
    assert.equal(changeRequests.listComments(request.id).find((item) => item.id === 'r1')!.editCount, 2);

    await new HubOutboxDispatcher(outbox, async (item) => {
      const event = changeRequestEventFromOutbox(item);
      if (event) await service.publishChangeRequest(event);
    }).drainOnce();
    const delivered = (subscription: string) =>
      database.read(
        (connection) =>
          connection
            .prepare(
              `SELECT e.provider_content_json AS content, e.summary AS summary FROM subscription_deliveries d
               JOIN resource_events e ON e.id = d.event_id WHERE d.subscription_id = ? ORDER BY e.occurred_at`,
            )
            .all(subscription) as Array<{ content: string; summary: string }>,
      );
    const toAuthor = delivered(authorSubscription).filter((row) => JSON.parse(row.content).comment.commentId === 'r1');
    assert.deepEqual(
      toAuthor.map((row) => [JSON.parse(row.content).comment.previousBody, JSON.parse(row.content).comment.body]),
      [
        ['Four findings.', 'Re-reviewed: one finding.'],
        ['Re-reviewed: one finding.', 'Re-reviewed again.'],
      ],
      'each edit is its own event, and the author never hears about its own edit',
    );
    assert.match(toAuthor[0]!.summary, /reviewer-chat edited a comment in change request #1/);
    assert.deepEqual(
      delivered(reviewerSubscription).map((row) => JSON.parse(row.content).comment.body),
      ['Note, edited.'],
    );

    assert.deepEqual(
      delivered(plannerSubscription).map((row) => JSON.parse(row.content).comment.body),
      ['[@planner](chat://planner-chat) can you check the plan?'],
    );

    await changeRequests.updateComment('r1', { body: '', at: t2, deleted: true });
    assert.deepEqual(changeRequests.listCommentVersions('r1'), []);
    assert.equal(changeRequests.listComments(request.id).find((item) => item.id === 'r1')!.editCount, undefined);
  } finally {
    close();
  }
});

test('reply subscriptions hear the author chat and people in threads they wrote in, never other agents', async () => {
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
    const service = new ResourceSubscriptionService({
      repository: subscriptions,
      readChatStatus: async () => ({ idle: true, reason: 'idle', latest: null }),
      wakePromptQueue: () => {},
      resolveChangeRequest: (number) => changeRequests.getByNumber(number),
      resolveChangeRequests: (numbers) => changeRequests.getByNumbers(numbers),
      readSettings: async () => DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS,
      log: () => {},
    });
    const agentSubscription = (
      await service.subscribe({
        subscriber: { chatId: 'agent-a', droneId: 'agents', chatName: 'Bugs' },
        provider: 'drone-hub',
        resourceType: 'change_request',
        resourceId: '1',
        events: ['change_request.comment.created', 'change_request.comment.edited'],
        intent: 'Follow up.',
        changeRequestRepliesOnly: true,
      })
    ).subscription.id;
    let n = 0;
    const post = async (threadId: string, author: any, body: string) => {
      n += 1;
      const id = `c${n}`;
      await changeRequests.insertComment({
        thread:
          id === threadId
            ? { threadId, requestId: request.id, revision: 1, anchor: { kind: 'request' }, createdAt: at }
            : null,
        comment: {
          id,
          requestId: request.id,
          threadId,
          replyTo: id === threadId ? null : threadId,
          body,
          author,
          createdAt: `2026-10-29T10:00:0${n}.000Z`,
          editedAt: null,
          deleted: false,
        },
      });
      return id;
    };
    const agentA = { kind: 'chat', id: 'agent-a', label: 'Bugs' };
    const agentB = { kind: 'chat', id: 'agent-b', label: 'Refactor' };
    const author = { kind: 'chat', id: 'author-chat', label: 'Author' };
    const person = { kind: 'user', id: null, label: 'User' };
    const mine = await post('c1', agentA, 'Finding.');
    await post(mine, author, 'Fixed, please re-check.');
    await post(mine, agentB, 'I agree with Bugs.');
    await post(mine, person, 'Also look at X.');
    const other = await post('c5', agentB, 'Other finding.');
    await post(other, author, 'Fixed too.');
    await changeRequests.updateComment('c2', { body: 'Fixed in abc, please re-check.', at: '2026-10-29T10:01:00.000Z' });

    await new HubOutboxDispatcher(outbox, async (item) => {
      const event = changeRequestEventFromOutbox(item);
      if (event) await service.publishChangeRequest(event);
    }).drainOnce();
    const bodies = database.read(
      (connection) =>
        connection
          .prepare(
            `SELECT e.provider_content_json AS content FROM subscription_deliveries d
             JOIN resource_events e ON e.id = d.event_id WHERE d.subscription_id = ? ORDER BY e.occurred_at`,
          )
          .all(agentSubscription) as Array<{ content: string }>,
    ).map((row) => JSON.parse(row.content).comment.body);
    assert.deepEqual(bodies, ['Fixed, please re-check.', 'Also look at X.', 'Fixed in abc, please re-check.']);
  } finally {
    close();
  }
});
