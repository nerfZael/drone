import { describe, expect, test } from 'bun:test';
import { emptyTopicOwners, ownedBy, topicMemberChatIds, type CanvasTopicsState } from '@drone/hub-model';
import { CanvasTopics } from '../src/hub/canvas-topics';
import { TopicGrants, type Permissions, type TopicGrantEntry } from '../src/hub/topics/topic-grants';
import {
  DEFAULT_TOPIC_SETTINGS,
  TopicService,
  type TopicChannelPort,
  type TopicSettings,
} from '../src/hub/topics/topic-service';
import { TopicViews } from '../src/hub/topics/topic-views';

type Subscription = 'none' | 'mentions' | 'all';

/** A Hub in memory: chats `a`…`e` on drone `d1`, channels, workspaces and each chat's workspace access. */
function fixture(settings: Partial<TopicSettings> = {}) {
  let topicsState: CanvasTopicsState = { topics: [], groupItems: {}, owners: emptyTopicOwners(), homes: {} };
  const topics = new CanvasTopics({ read: async () => topicsState, write: async (value) => { topicsState = value; } });
  let grantEntries: TopicGrantEntry[] = [];
  const grants = new TopicGrants({ read: async () => structuredClone(grantEntries), write: async (value) => { grantEntries = structuredClone(value); } });
  const chats = new Map(['a', 'b', 'c', 'd', 'e'].map((id) => [id, { chatId: id, droneId: 'd1', chatName: `Chat ${id.toUpperCase()}`, droneName: 'Drone' }]));
  const channels = new Map<string, { name: string; members: Map<string, Subscription> }>();
  const posts: Array<{ chatId: string; channelId: string; text: string }> = [];
  let nextChannel = 1;
  const channelPort: TopicChannelPort = {
    create: async (name) => {
      const id = `ch${nextChannel++}`;
      channels.set(id, { name, members: new Map() });
      return { id, name };
    },
    exists: (id) => channels.has(id),
    name: (id) => channels.get(id)?.name ?? null,
    rename: async (id, name) => { channels.get(id)!.name = name; },
    // As the real port: the Topic service applies its own decisions, without its channel rules.
    addMembers: async (id, chatIds) => {
      for (const chatId of chatIds) if (!channels.get(id)!.members.has(chatId)) channels.get(id)!.members.set(chatId, 'mentions');
    },
    removeMember: async (id, chatId) => {
      channels.get(id)!.members.delete(chatId);
    },
    memberIds: (id) => [...(channels.get(id)?.members.keys() ?? [])],
    members: (id) => [...(channels.get(id)?.members ?? [])].map(([chatId, subscription]) => ({ chatId, subscription })),
    setSubscription: async (id, chatId, mode) => { channels.get(id)!.members.set(chatId, mode); },
    postAsChat: async (chat, channelId, text) => { posts.push({ chatId: chat.chatId, channelId, text }); },
    delete: async (id) => { channels.delete(id); },
  };
  const trashedChats = new Set<string>();
  const trashedWorkspaces = new Set<string>();
  let trashRecords: Record<string, any> = {};
  let pendingChats: any[] = [];
  const archived: any[] = [];
  const workspaces = new Map<string, { id: string; name: string; root: string; missing: boolean }>();
  let nextWorkspace = 1;
  /** Each chat's access by workspace id, as its Workspaces picker holds it. */
  const access = new Map<string, Map<string, Permissions>>();
  let storedSettings: TopicSettings = { ...DEFAULT_TOPIC_SETTINGS, ...settings };
  const service: TopicService = new TopicService({
    topics,
    grants,
    channels: () => channelPort,
    workspaces: {
      createIn: async (name, parents) => {
        const workspace = { id: `w${nextWorkspace++}`, name, root: `/drone/${[...parents, name].join('/')}`, missing: false };
        workspaces.set(workspace.id, workspace);
        return workspace;
      },
      list: async () => [...workspaces.values()].filter((workspace) => !trashedWorkspaces.has(workspace.id)),
      trash: async (id) => { trashedWorkspaces.add(id); },
      restore: async (id) => { trashedWorkspaces.delete(id); },
      purge: async (id) => { workspaces.delete(id); return `/trash/${id}`; },
    },
    chats: {
      trash: async (chat) => { trashedChats.add(chat.chatId); },
      restore: async (chat) => { for (const [id, location] of chats) if (location.droneId === chat.droneId && location.chatName === chat.chatName) trashedChats.delete(id); },
    },
    trash: { read: async () => structuredClone(trashRecords), write: async (value) => { trashRecords = structuredClone(value); } },
    pending: { read: async () => structuredClone(pendingChats), write: async (value) => { pendingChats = structuredClone(value); } },
    chatIdOf: (droneId, chatName) => [...chats.values()].find((chat) => chat.droneId === droneId && chat.chatName === chatName)?.chatId ?? null,
    archive: async (input) => { archived.push(input); },
    access: {
      reconcile: async (chat, workspaceId, decide) => {
        const byWorkspace = access.get(chat.chatId) ?? new Map<string, Permissions>();
        access.set(chat.chatId, byWorkspace);
        const next = decide(byWorkspace.get(workspaceId) ?? null);
        if (next) byWorkspace.set(workspaceId, next);
        else byWorkspace.delete(workspaceId);
      },
      accessByWorkspace: async (chat) => new Map(access.get(chat.chatId) ?? []),
    },
    resolveChats: (ids) => new Map(ids.flatMap((id) => (chats.has(id) ? [[id, chats.get(id)!] as const] : []))),
    settings: { read: async () => storedSettings, write: async (value) => { storedSettings = value; } },
  });
  const views = new TopicViews({
    service,
    channels: () => channelPort,
    workspaces: { createIn: async () => { throw new Error('unused'); }, list: async () => [...workspaces.values()] },
    access: { reconcile: async () => {}, accessByWorkspace: async (chat) => new Map(access.get(chat.chatId) ?? []) },
    resolveChats: (ids) => new Map(ids.flatMap((id) => (chats.has(id) ? [[id, chats.get(id)!] as const] : []))),
  });
  const accessOf = (chatId: string, workspaceId: string) => access.get(chatId)?.get(workspaceId) ?? null;
  const setAccess = (chatId: string, workspaceId: string, permissions: Permissions | null) => {
    const byWorkspace = access.get(chatId) ?? new Map<string, Permissions>();
    access.set(chatId, byWorkspace);
    if (permissions) byWorkspace.set(workspaceId, permissions);
    else byWorkspace.delete(workspaceId);
  };
  return { service, views, topics, state: () => topicsState, channels, workspaces, accessOf, setAccess, posts, chats, trashedChats, trashedWorkspaces, archived };
}

const RW = { read: true, write: true, execute: false };
const R = { read: true, write: false, execute: false };

describe('Topics', () => {
  test('a new full Topic owns a default channel and workspace; chats join as linked members with read access', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'Timeline Editor', full: true, chatIds: ['a', 'b'] });
    await hub.service.settled();
    expect(topic.defaultChannelId).toBe('ch1');
    expect(topic.defaultWorkspaceId).toBe('w1');
    expect(hub.channels.get('ch1')!.name).toBe('timeline-editor');
    expect(hub.workspaces.get('w1')!.root).toBe('/drone/topics/Timeline Editor/Timeline Editor');
    expect(hub.state().owners.channels).toEqual({ ch1: topic.id });
    expect(hub.state().owners.workspaces).toEqual({ w1: topic.id });
    expect([...hub.channels.get('ch1')!.members]).toEqual([['a', 'mentions'], ['b', 'mentions']]);
    expect(hub.accessOf('a', 'w1')).toEqual(R);
    expect(hub.accessOf('b', 'w1')).toEqual(R);
  });

  test('owned members get read and write, and every owned workspace, including ones made later', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    await hub.service.addMembers(topic.id, ['a'], { owned: true });
    await hub.service.addMembers(topic.id, ['b'], { owned: false });
    await hub.service.settled();
    expect(hub.accessOf('a', 'w1')).toEqual(RW);
    expect(hub.accessOf('b', 'w1')).toEqual(R);
    const notes = await hub.service.createWorkspace(topic.id, 'Notes');
    await hub.service.settled();
    expect(hub.accessOf('a', notes.id)).toEqual(RW);
    expect(hub.accessOf('b', notes.id)).toEqual(R);
    expect(hub.workspaces.get(notes.id)!.root).toBe('/drone/topics/T/Notes');
  });

  test('a linked member leaving loses the channels and the Topic grants, but keeps access it had by hand', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true, chatIds: ['a', 'b'] });
    await hub.service.settled();
    const extra = await hub.service.createChannel(topic.id, 'ui', ['a']);
    await hub.service.settled();
    // The user gives b write access by hand while it is a member.
    hub.setAccess('b', 'w1', RW);
    await hub.service.removeMember(topic.id, 'a');
    await hub.service.removeMember(topic.id, 'b');
    await hub.service.settled();
    expect(hub.channels.get('ch1')!.members.size).toBe(0);
    expect(hub.channels.get(extra.id)!.members.size).toBe(0);
    expect(hub.accessOf('a', 'w1')).toBeNull();
    expect(hub.accessOf('b', 'w1')).toEqual(RW);
  });

  test('access a chat had before joining comes back when it leaves', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    hub.setAccess('a', 'w1', { read: true, write: false, execute: true });
    await hub.service.addMembers(topic.id, ['a'], { owned: true });
    await hub.service.settled();
    expect(hub.accessOf('a', 'w1')).toEqual({ read: true, write: true, execute: true });
    await hub.service.moveToTopic('chats', 'a', (await hub.service.createTopic({ name: 'Other', full: false })).id);
    await hub.service.removeMember(topic.id, 'a');
    await hub.service.settled();
    expect(hub.accessOf('a', 'w1')).toEqual({ read: true, write: false, execute: true });
  });

  test('two Topics granting the same workspace: leaving one keeps the other', async () => {
    const hub = fixture();
    const first = await hub.service.createTopic({ name: 'One', full: true, chatIds: ['a'] });
    const second = await hub.service.createTopic({ name: 'Two', full: true, chatIds: ['a'] });
    await hub.service.moveToTopic('workspaces', 'w1', second.id).catch((error) => {
      // A default workspace stays with its Topic.
      expect(String(error.message)).toContain('default workspace');
    });
    const shared = await hub.service.createWorkspace(first.id, 'Shared');
    await hub.service.settled();
    await hub.service.setMemberAccess(first.id, 'a', shared.id, 'write');
    expect(hub.accessOf('a', shared.id)).toEqual(RW);
    await hub.service.removeMember(second.id, 'a');
    await hub.service.settled();
    expect(hub.accessOf('a', shared.id)).toEqual(RW);
  });

  test('an owned member cannot simply leave; moved to another Topic, the first keeps it as linked', async () => {
    const hub = fixture();
    const first = await hub.service.createTopic({ name: 'One', full: true });
    await hub.service.addMembers(first.id, ['a'], { owned: true });
    await expect(hub.service.removeMember(first.id, 'a')).rejects.toThrow('belongs to this Topic');
    const second = await hub.service.createTopic({ name: 'Two', full: true });
    await hub.service.moveToTopic('chats', 'a', second.id);
    await hub.service.settled();
    expect(hub.state().owners.chats.a).toBe(second.id);
    expect(topicMemberChatIds(hub.state().topics.find((topic) => topic.id === first.id)!)).toEqual(['a']);
    await hub.service.removeMember(first.id, 'a');
    await hub.service.settled();
    expect(hub.channels.get('ch1')!.members.has('a')).toBe(false);
    expect(hub.channels.get('ch2')!.members.has('a')).toBe(true);
  });

  test('a canvas Delete of an owned chat card is refused', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    await hub.service.addMembers(topic.id, ['a'], { owned: true });
    await expect(hub.topics.apply([{ type: 'remove-items', container: { topicId: topic.id }, keys: ['chat\u0000d1\u0000a'] }]))
      .rejects.toThrow('belongs to');
  });

  test('a chat added to a Topic channel from outside joins the Topic; the default channel keeps its members', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true, chatIds: ['a'] });
    await hub.service.settled();
    const ui = await hub.service.createChannel(topic.id, 'ui');
    await hub.service.beforeChannelMembersAdded(ui.id, ['c'], { kind: 'user' });
    await hub.service.settled();
    expect(topicMemberChatIds(hub.state().topics[0]!)).toEqual(['a', 'c']);
    expect(hub.channels.get('ch1')!.members.has('c')).toBe(true);
    expect(await hub.service.channelLeaveBlocker('ch1', 'a')).toContain('default channel');
    expect(await hub.service.channelLeaveBlocker(ui.id, 'a')).toBeNull();
    expect(await hub.service.channelDeleteBlocker('ch1')).toContain('default channel');
  });

  test('agents add to full Topics they are in, at the linked level, and the user is told', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true, chatIds: ['a'] });
    await hub.service.settled();
    const actorA = { kind: 'chat' as const, chatId: 'a', droneId: 'd1', chatName: 'Chat A' };
    const actorE = { kind: 'chat' as const, chatId: 'e', droneId: 'd1', chatName: 'Chat E' };
    await expect(hub.service.addMembers(topic.id, ['b'], { owned: false }, actorE)).rejects.toThrow('Only members');
    await expect(hub.service.addMembers(topic.id, ['b'], { owned: true }, actorA)).rejects.toThrow('Only the user');
    await hub.service.addMembers(topic.id, ['b'], { owned: false }, actorA);
    await hub.service.settled();
    expect(hub.accessOf('b', 'w1')).toEqual(R);
    expect(hub.posts).toEqual([{ chatId: 'a', channelId: 'ch1', text: 'I added Chat B to the Topic T.' }]);
    // It may take off what it added, nothing else.
    await expect(hub.service.removeMember(topic.id, 'a', actorA)).rejects.toThrow('only take off what it added');
    await hub.service.removeMember(topic.id, 'b', actorA);
    await expect(hub.topics.apply([{ type: 'rename', topicId: topic.id, name: 'X' }], actorA)).rejects.toThrow('not change them');
  });

  test('plain Topics work as canvas topics did; setting one up makes its chats members', async () => {
    const hub = fixture();
    await hub.topics.apply([{ type: 'create', id: 'p', name: 'Plain', items: [{ kind: 'chat', droneId: 'd1', chatName: 'Chat A', chatId: 'a' }] }]);
    const actorE = { kind: 'chat' as const, chatId: 'e', droneId: 'd1', chatName: 'Chat E' };
    await hub.topics.apply([{ type: 'add-items', container: { topicId: 'p' }, items: [{ kind: 'chat', droneId: 'd1', chatName: 'Chat B', chatId: 'b' }] }], actorE);
    await hub.service.settled();
    expect(hub.channels.size).toBe(0);
    await hub.service.setUp('p');
    await hub.service.settled();
    expect([...hub.channels.get('ch1')!.members.keys()]).toEqual(['a', 'b']);
    expect(hub.accessOf('a', 'w1')).toEqual(R);
    // Items carry who added them.
    expect(hub.state().topics[0]!.items.find((item) => item.kind === 'chat' && item.chatId === 'b')!.addedBy).toBe('e');
  });

  test("a chat made by a member joins the creator's home Topic as owned; clones join the source's", async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    await hub.service.addMembers(topic.id, ['a'], { owned: true });
    expect(await hub.service.chatCreated({ fromChatId: 'a', chatId: 'b', via: 'created' })).toBe(topic.id);
    expect(await hub.service.chatCreated({ fromChatId: 'b', chatId: 'c', via: 'cloned' })).toBe(topic.id);
    expect(await hub.service.chatCreated({ fromChatId: 'e', chatId: 'd', via: 'created' })).toBeNull();
    await hub.service.settled();
    expect(ownedBy(hub.state().owners, 'chats', topic.id).sort()).toEqual(['a', 'b', 'c']);
    expect(hub.accessOf('c', 'w1')).toEqual(RW);
  });

  test('a linked chat chooses its home Topic; deleting a Topic leaves its channels, workspaces and access in place', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true, chatIds: ['a'] });
    await hub.service.setHome('a', topic.id);
    expect(hub.state().homes.a).toBe(topic.id);
    await hub.service.settled();
    await hub.topics.apply([{ type: 'delete', topicId: topic.id }]);
    await hub.service.settled();
    expect(hub.state().homes).toEqual({});
    expect(hub.state().owners.channels).toEqual({});
    expect(hub.channels.get('ch1')!.members.has('a')).toBe(true);
    expect(hub.accessOf('a', 'w1')).toEqual(R);
  });

  test('the detail view shows members, owned or linked, with their channels and access', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true, chatIds: ['b'] });
    await hub.service.addMembers(topic.id, ['a'], { owned: true });
    await hub.service.settled();
    const detail = await hub.views.detail(topic.id);
    expect(detail.full).toBe(true);
    expect(detail.channels).toEqual([{ id: 'ch1', name: 't', default: true, memberCount: 2 }]);
    expect(detail.workspaces.map((workspace) => [workspace.id, workspace.owned, workspace.default])).toEqual([['w1', true, true]]);
    const a = detail.members.find((member) => member.chatId === 'a')!;
    expect(a.owned).toBe(true);
    expect(a.home).toBe(true);
    expect(a.channels).toEqual({ ch1: 'mentions' });
    expect(a.workspaces.w1).toEqual({ access: RW, topicLevel: 'write', otherSource: false });
    const mine = await hub.views.mine('a');
    expect(mine).toEqual([{ id: topic.id, name: 'T', home: true, owned: true, memberCount: 2 }]);
    const agent = await hub.views.forAgent('T', 'b');
    expect(agent.workspaces).toEqual([{ id: 'host:workspace-w1', name: 'T', owned: true, default: true, access: R }]);
    await expect(hub.views.forAgent('T', 'e')).rejects.toThrow();
  });

  test('trash takes members out and keeps what they had; restore puts it all back', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true, chatIds: ['b'] });
    await hub.service.addMembers(topic.id, ['a'], { owned: true });
    await hub.service.settled();
    const ui = await hub.service.createChannel(topic.id, 'ui', ['b']);
    await hub.service.settled();
    hub.channels.get(ui.id)!.members.set('b', 'all');
    await hub.service.setMemberAccess(topic.id, 'b', 'w1', 'write');
    expect(await hub.service.trashTopic(topic.id)).toEqual({ trashed: true });
    expect(hub.state().topics[0]!.trashedAt).toBeTruthy();
    expect(hub.channels.get('ch1')!.members.size).toBe(0);
    expect(hub.channels.get(ui.id)!.members.size).toBe(0);
    expect(hub.accessOf('a', 'w1')).toBeNull();
    expect(hub.accessOf('b', 'w1')).toBeNull();
    expect([...hub.trashedChats]).toEqual(['a']);
    expect([...hub.trashedWorkspaces]).toEqual(['w1']);
    await hub.service.restoreTopic(topic.id);
    await hub.service.settled();
    expect(hub.state().topics[0]!.trashedAt).toBeUndefined();
    expect([...hub.trashedChats]).toEqual([]);
    expect([...hub.trashedWorkspaces]).toEqual([]);
    expect(hub.channels.get(ui.id)!.members.get('b')).toBe('all');
    expect([...hub.channels.get('ch1')!.members.keys()].sort()).toEqual(['a', 'b']);
    expect(hub.accessOf('b', 'w1')).toEqual(RW);
    expect(hub.accessOf('a', 'w1')).toEqual(RW);
  });

  test('Keep chats leaves the owned chats out of trash, in no topic', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    await hub.service.addMembers(topic.id, ['a'], { owned: true });
    await hub.service.trashTopic(topic.id, { keepChats: true });
    expect([...hub.trashedChats]).toEqual([]);
    expect(hub.state().owners.chats).toEqual({});
    expect(topicMemberChatIds(hub.state().topics[0]!)).toEqual([]);
  });

  test('deleting a trashed topic for good archives it and deletes its channels; a plain topic is deleted at once', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true, chatIds: ['a'] });
    await hub.service.settled();
    await expect(hub.service.deleteForever(topic.id)).rejects.toThrow('trash first');
    await hub.service.trashTopic(topic.id);
    await hub.service.deleteForever(topic.id);
    expect(hub.state().topics).toEqual([]);
    expect(hub.channels.has('ch1')).toBe(false);
    expect(hub.archived).toHaveLength(1);
    expect(hub.archived[0].channelIds).toEqual(['ch1']);
    expect(hub.archived[0].workspaceFolders).toEqual([{ id: 'w1', name: 'T', path: '/trash/w1' }]);
    const plain = await hub.service.createTopic({ name: 'P', full: false });
    expect(await hub.service.trashTopic(plain.id)).toEqual({ trashed: false });
    expect(hub.state().topics).toEqual([]);
  });

  test('a deleted drone takes its chats out of the topics that owned them; topics keep working', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    await hub.service.addMembers(topic.id, ['a'], { owned: true });
    await hub.topics.apply([{ type: 'forget', droneIds: ['d1'] }]);
    expect(hub.state().owners.chats).toEqual({});
    await hub.topics.apply([{ type: 'rename', topicId: topic.id, name: 'Renamed' }]);
    expect(hub.state().topics[0]!.name).toBe('Renamed');
  });

  test('a chat added and removed at once ends up out, and its effects never wait on themselves', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    await Promise.all([
      hub.service.addMembers(topic.id, ['c'], { owned: false }),
    ]);
    await hub.service.removeMember(topic.id, 'c');
    await hub.service.settled();
    expect(topicMemberChatIds(hub.state().topics[0]!)).toEqual([]);
    expect(hub.channels.get('ch1')!.members.has('c')).toBe(false);
    expect(hub.accessOf('c', 'w1')).toBeNull();
  });

  test('a linked member moved into the topic gets the owned access; deleted channel members are skipped', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true, chatIds: ['b'] });
    await hub.service.settled();
    expect(hub.accessOf('b', 'w1')).toEqual(R);
    await hub.service.moveToTopic('chats', 'b', topic.id);
    await hub.service.settled();
    expect(hub.accessOf('b', 'w1')).toEqual(RW);
    // A channel whose member chat was deleted becomes a topic all the same.
    const loose = { id: 'chX', name: 'loose', members: new Map([['a', 'mentions' as const], ['gone', 'mentions' as const]]) };
    hub.channels.set(loose.id, { name: loose.name, members: loose.members });
    const fromChannel = await hub.service.createTopic({ name: 'Loose', full: true, fromChannelId: 'chX' });
    expect(topicMemberChatIds(fromChannel)).toEqual(['a']);
  });

  test('a container chat started from a topic joins it, owned, once its drone has made it', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    await hub.service.addPendingChat(topic.id, { droneId: 'd2', chatName: 'default' });
    expect(topicMemberChatIds(hub.state().topics[0]!)).toEqual([]);
    hub.chats.set('n', { chatId: 'n', droneId: 'd2', chatName: 'default', droneName: 'New' });
    await hub.service.chatWritten('d2', 'other', 'x');
    await hub.service.chatWritten('d2', 'default', 'n');
    await hub.service.settled();
    expect(hub.state().owners.chats).toEqual({ n: topic.id });
    expect(hub.accessOf('n', 'w1')).toEqual(RW);
    expect(await hub.service.hasPendingChats()).toBe(false);
  });

  test('waiting for container chats: concurrent adds and joins lose nothing and join once', async () => {
    const hub = fixture();
    const topic = await hub.service.createTopic({ name: 'T', full: true });
    hub.chats.set('n', { chatId: 'n', droneId: 'd2', chatName: 'default', droneName: 'New' });
    await Promise.all([
      hub.service.addPendingChat(topic.id, { droneId: 'd3', chatName: 'default' }),
      hub.service.chatWritten('d2', 'default', 'n'),
      hub.service.addPendingChat(topic.id, { droneId: 'd4', chatName: 'default' }),
      hub.service.chatWritten('d2', 'default', 'n'),
    ]);
    await hub.service.settled();
    expect(await hub.service.hasPendingChats()).toBe(true);
    hub.chats.set('m', { chatId: 'm', droneId: 'd3', chatName: 'default', droneName: 'Three' });
    hub.chats.set('o', { chatId: 'o', droneId: 'd4', chatName: 'default', droneName: 'Four' });
    await Promise.all([hub.service.chatWritten('d3', 'default', 'm'), hub.service.chatWritten('d4', 'default', 'o')]);
    await hub.service.settled();
    expect(Object.keys(hub.state().owners.chats).sort()).toEqual(['m', 'o']);
    expect(await hub.service.hasPendingChats()).toBe(false);
  });
});
