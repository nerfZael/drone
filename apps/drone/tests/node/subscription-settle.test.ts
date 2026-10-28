import assert from 'node:assert/strict';
import test from 'node:test';

import { ResourceSubscriptionRepository } from '../../src/hub/subscriptions/resource-subscription-repository';
import { DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS } from '../../src/hub/subscriptions/resource-subscription-types';
import { workspaceFilesChangedEvent } from '../../src/hub/subscriptions/workspace-file-subscription';
import { memoryHubDatabase } from './helpers/memory-hub-database';

const settings = { ...DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS, batchWindowMs: 15_000 };
const base = Date.parse('2026-10-28T12:00:00.000Z');
const at = (seconds: number) => new Date(base + seconds * 1_000);
const workspace = { id: 'host:/work/notes', name: 'Notes', runtime: 'host' as const, root: '/work/notes' };

async function setup(input: { settleMs?: number | null; paths?: string[]; chatId?: string } = {}) {
  const { database, close } = memoryHubDatabase();
  const repository = new ResourceSubscriptionRepository(database);
  const subscribe = (chatId: string, extra: { settleMs?: number | null; paths?: string[] }) =>
    repository.upsert({
      subscriber: { chatId, droneId: 'drone-a', chatName: chatId },
      provider: 'drone-hub',
      resourceType: 'workspace',
      resourceId: workspace.id,
      resourceConfig: { workspace, paths: extra.paths ?? [] },
      events: ['workspace.files_changed'],
      intent: 'Review edited files.',
      ...(extra.settleMs !== undefined ? { settleMs: extra.settleMs } : {}),
      maxActive: 50,
    });
  const subscribed = await subscribe(input.chatId ?? 'watcher', input);
  // Deliveries become available when they are appended; place each one at a chosen time instead.
  const append = async (seconds: number, paths: string[]) => {
    const event = workspaceFilesChangedEvent(workspace, paths.map((path) => ({ path })));
    await repository.appendEvent(event);
    database.read((connection) =>
      connection
        .prepare('UPDATE subscription_deliveries SET available_at = ?, next_attempt_at = ? WHERE event_id = ?')
        .run(at(seconds).toISOString(), at(seconds).toISOString(), event.id),
    );
    return event;
  };
  return { database, repository, subscribed, subscribe, append, close };
}

test('without a settle time each event waits out the batch window on its own', async () => {
  const { repository, append, close } = await setup();
  try {
    await append(0, ['a.md']);
    await append(10, ['b.md']);
    const first = await repository.claimBatch(settings, at(16));
    assert.deepEqual(first?.items.map((item) => item.event.providerContent.changes), [[{ path: 'a.md' }]]);
    await repository.completeBatch(first!.id);
    assert.equal(await repository.claimBatch(settings, at(20)), null);
    assert.equal((await repository.claimBatch(settings, at(26)))?.items.length, 1);
  } finally {
    close();
  }
});

test('a settle time holds events until the subscription goes quiet, then sends them together', async () => {
  const { repository, append, close } = await setup({ settleMs: 30_000 });
  try {
    await append(0, ['a.md']);
    await append(20, ['b.md']);
    await append(40, ['c.md']);
    // The batch window alone would have let the first one go at 15 s.
    assert.equal(await repository.claimBatch(settings, at(60)), null);
    const batch = await repository.claimBatch(settings, at(70));
    assert.deepEqual(
      batch?.items.map((item) => (item.event.providerContent.changes as Array<{ path: string }>)[0]!.path),
      ['a.md', 'b.md', 'c.md'],
    );
  } finally {
    close();
  }
});

test('events that never stop still go out once the oldest has waited four settle times', async () => {
  const { repository, append, close } = await setup({ settleMs: 10_000 });
  try {
    for (let second = 0; second <= 40; second += 5) await append(second, [`f${second}.md`]);
    assert.equal(await repository.claimBatch(settings, at(39)), null);
    assert.equal((await repository.claimBatch(settings, at(40)))?.items.length, 9);
  } finally {
    close();
  }
});

test('releasing pending deliveries by hand ignores the settle time', async () => {
  const { repository, append, close } = await setup({ settleMs: 600_000 });
  try {
    await append(0, ['a.md']);
    assert.equal(await repository.claimBatch(settings, at(5)), null);
    assert.equal((await repository.claimBatch(settings, at(5), { bypassBatchWindow: true }))?.items.length, 1);
  } finally {
    close();
  }
});

test('the pending view shows when a settling delivery will go out', async () => {
  const { database, repository, append, close } = await setup({ settleMs: 30_000 });
  try {
    database.read((connection) =>
      connection.exec(`
        CREATE TABLE IF NOT EXISTS canonical_chats (drone_id TEXT NOT NULL, chat_name TEXT NOT NULL, metadata_json TEXT NOT NULL);
        INSERT INTO canonical_chats VALUES ('drone-a', 'watcher', '{"id":"watcher"}');
      `),
    );
    await append(0, ['a.md']);
    await append(20, ['b.md']);
    const pending = repository.pendingDeliveries('drone-a', 'watcher', settings, at(25));
    assert.deepEqual(
      pending.deliveries.map((item) => [item.status, item.releaseAt]),
      [
        ['batching', at(50).toISOString()],
        ['batching', at(50).toISOString()],
      ],
    );
  } finally {
    close();
  }
});

test('updating a subscription changes its settle time and keeps it when resubscribing without one', async () => {
  const { repository, subscribed, subscribe, close } = await setup();
  try {
    assert.equal(subscribed.subscription.settleMs, null);
    const updated = await repository.update({ id: subscribed.subscription.id, subscriberChatId: 'watcher', settleMs: 45_000 });
    assert.equal(updated?.settleMs, 45_000);
    assert.equal((await subscribe('watcher', {})).subscription.settleMs, 45_000);
    assert.equal((await subscribe('watcher', { settleMs: null })).subscription.settleMs, null);
  } finally {
    close();
  }
});

test('workspace events reach only subscriptions whose path patterns match a changed file', async () => {
  const { repository, subscribe, append, close } = await setup({ paths: ['docs/**/*.md'] });
  try {
    await subscribe('code-watcher', { paths: ['src'] });
    await append(0, ['docs/plan.md']);
    await append(0, ['src/index.ts', 'README.md']);
    const claimed = new Map<string, string[][]>();
    for (let batch = await repository.claimBatch(settings, at(20)); batch; batch = await repository.claimBatch(settings, at(20))) {
      claimed.set(
        batch.subscriber.chatId,
        batch.items.map((item) => (item.event.providerContent.changes as Array<{ path: string }>).map((change) => change.path)),
      );
      await repository.completeBatch(batch.id);
    }
    assert.deepEqual(
      claimed,
      new Map([
        ['watcher', [['docs/plan.md']]],
        ['code-watcher', [['src/index.ts', 'README.md']]],
      ]),
    );
  } finally {
    close();
  }
});

test('a workspace event no subscription takes is not kept', async () => {
  const { database, append, close } = await setup({ paths: ['docs'] });
  try {
    await append(0, ['src/index.ts']);
    await append(0, ['docs/plan.md']);
    const count = database.read(
      (connection) => connection.prepare("SELECT COUNT(*) AS count FROM resource_events WHERE resource_type = 'workspace'").get() as { count: number },
    );
    assert.equal(count.count, 1);
  } finally {
    close();
  }
});

test('clearing a workspace watch error leaves other errors in place', async () => {
  const { database, repository, subscribed, subscribe, close } = await setup();
  try {
    const other = await subscribe('other', {});
    database.read((connection) =>
      connection.prepare('UPDATE resource_subscriptions SET last_error = ? WHERE id = ?').run('Something else', other.subscription.id),
    );
    await repository.setResourceError('drone-hub', 'workspace', workspace.id, 'Not watching: gone', 'Not watching');
    assert.equal(repository.get(subscribed.subscription.id)?.lastError, 'Not watching: gone');
    assert.equal(repository.get(other.subscription.id)?.lastError, 'Not watching: gone');
    database.read((connection) =>
      connection.prepare('UPDATE resource_subscriptions SET last_error = ? WHERE id = ?').run('Something else', other.subscription.id),
    );
    await repository.setResourceError('drone-hub', 'workspace', workspace.id, null, 'Not watching');
    assert.equal(repository.get(subscribed.subscription.id)?.lastError, null);
    assert.equal(repository.get(other.subscription.id)?.lastError, 'Something else');
  } finally {
    close();
  }
});
