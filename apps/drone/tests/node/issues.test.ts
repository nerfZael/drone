import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeHubDatabase, getHubDatabase } from '../../src/host/hub-database';
import { DiscussionStore } from '../../src/hub/discussions/discussion-store';
import { IssueHomes, issueHomeTargetId } from '../../src/hub/issues/issue-homes';
import { IssueRepository } from '../../src/hub/issues/issue-repository';
import { IssueService, USER_ACTOR, type IssueChat } from '../../src/hub/issues/issue-service';

/** Issues on a fresh Hub database: chats `a`, `b`, `c` on drone `d`; writes to issue homes recorded per chat. */
async function withIssues(run: (h: {
  service: IssueService;
  chat: (id: string) => { kind: 'chat'; id: string; label: string };
  writes: Map<string, Set<string>>;
  homes: IssueHomes;
  hidden: string[];
}) => Promise<void>) {
  const previous = process.env.DRONE_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'issues-'));
  process.env.DRONE_DATA_DIR = directory;
  try {
    const database = getHubDatabase()!;
    const chats = new Map<string, IssueChat>(['a', 'b', 'c'].map((id) => [id, { chatId: id, droneId: 'd', chatName: `Chat ${id.toUpperCase()}` }]));
    const writes = new Map<string, Set<string>>();
    const homes = new IssueHomes(() => path.join(directory, 'issue-homes'), () => path.join(directory, 'archive', 'issue-homes'));
    let tick = 0;
    const hidden: string[] = [];
    const service = new IssueService({
      repository: new IssueRepository(database),
      discussions: new DiscussionStore(database, () => new Date(Date.UTC(2026, 10, 4, 0, 0, tick++)).toISOString()),
      homes,
      resolveChat: (id) => chats.get(id) ?? null,
      access: {
        grantWrite: async (chat, target) => {
          writes.set(chat.chatId, new Set([...(writes.get(chat.chatId) ?? []), target]));
        },
        revokeWrite: async (chat, target) => {
          writes.get(chat.chatId)?.delete(target);
        },
      },
      defaultScopeFor: (chat) => (chat.chatId === 'a' ? { kind: 'topic', topicId: 't1' } : { kind: 'repo', repoRoot: '/work/app' }),
      hiddenScopes: () => hidden,
      now: () => new Date(Date.UTC(2026, 10, 4, 0, 0, tick++)).toISOString(),
    });
    const chat = (id: string) => ({ kind: 'chat' as const, id, label: chats.get(id)!.chatName });
    await run({ service, chat, writes, homes, hidden });
  } finally {
    await closeHubDatabase();
    if (previous === undefined) delete process.env.DRONE_DATA_DIR;
    else process.env.DRONE_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('issues: numbers, default scopes, assignees, and home access for creator and assignee', async () => {
  await withIssues(async ({ service, chat, writes }) => {
    const first = await service.create({ title: 'Fix the timeline', description: 'It skips frames.' }, USER_ACTOR);
    assert.equal(first.number, 1);
    assert.deepEqual(first.scope, { kind: 'profile' });
    assert.equal(first.status, 'open');
    assert.equal(first.assignee.kind, 'user');

    const byAgent = await service.create({ title: 'Cache media durations', assignee: 'me' }, chat('a'));
    assert.equal(byAgent.number, 2);
    assert.deepEqual(byAgent.scope, { kind: 'topic', topicId: 't1' });
    assert.equal(byAgent.assignee.kind === 'chat' && byAgent.assignee.id, 'a');
    assert.deepEqual([...writes.get('a') ?? []], [issueHomeTargetId(2)]);

    const third = await service.create({ title: 'Repo thing' }, chat('b'));
    assert.deepEqual(third.scope, { kind: 'repo', repoRoot: '/work/app' });

    // Reassigning: the new assignee writes; the old one keeps writing only as the creator.
    await service.update(2, { assignee: 'c' }, USER_ACTOR);
    assert.deepEqual([...writes.get('c') ?? []], [issueHomeTargetId(2)]);
    assert.deepEqual([...writes.get('a') ?? []], [issueHomeTargetId(2)]);
    await service.update(3, { assignee: 'a' }, USER_ACTOR);
    await service.update(3, { assignee: 'user' }, USER_ACTOR);
    assert.ok(!writes.get('a')?.has(issueHomeTargetId(3)));
  });
});

test('issues: agents change status and assignee but not scope, and cannot delete', async () => {
  await withIssues(async ({ service, chat }) => {
    await service.create({ title: 'One' }, USER_ACTOR);
    const updated = await service.update(1, { status: 'in_progress', title: 'One, renamed' }, chat('a'));
    assert.equal(updated.status, 'in_progress');
    await assert.rejects(service.update(1, { scope: { kind: 'repo', repoRoot: '/x' } }, chat('a')), /Only the user moves/);
    await assert.rejects(service.remove([1], chat('a')), /Only the user deletes/);
    await assert.rejects(service.update(1, { status: 'later' }, USER_ACTOR), /Status is one of/);
    const done = await service.update(1, { status: 'dropped' }, chat('a'));
    assert.ok(done.closedAt);
    const detail = service.detail(1);
    assert.deepEqual(detail.events.map((event) => event.kind), ['created', 'title', 'status', 'status']);
    assert.equal(detail.events[2]!.actor.kind, 'chat');
  });
});

test('issues: list filters, search, bulk changes and delete', async () => {
  await withIssues(async ({ service, chat, homes }) => {
    await service.create({ title: 'Alpha bug', description: 'crash on load' }, USER_ACTOR);
    await service.create({ title: 'Beta idea' }, chat('a'));
    await service.create({ title: 'Gamma chore' }, chat('b'));
    assert.deepEqual(service.list({ query: 'crash' }).issues.map((issue) => issue.number), [1]);
    assert.deepEqual(service.list({ query: 'I-2' }).issues.map((issue) => issue.number), [2]);
    assert.deepEqual(service.list({ createdBy: 'chat:a' }).issues.map((issue) => issue.number), [2]);
    assert.deepEqual(service.list({ scopes: ['repo:/work/app'] }).issues.map((issue) => issue.number), [3]);
    const bulk = await service.updateMany([1, 2, 99], { status: 'done', scope: { kind: 'profile' } }, USER_ACTOR);
    assert.deepEqual(bulk.updated.map((issue) => issue.number).sort(), [1, 2]);
    assert.equal(bulk.failed[0]!.number, 99);
    assert.deepEqual(service.list({ statuses: ['done'] }).issues.map((issue) => issue.number).sort(), [1, 2]);
    await homes.ensure(1);
    fs.writeFileSync(path.join(homes.root(1), 'shot.png'), 'x');
    assert.deepEqual(await service.remove([1, 3], USER_ACTOR), [1, 3]);
    assert.equal(service.list({}).total, 1);
    assert.equal(fs.existsSync(homes.root(1)), false);
    // Numbers are never reused.
    assert.equal((await service.create({ title: 'Delta' }, USER_ACTOR)).number, 4);
  });
});

test('issues: comment threads follow the change request rules', async () => {
  await withIssues(async ({ service, chat }) => {
    await service.create({ title: 'Discuss' }, USER_ACTOR);
    const { threadId, commentId } = await service.comment(1, { body: 'Is this still needed?' }, chat('a'));
    const reply = await service.comment(1, { body: 'Yes, see I-1 and I-9.', replyTo: threadId }, USER_ACTOR);
    assert.equal(reply.threadId, threadId);
    await assert.rejects(service.editComment(1, commentId, 'changed', USER_ACTOR), /Only the author/);
    await service.editComment(1, commentId, 'Is this still needed now?', chat('a'));
    assert.deepEqual(service.commentVersions(1, commentId).map((version) => version.body), ['Is this still needed?', 'Is this still needed now?']);
    await service.resolveThread(1, threadId, true, chat('b'));
    await service.deleteComment(1, reply.commentId, USER_ACTOR);
    const [thread] = service.detail(1).threads;
    assert.equal(thread!.resolved, true);
    assert.equal(thread!.resolvedBy?.kind, 'chat');
    assert.deepEqual(thread!.comments.map((comment) => [comment.body, comment.deleted]), [['Is this still needed now?', false], ['', true]]);
  });
});

test('issues: mentions of I-12 in other issues, comments and outside text are recorded', async () => {
  await withIssues(async ({ service }) => {
    await service.create({ title: 'Target' }, USER_ACTOR);
    await service.create({ title: 'Other', description: 'Blocked by I-1. Not I-77.' }, USER_ACTOR);
    await service.comment(2, { body: 'Also I-1' }, USER_ACTOR);
    const recorded = await service.recordMentions('Channel says I-1 and I-2', {
      sourceKind: 'channel', sourceId: 'msg-1', sourceLabel: '#timeline', source: { channelId: 'ch' },
    });
    assert.deepEqual(recorded, [1, 2]);
    const mentions = service.detail(1).mentions.map((mention) => `${mention.sourceKind}:${mention.sourceLabel}`).sort();
    assert.deepEqual(mentions, ['channel:#timeline', 'issue-comment:I-2 comment', 'issue:I-2']);
    // A deleted channel message leaves the backlinks.
    await service.forgetMentions('channel', 'msg-1');
    assert.deepEqual(service.detail(1).mentions.map((mention) => mention.sourceKind).sort(), ['issue', 'issue-comment']);
  });
});

test("issues: a trashed Topic's issues are hidden; a deleted one's move to the profile", async () => {
  await withIssues(async ({ service, chat, hidden }) => {
    await service.create({ title: 'In topic' }, chat('a'));
    await service.create({ title: 'Profile one' }, USER_ACTOR);
    hidden.push('topic:t1');
    assert.deepEqual(service.list({}).issues.map((issue) => issue.number), [2]);
    // Asked for by name, they show (the Topic's own page).
    assert.deepEqual(service.list({ scopes: ['topic:t1'] }).issues.map((issue) => issue.number), [1]);
    hidden.length = 0;
    assert.equal(await service.moveScope('topic:t1', { kind: 'profile' }), 1);
    assert.deepEqual(service.require(1).scope, { kind: 'profile' });
  });
});

test('issues: changes become subscription events on the issue, its scope and all issues', async () => {
  const { issueResourceEvents } = await import('../../src/hub/subscriptions/issue-subscription-events');
  const published: Array<import('../../src/hub/issues/issue-service').IssueDomainEvent> = [];
  await withIssues(async ({ service, chat }) => {
    (service as any).deps.publish = (event: any) => { published.push(event); };
    await service.create({ title: 'Watch me' }, chat('a'));
    await service.update(1, { status: 'in_progress', title: 'Watch me now' }, USER_ACTOR);
    await service.comment(1, { body: 'Started.' }, chat('b'));
  });
  const events = published.flatMap(issueResourceEvents).map((event) => `${event.eventType} ${event.resourceType}:${event.resourceId}`);
  assert.deepEqual(events, [
    'issue.created issues:topic:t1',
    'issue.created issues:all',
    'issue.status_changed issue:1',
    'issue.status_changed issues:topic:t1',
    'issue.status_changed issues:all',
    'issue.updated issue:1',
    'issue.comment.created issue:1',
  ]);
  const created = issueResourceEvents(published[0]!)[0]!;
  assert.equal(created.providerContent.actorChatId, 'a');
  assert.match(created.summary, /logged I-1: Watch me/);
});
