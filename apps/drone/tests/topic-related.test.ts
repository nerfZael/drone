import { describe, expect, test } from 'bun:test';
import { emptyTopicOwners, type CanvasTopicsState } from '@drone/hub-model';
import { thingRelated } from '../src/hub/topics/topic-related';

const state: CanvasTopicsState = {
  topics: [
    { id: 't', name: 'T', repoPath: '', createdAt: '', defaultChannelId: 'ch', defaultWorkspaceId: 'w1', items: [{ kind: 'workspace', browseId: 'host:workspace-w1', name: 'T' }] },
    { id: 'u', name: 'U', repoPath: '', createdAt: '', items: [{ kind: 'workspace', browseId: 'host:workspace-w1', name: 'T' }] },
    { id: 'gone', name: 'Gone', repoPath: '', createdAt: '', trashedAt: 'x', items: [{ kind: 'workspace', browseId: 'host:workspace-w1', name: 'T' }] },
  ],
  groupItems: {},
  owners: { ...emptyTopicOwners(), channels: { ch: 't' }, workspaces: { w1: 't' } },
  homes: {},
};
const base = {
  service: { state: async () => state } as any,
  channels: {
    exists: (id: string) => id === 'ch',
    members: () => [{ chatId: 'a', subscription: 'mentions' as const }, { chatId: 'gone', subscription: 'all' as const }],
  } as any,
  resolveChats: (ids: string[]) => new Map(ids.filter((id) => id !== 'gone').map((id) => [id, { chatId: id, droneId: 'd', chatName: id.toUpperCase() }])),
};

describe('Related beside workspaces, channels and change requests', () => {
  test('a workspace: the live topics owning or linking it, and the chats that can use it, writers first', async () => {
    const related = await thingRelated({
      ...base,
      kind: 'workspace',
      id: 'host:workspace-w1',
      workspaceUsers: () => [
        { chatId: 'b', droneId: 'd', chatName: 'B', write: false },
        { chatId: 'a', droneId: 'd', chatName: 'A', write: true },
      ],
    });
    expect(related.topics).toEqual([{ id: 't', name: 'T', owned: true }, { id: 'u', name: 'U', owned: false }]);
    expect(related.chats.map((chat) => [chat.chatName, chat.note])).toEqual([['A', 'read & write'], ['B', 'read']]);
  });

  test("a channel: its topic and its members that still exist", async () => {
    const related = await thingRelated({ ...base, kind: 'channel', id: 'ch' });
    expect(related.topics).toEqual([{ id: 't', name: 'T', owned: true }]);
    expect(related.chats.map((chat) => [chat.chatName, chat.note])).toEqual([['A', 'mentions']]);
  });

  test('a change request: the topics listing it, its author and branches', async () => {
    const related = await thingRelated({
      ...base,
      kind: 'change-request',
      id: '7',
      changeRequests: () => [{ id: 'r', number: 7, title: 'X', status: 'open', droneId: 'd', droneName: 'D', chatId: 'a', chatName: 'A', repoRoot: '/r', source: { branch: 'feat/x' }, destinationBranch: 'main', createdAt: '', updatedAt: '' }],
      topicChangeRequests: async (topicId) => (topicId === 't' ? [{ number: 7 }] : []),
    });
    expect(related.topics).toEqual([{ id: 't', name: 'T', owned: false }]);
    expect(related.chats.map((chat) => [chat.chatName, chat.note])).toEqual([['A', 'opened it']]);
    expect(related.details).toEqual([{ label: 'Branch', value: 'feat/x' }, { label: 'Into', value: 'main' }]);
  });
});
