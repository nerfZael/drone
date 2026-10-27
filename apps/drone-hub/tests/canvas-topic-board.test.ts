import { describe, expect, test } from 'bun:test';
import { applyCanvasTopicsChange, canvasGroupKey, normalizeCanvasTopicsState, type CanvasTopicItem } from '@drone/hub-model';
import { createCanvasChatNodeId, createCanvasDroneNodeId } from '../src/droneHub/app/app-config';
import { buildTopicBoard, planTopicBoardRemoval } from '../src/droneHub/canvas/topic-board';
import { groupKeyOf, parseGroupKey, parseTopicItemNodeId, topicItemNodeId } from '../src/droneHub/canvas/topic-items';
import type { DroneSummary } from '../src/droneHub/types';

const drone = (id: string, chats: string[], extra: Partial<DroneSummary> = {}) =>
  ({ id, name: id.toUpperCase(), chats, repoPath: '/repo', group: null, ...extra }) as unknown as DroneSummary;

describe('topic board', () => {
  const droneById = {
    alpha: drone('alpha', ['default', 'plan', 'review'], { chatIds: { default: 'a0', plan: 'a1', review: 'a2' } }),
    beta: drone('beta', ['default'], { group: 'Team/Web' }),
    gamma: drone('gamma', ['default'], { group: 'Team' }),
  };

  test('a drone with its chats shows every chat as a card; without them, as squares', () => {
    const live = buildTopicBoard({ items: [{ kind: 'drone', droneId: 'alpha', withChats: true }], group: null, droneById });
    expect(live.cards.map((card) => card.nodeId)).toEqual([
      createCanvasDroneNodeId('alpha'),
      createCanvasChatNodeId('alpha', 'default'),
      createCanvasChatNodeId('alpha', 'plan'),
      createCanvasChatNodeId('alpha', 'review'),
    ]);
    expect(live.cards[1]!.via).toBe('with-drone');
    const alone = buildTopicBoard({ items: [{ kind: 'drone', droneId: 'alpha', withChats: false }], group: null, droneById });
    expect(alone.cards).toHaveLength(1);
    expect(alone.squaresByDroneNodeId[createCanvasDroneNodeId('alpha')]).toEqual(['default', 'plan', 'review']);
  });

  test('a chat with its drone but not its other chats: the chat is a card, the rest squares', () => {
    const board = buildTopicBoard({
      items: [
        { kind: 'chat', droneId: 'alpha', chatName: 'plan', chatId: 'a1' },
        { kind: 'drone', droneId: 'alpha', withChats: false },
      ],
      group: null,
      droneById,
    });
    expect(board.cards.map((card) => card.label)).toEqual(['plan', 'ALPHA']);
    expect(board.squaresByDroneNodeId[createCanvasDroneNodeId('alpha')]).toEqual(['default', 'review']);
  });

  test('a chat item follows its chat through a rename by its id', () => {
    const renamed = { ...droneById, alpha: drone('alpha', ['default', 'roadmap'], { chatIds: { default: 'a0', roadmap: 'a1' } }) };
    const board = buildTopicBoard({ items: [{ kind: 'chat', droneId: 'alpha', chatName: 'plan', chatId: 'a1' }], group: null, droneById: renamed });
    expect(board.cards.map((card) => card.nodeId)).toEqual([createCanvasChatNodeId('alpha', 'roadmap')]);
  });

  test('Delete on a chat that came with its drone keeps the others as cards and makes it a square', () => {
    const board = buildTopicBoard({ items: [{ kind: 'drone', droneId: 'alpha', withChats: true }], group: null, droneById });
    const plan = planTopicBoardRemoval(board, [createCanvasChatNodeId('alpha', 'plan')]);
    expect(plan.remove).toEqual([]);
    expect(plan.add).toEqual([
      { kind: 'drone', droneId: 'alpha', withChats: false },
      { kind: 'chat', droneId: 'alpha', chatName: 'default', chatId: 'a0' },
      { kind: 'chat', droneId: 'alpha', chatName: 'review', chatId: 'a2' },
    ]);
    // The drone going too takes its chats with it.
    const both = planTopicBoardRemoval(board, [createCanvasDroneNodeId('alpha'), createCanvasChatNodeId('alpha', 'plan')]);
    expect(both.add).toEqual([]);
    expect(both.remove).toEqual([{ kind: 'drone', droneId: 'alpha', withChats: true }]);
  });

  test('inside a drone group: its drones and subgroups are its own members, added items beside them', () => {
    const group = { kind: 'drone-group' as const, repoPath: '/repo', path: 'Team', label: 'Team' };
    const file: CanvasTopicItem = { kind: 'file', browseId: 'host:x', path: '/notes/plan.md', directory: false };
    const board = buildTopicBoard({ items: [file], group, droneById });
    expect(board.cards.map((card) => [card.label, card.via])).toEqual([
      ['GAMMA', 'member'],
      ['Web', 'member'],
      ['plan.md', 'item'],
    ]);
    const plan = planTopicBoardRemoval(board, board.cards.map((card) => card.nodeId));
    expect(plan.moveOut.map((item) => item.kind)).toEqual(['drone', 'drone-group']);
    expect(plan.remove).toEqual([file]);
  });

  test('inside a chat group: its chats and subgroups', () => {
    const group = { kind: 'chat-group' as const, droneId: 'alpha', path: 'Work' };
    const board = buildTopicBoard({
      items: [],
      group,
      droneById,
      chatLayout: {
        sidebarChatGroupPathsByDrone: { alpha: ['Work', 'Work/Old'] },
        sidebarChatGroupByChat: { 'chat:alpha:plan': 'Work', 'chat:alpha:review': 'Work/Old' },
        sidebarChatNodeOrderByParent: {},
      },
    });
    expect(board.cards.map((card) => card.label)).toEqual(['plan', 'Old']);
  });

  test('card ids name their items and group keys their groups', () => {
    const items: CanvasTopicItem[] = [
      { kind: 'drone-group', repoPath: '/repo', path: 'Team/Web', label: 'Web' },
      { kind: 'chat-group', droneId: 'alpha', path: 'a::b' },
      { kind: 'file', browseId: 'host:x', path: '/a b/c::d.md', directory: false },
      { kind: 'worktree', droneId: 'alpha', path: '/w/feat', branch: null },
    ];
    for (const item of items) {
      const parsed = parseTopicItemNodeId(topicItemNodeId(item));
      expect(parsed && topicItemNodeId(parsed)).toBe(topicItemNodeId(item));
    }
    const group = items[0] as Extract<CanvasTopicItem, { kind: 'drone-group' }>;
    expect(parseGroupKey(canvasGroupKey(group))).toMatchObject({ kind: 'drone-group', repoPath: '/repo', path: 'Team/Web' });
  });
});

describe('topic changes', () => {
  const empty = normalizeCanvasTopicsState({});
  test('a chat kept by name and the same chat by ID are one item, so one Delete takes it off', () => {
    let state = applyCanvasTopicsChange(empty, { type: 'create', id: 't', createdAt: '', items: [{ kind: 'chat', droneId: 'a', chatName: 'plan', chatId: null }] });
    state = applyCanvasTopicsChange(state, { type: 'add-items', container: { topicId: 't' }, items: [{ kind: 'chat', droneId: 'a', chatName: 'plan', chatId: 'p1' }] });
    expect(state.topics[0]!.items).toEqual([{ kind: 'chat', droneId: 'a', chatName: 'plan', chatId: 'p1' }]);
  });

  test('topics saved with drones become drone items with their chats', () => {
    const state = normalizeCanvasTopicsState({ topics: [{ id: 't', name: 'Auth', droneIds: ['alpha'], repoPath: '/r' }] });
    expect(state.topics[0]!.items).toEqual([{ kind: 'drone', droneId: 'alpha', withChats: true }]);
  });

  test('adding an item that is there updates it in place; removing and forgetting', () => {
    let state = applyCanvasTopicsChange(empty, { type: 'create', id: 't', createdAt: '' });
    expect(state.topics[0]!.name).toBe('Topic 1');
    const container = { topicId: 't' };
    state = applyCanvasTopicsChange(state, { type: 'add-items', container, items: [
      { kind: 'drone', droneId: 'alpha', withChats: true },
      { kind: 'chat', droneId: 'beta', chatName: 'x', chatId: 'b1' },
    ] });
    state = applyCanvasTopicsChange(state, { type: 'add-items', container, items: [{ kind: 'drone', droneId: 'alpha', withChats: false }] });
    expect(state.topics[0]!.items).toEqual([
      { kind: 'drone', droneId: 'alpha', withChats: false },
      { kind: 'chat', droneId: 'beta', chatName: 'x', chatId: 'b1' },
    ]);
    const same = applyCanvasTopicsChange(state, { type: 'add-items', container, items: [{ kind: 'drone', droneId: 'alpha', withChats: false }] });
    expect(same).toBe(state);
    const groupKey = canvasGroupKey({ kind: 'chat-group', droneId: 'alpha', path: 'Work' });
    state = applyCanvasTopicsChange(state, { type: 'add-items', container: { groupKey }, items: [{ kind: 'file', browseId: 'w', path: '/a', directory: false }] });
    expect(state.groupItems[groupKey]).toHaveLength(1);
    state = applyCanvasTopicsChange(state, { type: 'forget', droneIds: ['alpha'], chats: [{ droneId: 'beta', chatName: 'renamed', chatId: 'b1' }] });
    expect(state.topics[0]!.items).toEqual([]);
    expect(state.groupItems[groupKey]).toBeUndefined();
    expect(() => applyCanvasTopicsChange(state, { type: 'rename', topicId: 'gone', name: 'x' })).toThrow();
  });

  test('a topic remembers the drone its new chats go to, until that drone is deleted', () => {
    let state = applyCanvasTopicsChange(empty, { type: 'create', id: 't', repoPath: '/r', createdAt: '' });
    state = applyCanvasTopicsChange(state, { type: 'set-chat-drone', topicId: 't', droneId: 'alpha' });
    expect(state.topics[0]!.chatDroneId).toBe('alpha');
    expect(normalizeCanvasTopicsState(JSON.parse(JSON.stringify(state))).topics[0]!.chatDroneId).toBe('alpha');
    expect(applyCanvasTopicsChange(state, { type: 'set-chat-drone', topicId: 't', droneId: 'alpha' })).toBe(state);
    const cleared = applyCanvasTopicsChange(state, { type: 'set-chat-drone', topicId: 't', droneId: '' });
    expect('chatDroneId' in cleared.topics[0]!).toBe(false);
    state = applyCanvasTopicsChange(state, { type: 'forget', droneIds: ['alpha'] });
    expect('chatDroneId' in state.topics[0]!).toBe(false);
    expect(state.topics[0]!.repoPath).toBe('/r');
  });
});

describe('folders', () => {
  test('a folder lists its entries as its own members, and its key names it', () => {
    const group = { kind: 'folder' as const, browseId: 'host:w', path: '/notes', name: 'notes' };
    const board = buildTopicBoard({
      items: [], group, droneById: {},
      folderEntries: [{ path: '/notes/a.md', directory: false }, { path: '/notes/old', directory: true }],
    });
    expect(board.cards.map((card) => [card.label, card.via, (card.item as { directory?: boolean }).directory])).toEqual([
      ['a.md', 'member', false],
      ['old', 'member', true],
    ]);
    expect(parseGroupKey(groupKeyOf(group))).toEqual(group);
  });
});

describe('groups renamed in the sidebar', () => {
  test('a group card follows its group by id, and Delete still takes off the item as kept', () => {
    const droneById = { gamma: drone('gamma', ['default'], { group: 'Crew', groupId: 'g1' }) };
    const item: CanvasTopicItem = { kind: 'drone-group', repoPath: '/repo', path: 'Team', label: 'Team', groupId: 'g1' };
    const board = buildTopicBoard({ items: [item], group: null, droneById });
    expect(board.cards.map((card) => [card.label, (card.item as { path: string }).path])).toEqual([['Crew', 'Crew']]);
    expect(planTopicBoardRemoval(board, [board.cards[0]!.nodeId]).remove).toEqual([item]);
  });
});
