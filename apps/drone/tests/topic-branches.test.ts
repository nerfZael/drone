import { describe, expect, test } from 'bun:test';
import { emptyTopicOwners, type CanvasTopicsState } from '@drone/hub-model';
import { appendBranchHistory, chatBranches } from '../src/hub/topics/topic-branches';
import { TopicViews } from '../src/hub/topics/topic-views';

describe('branch history', () => {
  test('a reported branch is added once, seen again later, and stays after the chat moves on', () => {
    let history = appendBranchHistory(undefined, { path: '/wt/a', branch: 'feat/a' }, '2026-11-01T00:00:00Z');
    history = appendBranchHistory(history, { path: '/wt/b', branch: 'feat/b' }, '2026-11-02T00:00:00Z');
    history = appendBranchHistory(history, { path: '/wt/a2', branch: 'feat/a' }, '2026-11-03T00:00:00Z');
    expect(history).toEqual([
      { branch: 'feat/a', path: '/wt/a2', firstSeen: '2026-11-01T00:00:00Z', lastSeen: '2026-11-03T00:00:00Z' },
      { branch: 'feat/b', path: '/wt/b', firstSeen: '2026-11-02T00:00:00Z', lastSeen: '2026-11-02T00:00:00Z' },
    ]);
    expect(appendBranchHistory(history, { path: '/repo', branch: null })).toEqual(history);
    expect(chatBranches({ branchHistory: history, currentWorktree: { path: '/wt/b', branch: 'feat/b' } })).toEqual([
      { branch: 'feat/a', path: '/wt/a2', current: false },
      { branch: 'feat/b', path: '/wt/b', current: true },
    ]);
    expect(chatBranches({ currentWorktree: { path: '/wt/c', branch: 'feat/c' } })).toEqual([{ branch: 'feat/c', path: '/wt/c', current: true }]);
  });

  test("a topic's branches: repository and name, the chats in each, and its change request", async () => {
    const state: CanvasTopicsState = {
      topics: [{
        id: 't', name: 'T', repoPath: '', createdAt: '', defaultChannelId: 'ch', defaultWorkspaceId: 'w',
        items: [
          { kind: 'chat', droneId: 'd', chatName: 'A', chatId: 'a' },
          { kind: 'chat', droneId: 'd', chatName: 'B', chatId: 'b' },
          { kind: 'worktree', droneId: 'd', path: '/x/wt', branch: 'feat/x' },
        ],
      }],
      groupItems: {},
      owners: emptyTopicOwners(),
      homes: {},
    };
    const views = new TopicViews({
      service: { state: async () => state } as any,
      channels: () => null,
      workspaces: { createIn: async () => { throw new Error('unused'); }, list: async () => [] },
      access: { reconcile: async () => {}, accessByWorkspace: async () => new Map() },
      resolveChats: (ids) => new Map(ids.map((id) => [id, { chatId: id, droneId: 'd', chatName: id.toUpperCase() }])),
      memberBranches: async () => [
        { repoRoot: '/repo', branch: 'feat/a', path: '/wt/a', chatId: 'a', droneId: 'd', current: true },
        { repoRoot: '/repo', branch: 'feat/a', path: '/wt/a-old', chatId: 'b', droneId: 'd', current: false },
        { repoRoot: '/other', branch: 'feat/a', path: '/o/a', chatId: 'b', droneId: 'd', current: false },
      ],
      changeRequests: () => [
        { id: 'r1', number: 7, title: 'A', status: 'merged', droneId: 'd', droneName: 'D', chatId: null, chatName: '', repoRoot: '/repo', source: { branch: 'feat/a' }, destinationBranch: 'main', createdAt: '1', updatedAt: '1' },
        { id: 'r2', number: 9, title: 'A again', status: 'open', droneId: 'd', droneName: 'D', chatId: null, chatName: '', repoRoot: '/repo', source: { branch: 'feat/a' }, destinationBranch: 'main', createdAt: '2', updatedAt: '2' },
      ],
    });
    const branches = await views.branches('t');
    expect(branches.map((branch) => [branch.repoRoot, branch.branch, branch.path, branch.chats.map((chat) => chat.chatId), branch.request?.number ?? null, branch.added])).toEqual([
      ['/repo', 'feat/a', '/wt/a', ['a', 'b'], 9, false],
      ['/other', 'feat/a', '/o/a', ['b'], null, false],
      ['', 'feat/x', '/x/wt', [], null, true],
    ]);
    // A change request from a member's branch (same repository) is the topic's.
    const requests = await views.changeRequests('t');
    expect(requests.map((request) => [request.number, request.via])).toEqual([[9, 'branch'], [7, 'branch']]);
  });
});
