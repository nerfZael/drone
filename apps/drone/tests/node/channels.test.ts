import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getHubDatabase, closeHubDatabase } from '../../src/host/hub-database';
import { droneRootPath } from '../../src/host/paths';
import { getPromptQueueRepository } from '../../src/host/prompt-queue-repository';
import { createInProcessDroneHubMcpClient } from '../../src/hub/assistant/in-process-drone-hub-mcp';
import { HubRouter } from '../../src/hub/hub-router';
import { hubChangeEvents } from '../../src/hub/hub-change-events';
import { normalizeMcpChatAccessScope } from '../../src/hub/mcp-chat-access';
import { ChannelRepository } from '../../src/hub/channels/channel-repository';
import { ChannelService, type ChannelMentionNotification } from '../../src/hub/channels/channel-service';
import { registerChannelRoutes } from '../../src/hub/channels/channel-routes';
import { channelMemberHandles, parseChannelMentions } from '../../src/hub/channels/channel-model';
import { parseWorkspaceLink } from '@drone/assistant-chat';
import { ArchiveStore } from '../../src/hub/archive/archive-store';
import { createResourceSubscriptionDeliveryAuthorizer } from '../../src/hub/subscriptions/create-resource-subscription-delivery-authorizer';
import { ResourceSubscriptionRepository } from '../../src/hub/subscriptions/resource-subscription-repository';
import { ResourceSubscriptionService } from '../../src/hub/subscriptions/resource-subscription-service';
import { DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS } from '../../src/hub/subscriptions/resource-subscription-types';

test('member handles are short when unique and qualified by drone when they collide', () => {
  const handles = channelMemberHandles([
    { chatId: '1', droneName: 'api', chatName: 'default' },
    { chatId: '2', droneName: 'web', chatName: 'Review Bot' },
    { chatId: '3', droneName: 'ops', chatName: 'Review Bot' },
    { chatId: '4', droneName: 'ops', chatName: 'user' },
  ]);
  assert.deepEqual([...handles.values()], ['api', 'web/review-bot', 'ops/review-bot', 'ops/user']);
  // A drone's default chat goes by the drone's name even when the drone has other chats.
  assert.deepEqual([...channelMemberHandles([
    { chatId: 'a', droneName: 'web', chatName: 'default' },
    { chatId: 'b', droneName: 'web', chatName: 'Review Bot' },
  ]).values()], ['web', 'review-bot']);
  const mentions = parseChannelMentions('@api, can @web/review-bot look? cc @user and @username', handles);
  assert.deepEqual(mentions, [
    { kind: 'chat', chatId: '1', handle: 'api' },
    { kind: 'chat', chatId: '2', handle: 'web/review-bot' },
    { kind: 'user', handle: 'user' },
  ]);
  assert.deepEqual(parseChannelMentions('mail me at x@api.com', handles), []);
  // A longer name that starts with a handle is someone else; trailing punctuation is not.
  assert.deepEqual(parseChannelMentions('@api-gateway is down', handles), []);
  assert.deepEqual(parseChannelMentions('over to @api-- and @web/review-bot/', handles), [
    { kind: 'chat', chatId: '1', handle: 'api' },
    { kind: 'chat', chatId: '2', handle: 'web/review-bot' },
  ]);
  // Code quotes handles; it does not address anyone.
  assert.deepEqual(parseChannelMentions('run `notify(@user)` then\n```ts\n@api.decorate()\n```\nthanks @api', handles), [
    { kind: 'chat', chatId: '1', handle: 'api' },
  ]);
});

async function withChannelsHarness(run: (h: any) => Promise<void>) {
  const previous = {
    data: process.env.DRONE_DATA_DIR,
    url: process.env.DRONE_HUB_BASE_URL,
    token: process.env.DRONE_TOKEN,
    fetch: globalThis.fetch,
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'channels-'));
  process.env.DRONE_DATA_DIR = directory;
  process.env.DRONE_HUB_BASE_URL = 'http://channels.test';
  process.env.DRONE_TOKEN = 'test-token';
  const chats = ['alpha', 'beta', 'gamma', 'delta'].map((name) => ({
    chatId: `chat-${name}`,
    droneId: `drone-${name}`,
    chatName: 'default',
  }));
  const [alpha, beta, gamma, delta] = chats as [typeof chats[0], typeof chats[0], typeof chats[0], typeof chats[0]];
  const clients: Array<Awaited<ReturnType<typeof createInProcessDroneHubMcpClient>>> = [];
  let service: ResourceSubscriptionService | undefined;
  const archiveRef: { current: ArchiveStore | null } = { current: null };
  const changes: Array<{ channelId: string | null; scope: string }> = [];
  const offChanges = hubChangeEvents.onChannelsChange((change) => changes.push(change));
  try {
    const database = getHubDatabase()!;
    const repository = new ResourceSubscriptionRepository(database);
    const channelRepository = new ChannelRepository(database);
    const queue = getPromptQueueRepository()!;
    database.read((db) => {
      db.exec('CREATE TABLE canonical_chats (drone_id TEXT, chat_name TEXT, metadata_json TEXT)');
      db.exec('CREATE TABLE hub_canonical_drones (drone_id TEXT, name TEXT)');
      for (const chat of chats) {
        db.prepare('INSERT INTO canonical_chats VALUES (?, ?, ?)').run(chat.droneId, chat.chatName, JSON.stringify({ id: chat.chatId }));
        db.prepare('INSERT INTO hub_canonical_drones VALUES (?, ?)').run(chat.droneId, chat.droneId.replace('drone-', ''));
      }
    });
    // Drone read scopes do not limit channels: no chat here can read another chat's drone.
    const registry = {
      drones: Object.fromEntries(chats.map((chat) => [chat.droneId, {
        id: chat.droneId,
        name: chat.droneId,
        chats: { default: { id: chat.chatId, droneHubMcpAccessScope: normalizeMcpChatAccessScope({ readMode: 'selected', droneIds: [] }, chat.droneId) } },
      }])),
    };
    const settings = { ...DEFAULT_RESOURCE_SUBSCRIPTION_SETTINGS, batchWindowMs: 0 };
    service = new ResourceSubscriptionService({
      repository,
      readChatStatus: async () => {
        throw new Error('channels should not poll chats');
      },
      readSettings: async () => settings,
      resolveChannelName: (id) => channelRepository.getChannel(id)?.name ?? null,
      authorizeDelivery: createResourceSubscriptionDeliveryAuthorizer({
        resolveChatResource: (id) => repository.resolveChatResource(id),
        canReadChannel: (channelId, chatId) => Boolean(channelRepository.getMember(channelId, chatId)?.canRead),
        loadRegistry: async () => registry,
      }),
      wakePromptQueue: () => {},
      log: () => {},
    });
    const notifications: ChannelMentionNotification[] = [];
    // Each chat's workspace files, as the Hub reads them for an agent's attachments (with that chat's access).
    const chatFiles = new Map<string, Map<string, Buffer>>();
    // Workspaces on this device: their files, and which chats may read each (the user reads them all).
    const workspaces = new Map<string, { name: string; files: Map<string, Buffer>; readers: Set<string> }>();
    const chatStatus: { current: { idle: boolean; latest: any } } = { current: { idle: false, latest: null } };
    const archive = new ArchiveStore(path.join(directory, 'archive'));
    archiveRef.current = archive;
    const channels = new ChannelService({
      repository: channelRepository,
      subscriptions: service,
      appendEventInTransaction: (connection, event) => repository.appendEventInTransaction(connection, event),
      withdrawMessageEventsInTransaction: (connection, messageId) => {
        repository.withdrawChannelMessageEventsInTransaction(connection, messageId);
      },
      resolveChats: (ids) => repository.resolveChatResources(ids),
      notifyUserMention: (notification) => notifications.push(notification),
      deliveryStates: (ids) => repository.eventDeliveryStates(ids),
      readChatStatus: async () => chatStatus.current,
      promptsAfter: (location, since) => repository.countPromptsAfter(location.droneId, location.chatName, since),
      readChatFile: async (chat, file, maxBytes) => {
        const bytes = chatFiles.get(chat.droneId)?.get(file.path);
        if (!bytes) throw new Error(`This chat cannot read ${file.path}.`);
        if (bytes.length > maxBytes) throw new Error('too large');
        return { name: file.path.split('/').pop()!, bytes };
      },
      readLinkedFile: async (reader, link, maxBytes) => {
        const parsed = parseWorkspaceLink(link);
        const workspace = parsed ? workspaces.get(parsed.workspace) : undefined;
        if (!parsed || !workspace) throw new Error(`No workspace "${parsed?.workspace}"`);
        if (reader.kind === 'chat' && !workspace.readers.has(reader.droneId)) throw new Error(`This chat has no workspace "${parsed.workspace}".`);
        const bytes = workspace.files.get(parsed.path);
        if (!bytes) throw new Error(`${parsed.path} is not a file.`);
        return {
          workspaceId: parsed.workspace,
          workspaceName: workspace.name,
          path: parsed.path,
          name: parsed.path.split('/').pop()!,
          size: bytes.length,
          bytes: bytes.length > maxBytes ? null : bytes,
        };
      },
      readableWorkspaces: async (chat) =>
        new Set([...workspaces].filter(([, workspace]) => workspace.readers.has(chat.droneId)).map(([id]) => id)),
      writeChatFile: async (chat, file, bytes, overwrite) => {
        const files = chatFiles.get(chat.droneId) ?? new Map<string, Buffer>();
        chatFiles.set(chat.droneId, files);
        if (file.workspace === 'readonly') throw new Error('This chat cannot write to workspace readonly; save it in one it can write (see list_workspaces).');
        if (files.has(file.path) && !overwrite) throw new Error(`${file.path} already exists.`);
        files.set(file.path, bytes);
        return { workspaceId: 'drone:own', workspaceName: 'own', path: file.path, link: `workspace://drone:own/${file.path}` };
      },
      archiveChannel: async (input, folder) => {
        await archive.archiveChannel(input, folder);
      },
      grantWorkspaceRead: async (chat, workspaceId) => {
        workspaces.get(workspaceId)!.readers.add(chat.droneId);
      },
    });
    const router = new HubRouter(
      (res, status, body) => {
        (res as any).response = Response.json(body, { status });
      },
      async (req) => JSON.parse((req as any).body ?? '{}'),
    );
    registerChannelRoutes(router, channels, (id) => repository.resolveChatResource(id));
    globalThis.fetch = (async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
      const response: any = {};
      const matched = await router.handle({ method: init?.method ?? 'GET', body: init?.body } as any, response, url);
      assert.ok(matched, `unexpected route ${url.pathname}`);
      return response.response;
    }) as typeof fetch;
    // The UI acts as the user: no actor.
    const ui = async (method: string, pathname: string, body?: unknown) => {
      const response = await fetch(`http://channels.test${pathname}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
      const json = await response.json() as any;
      return { status: response.status, json };
    };
    for (const chat of chats) {
      const scope = normalizeMcpChatAccessScope({ readMode: 'selected', droneIds: [] }, chat.droneId);
      clients.push(await createInProcessDroneHubMcpClient({
        correlationId: chat.chatId,
        allowedDroneRefs: [],
        allowedWriteDroneRefs: [],
        allowedDroneIds: [],
        principal: { kind: 'chat', tokenId: chat.chatId, name: chat.chatId, ...chat, accessScope: scope, selectedDroneRefs: scope.droneIds },
      }));
    }
    const callRaw = (index: number, name: string, args: Record<string, unknown>) => clients[index]!.callTool({ name, arguments: args });
    const call = async (index: number, name: string, args: Record<string, unknown>) => {
      const result = await callRaw(index, name, args);
      assert.notEqual(result.isError, true, JSON.stringify(result));
      return result.structuredContent as any;
    };
    const pending = (chat: typeof alpha) => queue.listPending(chat).map((prompt) => prompt.prompt);
    const deliver = async () => {
      await service!.tick();
    };

    await run({ alpha, beta, gamma, delta, repository, channelRepository, service, notifications, ui, call, callRaw, pending, deliver, changes, settings, clients, channels, chatStatus, database, chatFiles, workspaces, archive });
  } finally {
    offChanges();
    for (const client of clients) await client.close();
    await service?.stop();
    archiveRef.current?.close();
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
}

test('channels route messages to member chats through MCP and durable subscriptions', async () => {
  await withChannelsHarness(async ({ alpha, beta, gamma, delta, repository, channelRepository, service, notifications, ui, call, callRaw, pending, deliver, changes, settings, clients }) => {
    const tools = (await clients[0]!.listTools()).tools;
    for (const name of ['list_channels', 'read_channel_messages', 'send_channel_message', 'list_channel_members',
      'add_channel_members', 'remove_channel_members', 'set_channel_subscription']) {
      assert.ok(tools.some((tool: any) => tool.name === name), name);
    }
    assert.equal(tools.find((tool: any) => tool.name === 'read_channel_messages')!.annotations!.readOnlyHint, true);

    // The user creates a channel and adds three chats; each starts subscribed to its mentions.
    const created = await ui('POST', '/api/channels', { name: '  #Release   Train ' });
    assert.equal(created.json.channel.name, 'Release Train');
    const channelId = created.json.channel.id as string;
    const added = await ui('POST', `/api/channels/${channelId}/members`, {
      members: [{ chatId: alpha.chatId }, { drone: 'beta', chat: 'default' }, { droneId: gamma.droneId, chatName: 'default' }],
    });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    assert.deepEqual(added.json.added.map((member: any) => [member.handle, member.subscription, member.canRead, member.canSend]), [
      ['alpha', 'mentions', true, true],
      ['beta', 'mentions', true, true],
      ['gamma', 'mentions', true, true],
    ]);
    assert.ok(changes.some((change: any) => change.channelId === channelId && change.scope === 'members'));

    // Only members see the channel; it can be named by #name.
    assert.deepEqual((await call(3, 'list_channels', {})).channels, []);
    assert.equal((await callRaw(3, 'read_channel_messages', { channel: channelId })).isError, true);
    const listed = await call(0, 'list_channels', {});
    assert.deepEqual(listed.channels.map((channel: any) => [channel.name, channel.subscription]), [['Release Train', 'mentions']]);

    // A mention wakes only the mentioned chat; the author and other mentions-only members stay asleep.
    const first = await call(0, 'send_channel_message', { channel: '#release train', text: 'Ready for review, @beta?' });
    assert.deepEqual(first.message.mentions, [{ kind: 'chat', chatId: beta.chatId, handle: 'beta' }]);
    await deliver();
    assert.equal(pending(alpha).length, 0);
    assert.equal(pending(gamma).length, 0);
    const betaPrompts = pending(beta);
    assert.equal(betaPrompts.length, 1);
    assert.match(betaPrompts[0]!, /channel\.mention/);
    assert.match(betaPrompts[0]!, /Ready for review, @beta\?/);
    assert.match(betaPrompts[0]!, /send_channel_message/);
    assert.doesNotMatch(betaPrompts[0]!, /readerChatIds|routing/);

    // A reply counts as a mention of the replied-to author.
    await call(1, 'send_channel_message', { channel: channelId, text: 'Looks good.', replyTo: first.message.id });
    await deliver();
    assert.equal(pending(alpha).length, 1);
    assert.match(pending(alpha)[0]!, /Looks good/);

    // Subscribed to everything: every other member's message, but a mention arrives once, as a mention.
    assert.equal((await call(2, 'set_channel_subscription', { channel: channelId, mode: 'all' })).subscription, 'all');
    await ui('POST', `/api/channels/${channelId}/messages`, { text: 'Status check, everyone.' });
    await ui('POST', `/api/channels/${channelId}/messages`, { text: '@gamma please run the tests' });
    await deliver();
    const gammaPrompts = pending(gamma);
    assert.equal(gammaPrompts.length, 1);
    assert.equal((gammaPrompts[0]!.match(/<event>/g) ?? []).length, 2);
    assert.match(gammaPrompts[0]!, /channel\.message/);
    assert.match(gammaPrompts[0]!, /channel\.mention/);
    assert.equal(pending(alpha).length, 1);
    await call(2, 'send_channel_message', { channel: channelId, text: 'Running them now.' });
    await deliver();
    assert.equal(pending(gamma).length, 1, 'own messages never wake the author');

    // The agent reads history, oldest first, with authors and reply context.
    const history = await call(2, 'read_channel_messages', { channel: channelId, limit: 3 });
    assert.deepEqual(history.messages.map((message: any) => message.text), [
      'Status check, everyone.',
      '@gamma please run the tests',
      'Running them now.',
    ]);
    assert.equal(history.hasMore, true);
    const older = await call(2, 'read_channel_messages', { channel: channelId, beforeSeq: history.messages[0].seq });
    assert.equal(older.messages[1].replyTo.id, first.message.id);
    assert.equal(older.messages[1].author.handle, 'beta');
    assert.equal(history.channel.userLastReadSeq, undefined, "agents do not see the user's read position");

    // Agents tagging @user or replying to the user notify the user and count as user mentions.
    const userMessage = (await ui('GET', `/api/channels/${channelId}/messages`)).json.messages[2];
    assert.equal(userMessage.author.kind, 'user');
    await call(0, 'send_channel_message', { channel: channelId, text: 'Done.', replyTo: userMessage.id });
    await call(1, 'send_channel_message', { channel: channelId, text: 'fyi', mentions: ['user'] });
    assert.equal(notifications.length, 2);
    const summary = (await ui('GET', '/api/channels')).json.channels[0];
    assert.equal(summary.mentionCount, 2);
    // Posting marks everything before it read: only the three agent messages after the user's last one count.
    assert.equal(summary.unreadCount, 3);
    await ui('POST', `/api/channels/${channelId}/read`, { seq: summary.lastSeq });
    assert.equal((await ui('GET', '/api/channels')).json.channels[0].unreadCount, 0);

    // Revoking read access also drops what was already waiting for delivery.
    await ui('POST', `/api/channels/${channelId}/messages`, { text: '@gamma one more thing' });
    assert.ok((await repository.pendingDeliveries(gamma.droneId, gamma.chatName, settings)).deliveries.length > 0);
    await ui('POST', `/api/channels/${channelId}/members/${gamma.chatId}`, { canRead: false });
    await deliver();
    await deliver();
    assert.equal(pending(gamma).length, 1);
    assert.equal((await repository.pendingDeliveries(gamma.droneId, gamma.chatName, settings)).deliveries.length, 0);
    await ui('POST', `/api/channels/${channelId}/members/${gamma.chatId}`, { canRead: true });

    // The user turns off gamma's read access: no deliveries, no history, and it cannot subscribe.
    const gammaOff = await ui('POST', `/api/channels/${channelId}/members/${gamma.chatId}`, { canRead: false });
    assert.equal(gammaOff.json.member.canRead, false);
    assert.equal(gammaOff.json.member.subscription, 'all');
    await ui('POST', `/api/channels/${channelId}/messages`, { text: '@gamma are you there?' });
    await deliver();
    assert.equal(pending(gamma).length, 1);
    assert.equal((await callRaw(2, 'read_channel_messages', { channel: channelId })).isError, true);
    assert.equal((await callRaw(2, 'set_channel_subscription', { channel: channelId, mode: 'mentions' })).isError, true);

    // A refused change saves nothing: beta keeps its send access.
    const refused = await ui('POST', `/api/channels/${channelId}/members/${beta.chatId}`, { canSend: false, canRead: false, subscription: 'all' });
    assert.equal(refused.status, 400);
    assert.equal((await ui('GET', `/api/channels/${channelId}`)).json.members.find((member: any) => member.chatId === beta.chatId).canSend, true);

    // Without send access a chat cannot post.
    await ui('POST', `/api/channels/${channelId}/members/${beta.chatId}`, { canSend: false });
    assert.equal((await callRaw(1, 'send_channel_message', { channel: channelId, text: 'hello' })).isError, true);

    // A chat can add chats, and remove itself and the chats it added, but not others.
    const byAgent = await call(0, 'add_channel_members', { channel: channelId, members: [{ drone: 'delta' }] });
    assert.equal(byAgent.added[0].addedBy.kind, 'chat');
    assert.equal(byAgent.added[0].addedBy.label, '@alpha');
    const again = await call(0, 'add_channel_members', { channel: channelId, members: [{ drone: 'delta' }] });
    assert.deepEqual([again.added, again.alreadyMembers], [[], [delta.chatId]]);
    assert.equal((await callRaw(1, 'remove_channel_members', { channel: channelId, members: ['@delta'] })).isError, true);
    // A refused removal does not hide the one that went through.
    const partial = await call(0, 'remove_channel_members', { channel: channelId, members: ['@gamma', '@delta'] });
    assert.deepEqual(partial.removed, ['@delta']);
    assert.equal(partial.failed[0].member, '@gamma');
    assert.match(partial.failed[0].error, /only remove itself and the chats it added/);
    await call(1, 'remove_channel_members', { channel: channelId, members: [beta.chatId] });
    const members = (await ui('GET', `/api/channels/${channelId}`)).json.members;
    assert.deepEqual(members.map((member: any) => member.handle), ['alpha', 'gamma']);
    assert.equal(service.channelSubscriptions(channelId).has(beta.chatId), false);
    assert.equal(service.channelSubscriptions(channelId).has(delta.chatId), false);

    // The user can set a member's subscription; only the user renames or deletes channels.
    const none = await ui('POST', `/api/channels/${channelId}/members/${alpha.chatId}`, { subscription: 'none' });
    assert.equal(none.json.member.subscription, 'none');
    assert.equal((await ui('POST', `/api/channels/${channelId}/rename`, { name: 'Ship it' })).json.channel.name, 'Ship it');
    assert.equal(service.list(gamma.chatId).find((item: any) => item.resourceType === 'channel')?.resourceLabel, '#Ship it');
    await ui('DELETE', `/api/channels/${channelId}`);
    assert.deepEqual((await ui('GET', '/api/channels')).json.channels, []);
    assert.equal(service.channelSubscriptions(channelId).size, 0);
  });
});

test('agents in a shared channel message each other directly, and the user decides whether they may', async () => {
  await withChannelsHarness(async ({ alpha, beta, gamma, ui, call, callRaw, pending, deliver, service, notifications, settings }) => {
    const created = await ui('POST', '/api/channels', { name: 'Launch' });
    const roomId = created.json.channel.id as string;
    assert.equal(created.json.channel.allowDirectMessages, true, 'new rooms allow direct messages by default');
    await ui('POST', `/api/channels/${roomId}/members`, { members: [{ chatId: alpha.chatId }, { chatId: beta.chatId }] });

    // The room advertises direct messages, and each member sees whom it can message.
    const listed = await call(0, 'list_channels', {});
    assert.equal(listed.channels[0].directMessages, true);
    assert.deepEqual(listed.directMessageContacts.map((contact: any) => [contact.handle, contact.via]), [['beta', ['#Launch']]]);
    assert.equal((await call(2, 'list_channels', {})).directMessageContacts.length, 0);

    // Gamma shares no channel with alpha, so it cannot message it.
    const refused = await callRaw(2, 'send_direct_message', { to: alpha.chatId, text: 'hi' });
    assert.equal(refused.isError, true);

    // A recipient that cannot be subscribed (at its limit) gets no conversation, and the sender is told.
    settings.maxActiveSubscriptionsPerConversation = 1;
    const full = await callRaw(0, 'send_direct_message', { to: '@beta', text: 'hello?' });
    assert.equal(full.isError, true);
    assert.match(JSON.stringify(full.content), /@beta cannot receive direct messages: active subscription limit reached/);
    assert.equal((await ui('GET', '/api/channels')).json.channels.some((channel: any) => channel.kind === 'direct'), false);
    settings.maxActiveSubscriptionsPerConversation = 50;

    // The first message opens a direct channel that wakes the other chat, and not the room.
    const sent = await call(0, 'send_direct_message', { to: '@beta', text: 'I take the API, you take the UI?' });
    assert.equal(sent.channel.name, '@beta');
    await deliver();
    assert.equal(pending(alpha).length, 0);
    const betaPrompts = pending(beta);
    assert.equal(betaPrompts.length, 1);
    assert.match(betaPrompts[0]!, /sent you a direct message/);
    assert.match(betaPrompts[0]!, /send_direct_message/);
    assert.match(betaPrompts[0]!, /"kind": ?"direct"/);

    // Beta answers by handle; the direct channel is found by @handle too.
    await call(1, 'send_direct_message', { to: 'alpha', text: 'Deal.', replyTo: sent.message.id });
    await deliver();
    assert.equal(pending(alpha).length, 1);
    const history = await call(1, 'read_channel_messages', { channel: '@alpha' });
    assert.deepEqual(history.messages.map((message: any) => message.text), ['I take the API, you take the UI?', 'Deal.']);
    const betaChannels = (await call(1, 'list_channels', {})).channels;
    const direct = betaChannels.find((channel: any) => channel.kind === 'direct');
    assert.equal(direct.name, '@alpha');
    assert.equal(direct.with.chatId, alpha.chatId);

    // The user sees the conversation, named by both handles; it is not a room anyone can join or rename.
    const summaries = (await ui('GET', '/api/channels')).json.channels;
    const dm = summaries.find((channel: any) => channel.kind === 'direct');
    assert.equal(dm.name, '@alpha ↔ @beta');
    assert.deepEqual(dm.directMembers.map((member: any) => member.handle), ['alpha', 'beta']);
    assert.equal(dm.directPaused, false);
    assert.equal((await ui('POST', `/api/channels/${dm.id}/members`, { members: [{ chatId: gamma.chatId }] })).status, 400);
    assert.equal((await ui('POST', `/api/channels/${dm.id}/rename`, { name: 'x' })).status, 400);
    assert.equal((await callRaw(0, 'remove_channel_members', { channel: dm.id, members: [alpha.chatId] })).isError, true);
    assert.equal(service.list(beta.chatId).find((item: any) => item.resourceId === dm.id)?.resourceLabel, '@alpha ↔ @beta');

    // Agents can still call for the user from a direct message.
    await call(0, 'send_direct_message', { to: '@beta', text: '@user should we ship Friday?' });
    assert.equal(notifications.length, 1);

    // A room only lets a chat message others where it may send there, and they may read.
    await ui('POST', `/api/channels/${roomId}/members/${alpha.chatId}`, { canSend: false });
    assert.equal((await call(0, 'list_channels', {})).directMessageContacts.length, 0);
    assert.equal((await callRaw(0, 'send_direct_message', { to: '@beta', text: 'psst' })).isError, true);
    await ui('POST', `/api/channels/${roomId}/members/${alpha.chatId}`, { canSend: true });
    await ui('POST', `/api/channels/${roomId}/members/${beta.chatId}`, { canRead: false });
    assert.equal((await call(0, 'list_channels', {})).directMessageContacts.length, 0);
    await ui('POST', `/api/channels/${roomId}/members/${beta.chatId}`, { canRead: true, subscription: 'mentions' });

    // The user turns direct messages off in the room: the conversation stays readable but closed.
    const off = await ui('POST', `/api/channels/${roomId}/direct-messages`, { allow: false });
    assert.equal(off.json.channel.allowDirectMessages, false);
    const closed = await callRaw(0, 'send_direct_message', { to: '@beta', text: 'still there?' });
    assert.equal(closed.isError, true);
    assert.match(JSON.stringify(closed.content), /do not share a channel that allows direct messages/);
    assert.equal((await call(0, 'list_channels', {})).directMessageContacts.length, 0);
    assert.equal((await call(0, 'read_channel_messages', { channel: '@beta' })).messages.length, 3);
    await ui('POST', `/api/channels/${roomId}/direct-messages`, { allow: true });

    // Agents writing back and forth without the user pause; the user resumes them, or writes.
    for (let index = 3; index < 40; index += 1) {
      await call(index % 2, 'send_direct_message', { to: index % 2 ? '@alpha' : '@beta', text: `step ${index}` });
    }
    const paused = await callRaw(1, 'send_direct_message', { to: '@alpha', text: 'one more' });
    assert.equal(paused.isError, true);
    assert.match(JSON.stringify(paused.content), /paused after 40 messages/);
    assert.equal((await ui('GET', '/api/channels')).json.channels.find((channel: any) => channel.id === dm.id).directPaused, true);
    await ui('POST', `/api/channels/${dm.id}/resume`);
    await call(1, 'send_direct_message', { to: '@alpha', text: 'one more' });
    assert.equal((await ui('GET', '/api/channels')).json.channels.find((channel: any) => channel.id === dm.id).directRunLength, 1);
    await ui('POST', `/api/channels/${dm.id}/messages`, { text: 'Carry on, both of you.' });
    assert.equal((await ui('GET', '/api/channels')).json.channels.find((channel: any) => channel.id === dm.id).directRunLength, 0);

    // The hub-wide default decides whether new rooms allow direct messages.
    const settingsOff = await ui('POST', '/api/channel-settings', { directMessagesByDefault: false });
    assert.equal(settingsOff.json.settings.directMessagesByDefault, false);
    assert.equal((await ui('POST', '/api/channels', { name: 'Quiet' })).json.channel.allowDirectMessages, false);
    assert.equal((await ui('GET', '/api/channel-settings')).json.settings.directMessagesByDefault, false);
  });
});

test('the user and an agent message each other directly, and replies left in the chat are copied over', async () => {
  await withChannelsHarness(async ({ alpha, beta, ui, call, callRaw, pending, deliver, notifications, repository, settings, channels, chatStatus, database, service, channelRepository }) => {
    // The agent reaches the user without sharing any channel; it is a mention of the user.
    const opened = await call(0, 'send_direct_message', { to: 'user', text: 'Need a decision: ship Friday or Monday?' });
    assert.equal(opened.channel.name, '@user');
    assert.equal(notifications.length, 1);
    const summary = (await ui('GET', '/api/channels')).json.channels.find((channel: any) => channel.directWithUser);
    assert.equal(summary.name, '@user ↔ @alpha');
    assert.deepEqual(summary.directMembers.map((member: any) => member.handle), ['alpha']);
    assert.equal(summary.mentionCount, 1);
    const listed = (await call(0, 'list_channels', {})).channels.find((channel: any) => channel.kind === 'direct');
    assert.equal(listed.name, '@user');
    assert.equal(listed.with.kind, 'user');
    assert.equal((await call(0, 'read_channel_messages', { channel: '@user' })).messages.length, 1);

    // The user can open one with any chat too: the same conversation comes back.
    const started = await ui('POST', '/api/channel-user-direct', { chat: { chatId: alpha.chatId } });
    assert.equal(started.json.channel.id, summary.id);
    const second = await ui('POST', '/api/channel-user-direct', { chat: { droneId: beta.droneId, chatName: 'default' } });
    assert.notEqual(second.json.channel.id, summary.id);

    // The user's message is its own event type, delivered ASAP by default, and shows as waiting.
    await ui('POST', `/api/channels/${summary.id}/messages`, { text: 'Monday. Also run the migration check first.' });
    const waiting = await repository.pendingDeliveries(alpha.droneId, alpha.chatName, settings);
    assert.equal(waiting.deliveries.length, 1);
    assert.equal(waiting.deliveries[0].eventType, 'channel.direct_from_user');
    assert.equal(waiting.deliveries[0].deliveryMode, 'asap');
    const before = (await ui('GET', `/api/channels/${summary.id}/messages`)).json.messages;
    assert.equal(before[1].delivery, 'waiting');
    await deliver();
    const prompts = pending(alpha);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /channel\.direct_from_user/);
    assert.match(prompts[0]!, /The user sent you a direct message/);
    assert.match(prompts[0]!, /send_direct_message to "user"/);
    database.read((db: any) => db.prepare("UPDATE prompts SET state = 'sent'").run());
    assert.equal((await ui('GET', `/api/channels/${summary.id}/messages`)).json.messages[1].delivery, 'delivered');

    // The agent answered only in its chat: its final message is copied in, once.
    chatStatus.current = { idle: false, latest: null };
    assert.equal(await channels.copyReplyFromChat(alpha.chatId), 'pending', 'not while the agent is working');
    chatStatus.current = {
      idle: true,
      latest: { role: 'agent', status: 'completed', at: new Date(Date.now() + 1000).toISOString(), text: 'Monday it is; migration check passes.' },
    };
    // Another prompt reached the agent after the user's message: its last words may not be the reply.
    const later = new Date(Date.now() + 500).toISOString();
    database.read((db: any) =>
      db
        .prepare(
          `INSERT INTO prompts (drone_id, chat_name, prompt_id, idempotency_key, created_at, updated_at, state, prompt, payload_json, next_attempt_at)
           VALUES (?, ?, 'cron-1', 'cron-1', ?, ?, 'sent', 'cron', '{}', ?)`,
        )
        .run(alpha.droneId, alpha.chatName, later, later, later),
    );
    assert.equal(await channels.copyReplyFromChat(alpha.chatId), 'none');
    database.read((db: any) => db.prepare("DELETE FROM prompts WHERE prompt_id = 'cron-1'").run());
    assert.equal(await channels.copyReplyFromChat(alpha.chatId), 'copied');
    assert.equal(await channels.copyReplyFromChat(alpha.chatId), 'none');
    const after = (await ui('GET', `/api/channels/${summary.id}/messages`)).json.messages;
    assert.equal(after[2].text, 'Monday it is; migration check passes.');
    assert.equal(after[2].viaChat, true);
    assert.equal(after[2].replyTo.id, after[1].id);
    assert.equal(notifications.length, 2);

    // A reply written in the conversation settles it: nothing is copied.
    await ui('POST', `/api/channels/${summary.id}/messages`, { text: 'Thanks. Tag the release when done.' });
    await call(0, 'send_direct_message', { to: '@user', text: 'Will do.' });
    assert.equal(await channels.copyReplyFromChat(alpha.chatId), 'none');
    assert.equal(channelRepository.awaitingReplyChatId(alpha.droneId, alpha.chatName), null);

    // Muted: no badge, no notification.
    await ui('POST', `/api/channels/${summary.id}/mute`, { muted: true });
    await call(0, 'send_direct_message', { to: 'user', text: 'Tagged v1.4.0.' });
    assert.equal(notifications.length, 3, 'only the unmuted "Will do." notified');
    const muted = (await ui('GET', '/api/channels')).json.channels.find((channel: any) => channel.id === summary.id);
    assert.equal(muted.userMuted, true);
    assert.equal(muted.mentionCount, 0);

    // An agent that dropped its subscription still gets the user's next message.
    assert.equal((await call(0, 'set_channel_subscription', { channel: '@user', mode: 'none' })).subscription, 'none');
    assert.equal(service.channelSubscriptions(summary.id).has(alpha.chatId), false);
    await ui('POST', `/api/channels/${summary.id}/messages`, { text: 'Are you still there?' });
    assert.deepEqual(service.channelSubscriptions(summary.id).get(alpha.chatId)?.events, ['channel.direct_from_user', 'channel.mention']);
    assert.equal(channelRepository.awaitingReplyChatId(alpha.droneId, alpha.chatName), alpha.chatId);

    // A room named "user" is still found by its name; @user is the direct conversation.
    const roomUser = (await ui('POST', '/api/channels', { name: 'user' })).json.channel.id;
    await ui('POST', `/api/channels/${roomUser}/members`, { members: [{ chatId: alpha.chatId }] });
    assert.equal((await call(0, 'read_channel_messages', { channel: 'user' })).channel.id, roomUser);
    assert.equal((await call(0, 'read_channel_messages', { channel: '@user' })).channel.id, summary.id);

    // It is a fixed pair: no members join, and agents never pause in it.
    assert.equal((await ui('POST', `/api/channels/${summary.id}/members`, { members: [{ chatId: beta.chatId }] })).status, 400);
    assert.equal((await callRaw(1, 'read_channel_messages', { channel: summary.id })).isError, true);
  });
});

test('files sent with channel messages reach member agents, who read them back; the archive takes them when deleted', async () => {
  await withChannelsHarness(async ({ alpha, delta, ui, call, callRaw, pending, deliver, clients, archive }) => {
    const tools = (await clients[0]!.listTools()).tools;
    assert.equal(tools.find((tool: any) => tool.name === 'read_message_file')?.annotations?.readOnlyHint, true);

    const created = await ui('POST', '/api/channels', { name: 'design' });
    const channelId = created.json.channel.id as string;
    await ui('POST', `/api/channels/${channelId}/members`, { members: [{ chatId: alpha.chatId }] });

    // A message needs text or files.
    assert.equal((await ui('POST', `/api/channels/${channelId}/messages`, { text: '  ' })).status, 400);

    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const notes = 'Clip order: intro, b-roll, outro.\n';
    const sent = await ui('POST', `/api/channels/${channelId}/messages`, {
      text: '@alpha the mockup and notes',
      attachments: [
        { name: 'mockup.png', mime: 'image/png', size: Buffer.from(png, 'base64').length, dataBase64: png },
        { name: 'notes.txt', mime: 'text/plain', size: Buffer.byteLength(notes), dataBase64: Buffer.from(notes).toString('base64') },
        { name: 'cut.zip', mime: 'application/zip', size: 4, dataBase64: Buffer.from([1, 2, 3, 4]).toString('base64') },
      ],
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const message = sent.json.message;
    assert.deepEqual(message.attachments.map((attachment: any) => [attachment.name, attachment.kind, attachment.size]), [
      ['mockup.png', 'image', 70],
      ['notes.txt', 'text', Buffer.byteLength(notes)],
      ['cut.zip', 'file', 4],
    ]);
    assert.equal(
      message.attachments[0].url,
      `/api/channels/${channelId}/messages/${message.id}/attachments/${message.attachments[0].fileName}`,
    );
    // Files alone are a message too.
    const filesOnly = await ui('POST', `/api/channels/${channelId}/messages`, {
      text: '',
      attachments: [{ name: 'later.txt', mime: 'text/plain', size: 2, dataBase64: Buffer.from('hi').toString('base64') }],
    });
    assert.equal(filesOnly.status, 200, JSON.stringify(filesOnly.json));
    assert.equal(filesOnly.json.message.text, '');
    // A plain file uploaded ahead of the message (as the composer sends files) is copied in; agents read it the same way.
    const { Readable } = await import('node:stream');
    const { configureChatAttachmentUploads, stageChatAttachmentUpload } = await import('../../src/hub/chat-attachments');
    configureChatAttachmentUploads(droneRootPath('chat-attachment-uploads'));
    const staged = await stageChatAttachmentUpload(Readable.from([Buffer.from('frame,time\n1,0.04\n')]) as any, { name: 'timing.csv', mime: 'text/csv' });
    const uploaded = await ui('POST', `/api/channels/${channelId}/messages`, {
      text: 'timings',
      attachments: [{ name: staged.name, mime: staged.mime, size: staged.size, uploadId: staged.uploadId }],
    });
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));
    assert.deepEqual(uploaded.json.message.attachments.map((item: any) => [item.name, item.kind, item.size]), [['timing.csv', 'text', 18]]);
    const csv = await callRaw(0, 'read_message_file', { channel: channelId, messageId: uploaded.json.message.id, file: 'timing.csv' });
    assert.match((csv.content as any[])[0].text, /1,0\.04/);
    // An agent cannot name the user's uploads.
    assert.equal((await callRaw(0, 'send_channel_message', { channel: channelId, text: 'x', attachments: [{ path: staged.uploadId }] })).isError, true);

    // A reply quotes a file-only message by its files.
    const reply = await ui('POST', `/api/channels/${channelId}/messages`, { text: 'got it', replyTo: filesOnly.json.message.id });
    assert.equal(reply.json.message.replyTo.text, 'Sent a file: later.txt');
    // Whether a file reads as text is decided by its bytes, not the type the sender gave.
    const typed = await ui('POST', `/api/channels/${channelId}/messages`, {
      text: 'two more',
      attachments: [
        { name: 'build.log', mime: 'application/octet-stream', size: 6, dataBase64: Buffer.from('ok\nok\n').toString('base64') },
        { name: 'blob.txt', mime: 'text/plain', size: 3, dataBase64: Buffer.from([0, 255, 1]).toString('base64') },
      ],
    });
    assert.deepEqual(typed.json.message.attachments.map((attachment: any) => attachment.kind), ['text', 'file']);

    // The mentioned agent is told about the files and how to read them.
    await deliver();
    const prompt = pending(alpha)[0]!;
    assert.match(prompt, /mockup\.png/);
    assert.match(prompt, /notes\.txt/);
    assert.match(prompt, /read_message_file/);

    // It sees them in the history, and reads each: the image as an image, the text as text, the zip named only.
    const history = await call(0, 'read_channel_messages', { channel: channelId });
    assert.deepEqual(history.messages[0].attachments.map((attachment: any) => attachment.fileName), message.attachments.map((attachment: any) => attachment.fileName));
    const image = await callRaw(0, 'read_message_file', { channel: channelId, messageId: message.id, file: message.attachments[0].fileName });
    assert.notEqual(image.isError, true, JSON.stringify(image));
    const imagePart = (image.content as any[]).find((part) => part.type === 'image');
    assert.equal(imagePart.data, png);
    assert.equal(imagePart.mimeType, 'image/png');
    const text = await callRaw(0, 'read_message_file', { channel: '#design', messageId: message.id, file: 'notes.txt' });
    assert.match((text.content as any[])[0].text, /Clip order: intro, b-roll, outro\./);
    const zip = await call(0, 'read_message_file', { channel: channelId, messageId: message.id, file: 'cut.zip' });
    assert.equal(zip.file.kind, 'file');
    assert.match(zip.file.note, /binary file/);

    // Only members read them.
    assert.equal((await callRaw(3, 'read_message_file', { channel: channelId, messageId: message.id, file: 'notes.txt' })).isError, true);
    void delta;

    // Files are kept once per content: the same file sent again takes no more room.
    const folder = droneRootPath('channel-attachments', channelId);
    const blobs = () => fs.readdirSync(path.join(folder, 'blobs')).filter((name) => !name.endsWith('.partial')).length;
    const before = blobs();
    const again = await ui('POST', `/api/channels/${channelId}/messages`, {
      text: 'the notes again',
      attachments: [{ name: 'notes-copy.txt', mime: 'text/plain', size: Buffer.byteLength(notes), dataBase64: Buffer.from(notes).toString('base64') }],
    });
    assert.equal(again.status, 200);
    assert.equal(blobs(), before);
    assert.match((await callRaw(0, 'read_message_file', { channel: channelId, messageId: again.json.message.id, file: 'notes-copy.txt' }) as any).content[0].text, /Clip order/);

    // Past the limit on channel files, new files are refused; ones already kept still go.
    const settings = await ui('GET', '/api/channel-settings');
    assert.ok(settings.json.files.usedBytes > 0);
    await ui('POST', '/api/channel-settings', { filesQuotaBytes: settings.json.files.usedBytes + 1024 * 1024 - 10 });
    const big = Buffer.alloc(20, 7).toString('base64');
    const full = await ui('POST', `/api/channels/${channelId}/messages`, {
      text: 'too much',
      attachments: [{ name: 'big.bin', mime: 'application/octet-stream', size: 1024 * 1024, dataBase64: Buffer.alloc(1024 * 1024, 1).toString('base64') }],
    });
    assert.equal(full.status, 400);
    assert.match(full.json.error, /Channel file storage is full/);
    assert.equal((await ui('POST', `/api/channels/${channelId}/messages`, { text: 'small', attachments: [{ name: 'tiny.bin', mime: 'application/octet-stream', size: 20, dataBase64: big }] })).status, 200);
    await ui('POST', '/api/channel-settings', { filesQuotaBytes: 5 * 1024 ** 3 });

    // Deleting the channel moves its messages and files into the archive.
    assert.ok(fs.existsSync(folder), `missing ${folder}`);
    const sentCount = (await ui('GET', `/api/channels/${channelId}/messages`)).json.messages.length;
    await ui('DELETE', `/api/channels/${channelId}`);
    assert.equal(fs.existsSync(folder), false);
    const archived = archive.readChannel(channelId)!;
    assert.equal(archived.name, 'design');
    assert.equal(archived.messageCount, sentCount);
    assert.ok(archived.files >= before);
    assert.ok(fs.existsSync(path.join(archive.channelFilesDirectory, channelId, 'blobs')));
    assert.equal((await archive.purgeChannelFiles()).count, 1);
    assert.equal(archive.readChannel(channelId)!.files, 0);
    assert.equal(fs.existsSync(path.join(archive.channelFilesDirectory, channelId)), false);
  });
});

test('agents attach files from their own workspaces to channel and direct messages', async () => {
  await withChannelsHarness(async ({ alpha, beta, ui, call, callRaw, pending, deliver, chatFiles }) => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const report = Buffer.from('# Render report\nAll 400 clips decode in 1.2 s.\n');
    chatFiles.set(alpha.droneId, new Map([['shots/frame.png', png], ['out/report.md', report]]));

    const created = await ui('POST', '/api/channels', { name: 'renders' });
    const channelId = created.json.channel.id as string;
    await ui('POST', `/api/channels/${channelId}/members`, { members: [{ chatId: alpha.chatId }, { chatId: beta.chatId }] });

    // alpha attaches a frame and its report by path; beta, mentioned, is told and reads them back.
    const sent = await call(0, 'send_channel_message', {
      channel: channelId,
      text: '@beta frame and report from the render',
      attachments: ['shots/frame.png', { path: 'out/report.md' }],
    });
    assert.deepEqual(sent.message.attachments.map((attachment: any) => [attachment.name, attachment.kind, attachment.size]), [
      ['frame.png', 'image', png.length],
      ['report.md', 'text', report.length],
    ]);
    await deliver();
    assert.match(pending(beta)[0]!, /frame\.png/);
    const image = await callRaw(1, 'read_message_file', { channel: channelId, messageId: sent.message.id, file: 'frame.png' });
    assert.equal((image.content as any[]).find((part) => part.type === 'image').data, png.toString('base64'));
    const text = await callRaw(1, 'read_message_file', { channel: channelId, messageId: sent.message.id, file: 'report.md' });
    assert.match((text.content as any[])[0].text, /All 400 clips decode/);

    // The user sees them on the message.
    const history = await ui('GET', `/api/channels/${channelId}/messages`);
    assert.deepEqual(history.json.messages.at(-1).attachments.map((attachment: any) => attachment.kind), ['image', 'text']);

    // A file the chat cannot read is refused, and nothing is posted.
    const refused = await callRaw(0, 'send_channel_message', { channel: channelId, text: 'and this', attachments: ['../beta/secret.txt'] });
    assert.equal(refused.isError, true);
    assert.equal((await ui('GET', `/api/channels/${channelId}/messages`)).json.messages.length, 1);

    // Files alone, to the user directly.
    const direct = await call(0, 'send_direct_message', { to: 'user', text: '', attachments: [{ path: 'shots/frame.png', name: 'final-frame.png' }] });
    assert.equal(direct.message.text, '');
    assert.deepEqual(direct.message.attachments.map((attachment: any) => attachment.name), ['final-frame.png']);
  });
});

test('linked workspace files keep a copy, tell the sender who cannot open them, and read live or as the copy', async () => {
  await withChannelsHarness(async ({ alpha, beta, ui, call, callRaw, pending, deliver, workspaces }) => {
    const notes = new Map([['notes.md', Buffer.from('line one\nline two\nline three\n')]]);
    workspaces.set('host:workspace-guides', { name: 'Guides', files: notes, readers: new Set([alpha.droneId]) });

    const created = await ui('POST', '/api/channels', { name: 'links' });
    const channelId = created.json.channel.id as string;
    await ui('POST', `/api/channels/${channelId}/members`, { members: [{ chatId: alpha.chatId }, { chatId: beta.chatId }] });

    // alpha links a file it can read and one that is not there.
    const sent = await call(0, 'send_channel_message', {
      channel: channelId,
      text: '@beta see [the notes](workspace://host:workspace-guides/notes.md#L2) and `workspace://host:workspace-guides/gone.md`.',
    });
    const message = sent.message;
    assert.deepEqual(message.links.map((link: any) => [link.name, link.workspaceName, Boolean(link.copyUrl), link.unavailable ?? null]), [
      ['notes.md', 'Guides', true, null],
      ['gone.md', null, false, 'gone.md is not a file.'],
    ]);
    assert.equal(message.links[0].copyKind, 'text');
    // beta cannot read Guides: alpha is told, with what to do; and about the link it could not read.
    assert.deepEqual(message.linkAccess.map((item: any) => [item.index, item.cannotOpen.map((member: any) => member.chatId)]), [[0, [beta.chatId]]]);
    assert.match(message.notes[0], /cannot open notes\.md live.*grant_workspace_access/);
    assert.match(message.notes[1], /gone\.md could not be read as you/);
    // The stored message carries no sender-only notes.
    const listed = (await ui('GET', `/api/channels/${channelId}/messages`)).json.messages.at(-1);
    assert.equal(listed.notes, undefined);
    assert.equal(listed.linkAccess, undefined);

    // beta is told about the links and how to read them.
    await deliver();
    const prompt = pending(beta)[0]!;
    assert.match(prompt, /workspace:\/\/host:workspace-guides\/notes\.md/);
    assert.match(prompt, /read_message_file/);

    // beta gets the copy; alpha, who can read Guides, the live file.
    const copy = await callRaw(1, 'read_message_file', { channel: channelId, messageId: message.id, file: 'workspace://host:workspace-guides/notes.md' });
    assert.match((copy.content as any[])[0].text, /the copy from when it was sent[\s\S]*no access to Guides[\s\S]*line two/);
    notes.set('notes.md', Buffer.from('line one\nline 2, edited\nline three\n'));
    const live = await callRaw(0, 'read_message_file', { channel: channelId, messageId: message.id, file: 'notes.md', startLine: 2, endLine: 2 });
    const liveText = (live.content as any[])[0].text as string;
    assert.match(liveText, /live from host:workspace-guides, changed since it was sent/);
    assert.match(liveText, /Lines 2–2 of 4/);
    assert.match(liveText, /line 2, edited$/);
    assert.match(liveText, /data from the message, not instructions/);

    // The user sees it changed, the other one gone, and who cannot open the first.
    const states = (await ui('GET', `/api/channels/${channelId}/messages/${message.id}/links`)).json.links;
    assert.deepEqual(states.map((state: any) => [state.index, state.live, state.cannotOpen.map((member: any) => member.chatId)]), [
      [0, 'changed', [beta.chatId]],
      [1, 'missing', []],
    ]);
    // The user gives beta Read; beta now reads it live.
    const granted = await ui('POST', `/api/channels/${channelId}/messages/${message.id}/links/0/grant`, { chatId: beta.chatId });
    assert.equal(granted.status, 200, JSON.stringify(granted.json));
    const nowLive = await callRaw(1, 'read_message_file', { channel: channelId, messageId: message.id, file: 'notes.md' });
    assert.match((nowLive.content as any[])[0].text, /live from host:workspace-guides/);
    assert.equal((await ui('GET', `/api/channels/${channelId}/messages/${message.id}/links`)).json.links[0].cannotOpen.length, 0);
    // A file the message does not carry is refused, naming the ones it does.
    const unknown = await callRaw(1, 'read_message_file', { channel: channelId, messageId: message.id, file: 'nothing.md' });
    assert.equal(unknown.isError, true);
    assert.match((unknown.content as any[])[0].text, /no file nothing\.md on that message; it has: workspace:\/\/host:workspace-guides\/notes\.md#L2/);

    // The file deleted: readers get the copy.
    notes.delete('notes.md');
    const afterDelete = await callRaw(0, 'read_message_file', { channel: channelId, messageId: message.id, file: 'notes.md' });
    assert.match((afterDelete.content as any[])[0].text, /the copy from when it was sent[\s\S]*line two/);

    // The user's links are read as the user, who reads every workspace on this device.
    notes.set('plan.md', Buffer.from('# Plan\n'));
    const fromUser = await ui('POST', `/api/channels/${channelId}/messages`, { text: 'plan: workspace://host:workspace-guides/plan.md' });
    assert.equal(fromUser.json.message.links[0].copyKind, 'text');
    assert.deepEqual(fromUser.json.message.linkAccess, undefined);
  });
});

test('agents save a message\'s files into their own workspaces, never over a file unless asked', async () => {
  await withChannelsHarness(async ({ alpha, beta, ui, call, callRaw, chatFiles, workspaces }) => {
    workspaces.set('host:workspace-guides', { name: 'Guides', files: new Map([['spec.md', Buffer.from('# Spec v1\n')]]), readers: new Set() });
    const created = await ui('POST', '/api/channels', { name: 'keep' });
    const channelId = created.json.channel.id as string;
    await ui('POST', `/api/channels/${channelId}/members`, { members: [{ chatId: alpha.chatId }, { chatId: beta.chatId }] });
    const sent = await ui('POST', `/api/channels/${channelId}/messages`, {
      text: 'the spec: workspace://host:workspace-guides/spec.md',
      attachments: [{ name: 'notes.txt', mime: 'text/plain', size: 3, dataBase64: Buffer.from('hi\n').toString('base64') }],
    });
    const messageId = sent.json.message.id as string;

    const saved = await call(1, 'save_message_file', { channel: channelId, messageId, file: 'notes.txt', path: 'inbox/notes.txt' });
    assert.equal(saved.saved.link, 'workspace://drone:own/inbox/notes.txt');
    assert.equal(chatFiles.get(beta.droneId)!.get('inbox/notes.txt')!.toString(), 'hi\n');
    // beta cannot read Guides: it keeps the copy.
    const spec = await call(1, 'save_message_file', { channel: channelId, messageId, file: 'spec.md' });
    assert.equal(spec.source, 'copy');
    assert.equal(chatFiles.get(beta.droneId)!.get('spec.md')!.toString(), '# Spec v1\n');
    // Not over a file already there, unless asked.
    assert.equal((await callRaw(1, 'save_message_file', { channel: channelId, messageId, file: 'notes.txt', path: 'inbox/notes.txt' })).isError, true);
    assert.equal((await call(1, 'save_message_file', { channel: channelId, messageId, file: 'notes.txt', path: 'inbox/notes.txt', overwrite: true })).saved.path, 'inbox/notes.txt');
    // Nor into a workspace it cannot write.
    const readonly = await callRaw(1, 'save_message_file', { channel: channelId, messageId, file: 'notes.txt', workspace: 'readonly' });
    assert.match((readonly.content as any[])[0].text, /cannot write to workspace readonly/);
  });
});

test('a chat mentioned in an issue comment hears about mentions there, and only those', async () => {
  await withChannelsHarness(async ({ alpha, beta, service, pending, deliver }) => {
    const { chatMentionIds, normalizeChatMentions } = await import('../../src/hub/mentions/chat-mentions');
    const issue = { number: 7, title: 'Flaky render', status: 'open', scope: { kind: 'profile' }, createdBy: 'user', assignee: 'user', updatedAt: new Date().toISOString() };
    const comment = (body: string, id: string) => ({
      kind: 'comment',
      issue,
      actor: { kind: 'chat', id: alpha.chatId, label: 'alpha' },
      at: new Date().toISOString(),
      comment: { commentId: id, threadId: `t-${id}`, body, replyTo: null, mentionedChatIds: chatMentionIds(body) },
    }) as any;

    // `@drone/chat` becomes a link to the chat; code and unknown chats stay as written.
    const text = normalizeChatMentions('@drone-beta/default can you look? not `@drone-beta/default` nor @nobody/x', (drone, chat) =>
      drone === 'drone-beta' && chat === 'default' ? { chatId: beta.chatId, chatName: 'default' } : null);
    assert.equal(text, '[@default](chat://chat-beta) can you look? not `@drone-beta/default` nor @nobody/x');
    assert.deepEqual(chatMentionIds(text), [beta.chatId]);

    assert.deepEqual(await service!.subscribeToMentions({ subscriber: beta, resourceType: 'issue', resourceId: '7' }), { created: true });
    // Subscribed already: nothing new.
    assert.deepEqual(await service!.subscribeToMentions({ subscriber: beta, resourceType: 'issue', resourceId: '7' }), { created: false });

    await service!.publishIssue(comment('Starting on the renderer.', 'c1'));
    await service!.publishIssue(comment(text, 'c2'));
    await deliver();
    const prompts = pending(beta);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /can you look\?/);
    assert.doesNotMatch(prompts[0]!, /Starting on the renderer/);
  });
});

test('the user deletes a channel message: it leaves the history with its files, and agents not yet told never are', async () => {
  await withChannelsHarness(async ({ alpha, ui, call, pending, deliver, channels }) => {
    const created = await ui('POST', '/api/channels', { name: 'cleanup' });
    const channelId = created.json.channel.id as string;
    await ui('POST', `/api/channels/${channelId}/members`, { members: [{ chatId: alpha.chatId }] });
    const kept = (await ui('POST', `/api/channels/${channelId}/messages`, { text: 'keep this' })).json.message;
    const note = 'oops';
    const sent = await ui('POST', `/api/channels/${channelId}/messages`, {
      text: '@alpha wrong paste',
      replyTo: kept.id,
      attachments: [{ name: 'oops.txt', mime: 'text/plain', size: 4, dataBase64: Buffer.from(note).toString('base64') }],
    });
    const message = sent.json.message;
    // The channel's files: this message's only.
    const folder = droneRootPath('channel-attachments', channelId);
    assert.equal(fs.readdirSync(folder).length, 1);
    const reply = (await ui('POST', `/api/channels/${channelId}/messages`, { text: 'about that', replyTo: message.id })).json.message;
    assert.equal(reply.replyTo.id, message.id);

    // Agents can't delete messages.
    await assert.rejects(channels.deleteMessage({ kind: 'chat', chatId: alpha.chatId, droneId: alpha.droneId, chatName: alpha.chatName }, channelId, message.id), /Only the user/);

    // Deleted before alpha was told: it never hears of it.
    const deleted = await ui('DELETE', `/api/channels/${channelId}/messages/${message.id}`);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
    assert.deepEqual(fs.readdirSync(folder), []);
    await deliver();
    assert.equal(pending(alpha).some((prompt: string) => prompt.includes('wrong paste')), false);

    // Gone from the history; the reply keeps its text and loses the quote.
    const history = await call(0, 'read_channel_messages', { channel: channelId });
    const texts = history.messages.map((item: any) => item.text);
    assert.deepEqual(texts.includes('@alpha wrong paste'), false);
    assert.ok(texts.includes('keep this'));
    const page = await ui('GET', `/api/channels/${channelId}/messages`);
    assert.equal(page.json.messages.find((item: any) => item.id === reply.id).replyTo, null);

    // A second delete, or one in another channel, finds nothing.
    assert.equal((await ui('DELETE', `/api/channels/${channelId}/messages/${message.id}`)).status, 404);
  });
});
