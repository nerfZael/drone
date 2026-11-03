import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyCanvasTopicsChange, emptyTopicOwners, type CanvasTopic, type CanvasTopicsState } from '@drone/hub-model';
import { CanvasTopicDeleteDialog } from '../src/droneHub/canvas/CanvasTopicSwitcher';
import { createCanvasChatNodeId, createCanvasDroneNodeId } from '../src/droneHub/app/app-config';
import { buildDroneBoardMembers, planTopicBoardPlacements } from '../src/droneHub/canvas/drone-board';
import { resetCanvasTopicsForTests, useCanvasTopicsStore } from '../src/droneHub/canvas/canvas-topics-store';
import { createTopic, deleteTopic, leaveMissingTopic, migrateLegacyTopics, pruneMissingTopicBoards, renameTopic } from '../src/droneHub/canvas/topic-items';
import { topicItemsFromDrag } from '../src/droneHub/canvas/topic-board';
import {
  EMPTY_CANVAS_BOARD,
  getCanvasBoardActions,
  groupBoardKey,
  topicBoardKey,
  useDroneCanvasStore,
} from '../src/droneHub/canvas/use-drone-canvas-store';

const store = () => useDroneCanvasStore.getState();
const hubTopic = (id: string) => useCanvasTopicsStore.getState().topics.find((item) => item.id === id);

/** The Hub's topic routes, kept in memory: changes are applied as the Hub applies them. */
function fakeHub() {
  let state: CanvasTopicsState = { topics: [], groupItems: {}, owners: emptyTopicOwners(), homes: {} };
  const posted: unknown[][] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const { changes } = JSON.parse(String(init.body));
      posted.push(changes);
      for (const change of changes) state = applyCanvasTopicsChange(state, change);
    }
    return Response.json({ ok: true, ...state });
  }) as typeof fetch;
  return { posted, state: () => state, restore: () => { globalThis.fetch = original; } };
}

let hub: ReturnType<typeof fakeHub>;
beforeEach(() => {
  hub = fakeHub();
  resetCanvasTopicsForTests();
  useDroneCanvasStore.setState({ ...EMPTY_CANVAS_BOARD, droneBoards: {}, scope: 'drone', activeTopicId: null, enteredGroupKeys: [], legacyTopics: [] });
});
afterEach(() => hub.restore());

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('canvas topics on the Hub', () => {
  test('a new topic opens at once with a free name and is sent to the Hub', async () => {
    const first = createTopic({ repoPath: '/work/drone' });
    expect(store().scope).toBe('topic');
    expect(store().activeTopicId).toBe(first);
    expect(hubTopic(first)).toMatchObject({ name: 'Topic 1', repoPath: '/work/drone', items: [] });
    renameTopic(first, 'Topic 2');
    const second = createTopic();
    expect(hubTopic(second)?.name).toBe('Topic 3');
    renameTopic(second, '   ');
    expect(hubTopic(second)?.name).toBe('Topic 3');
    await settle();
    expect(hub.state().topics.map((topic) => topic.name)).toEqual(['Topic 2', 'Topic 3']);
  });

  test('deleting a topic takes its layout; deleting the open one goes back to the global board', async () => {
    const id = createTopic();
    getCanvasBoardActions(topicBoardKey(id)).upsertNodes([{ droneId: createCanvasDroneNodeId('beta'), label: 'Beta', x: 0, y: 0 }]);
    deleteTopic(id);
    expect(hubTopic(id)).toBeUndefined();
    expect(store().droneBoards[topicBoardKey(id)]).toBeUndefined();
    expect(store().scope).toBe('global');
    expect(store().activeTopicId).toBeNull();
    await settle();
    expect(hub.state().topics).toEqual([]);
  });

  test('topics kept on this device are sent to the Hub once, keeping their ids and so their layouts', async () => {
    const persisted = { scope: 'topic', activeTopicId: 'auth', topics: [{ id: 'auth', name: 'Auth', droneIds: ['alpha'], repoPath: '/work/drone' }] };
    const merged = useDroneCanvasStore.persist.getOptions().merge!(persisted, store());
    expect(merged.scope).toBe('topic');
    expect(merged.activeTopicId).toBe('auth');
    useDroneCanvasStore.setState(merged);
    // The open topic is not left while it is still on its way to the Hub.
    leaveMissingTopic();
    expect(store().activeTopicId).toBe('auth');
    await migrateLegacyTopics();
    expect(hub.state().topics).toMatchObject([{ id: 'auth', name: 'Auth', items: [{ kind: 'drone', droneId: 'alpha', withChats: true }] }]);
    expect(store().legacyTopics).toEqual([]);
    // Sent once: a second run sends nothing.
    await migrateLegacyTopics();
    expect(hub.posted).toHaveLength(1);
  });

  test('layouts of topics gone from the Hub, and of a deleted drone\'s chat groups, are dropped', () => {
    const board = (key: string) => getCanvasBoardActions(key).upsertNodes([{ droneId: createCanvasDroneNodeId('beta'), label: 'Beta', x: 0, y: 0 }]);
    const kept = createTopic();
    board(topicBoardKey(kept));
    board(topicBoardKey('gone'));
    board(groupBoardKey('chat-group\0alpha\0Work'));
    board(groupBoardKey('chat-group\0beta\0Work'));
    pruneMissingTopicBoards();
    store().removeDroneBoards(['alpha']);
    expect(Object.keys(store().droneBoards).sort()).toEqual([groupBoardKey('chat-group\0beta\0Work'), topicBoardKey(kept)].sort());
  });

  test('a topic gone from the Hub (deleted elsewhere) is left for the global board', () => {
    useDroneCanvasStore.setState({ scope: 'topic', activeTopicId: 'gone' });
    leaveMissingTopic();
    expect(store().scope).toBe('global');
    expect(store().activeTopicId).toBeNull();
  });
});

describe('dropping from the sidebar', () => {
  const droneById = { alpha: { id: 'alpha', chatIds: { plan: 'a1' } } };
  const drone = { type: 'sidebar-drone' as const, droneId: 'alpha', droneIds: ['alpha'], groupOrderKey: null, label: 'Alpha' };
  const chat = { type: 'sidebar-chat' as const, droneId: 'alpha', chatName: 'plan', nodeId: 'n', chatNames: ['plan'], sidebarNodeIds: [], label: 'plan' };

  test('a drone comes with its chats, or alone with Alt', () => {
    expect(topicItemsFromDrag(drone, false, droneById, () => false)).toEqual([{ kind: 'drone', droneId: 'alpha', withChats: true }]);
    expect(topicItemsFromDrag(drone, true, droneById, () => false)).toEqual([{ kind: 'drone', droneId: 'alpha', withChats: false }]);
  });

  test('a chat comes alone, or with Alt with its drone but not its other chats', () => {
    const item = { kind: 'chat', droneId: 'alpha', chatName: 'plan', chatId: 'a1' };
    expect(topicItemsFromDrag(chat, false, droneById, () => false)).toEqual([item]);
    expect(topicItemsFromDrag(chat, true, droneById, () => false)).toEqual([item, { kind: 'drone', droneId: 'alpha', withChats: false }]);
    // A drone already on the board is left as it is.
    expect(topicItemsFromDrag(chat, true, droneById, () => true)).toEqual([item]);
  });

  test('groups come as groups', () => {
    expect(topicItemsFromDrag({ type: 'sidebar-folder', folderNodeId: 'f', folderPath: 'Team/Web', groupKind: 'group', label: 'Web', repoPath: '/repo' }, false, droneById, () => false))
      .toEqual([{ kind: 'drone-group', repoPath: '/repo', path: 'Team/Web', label: 'Web' }]);
    expect(topicItemsFromDrag({ type: 'sidebar-folder', folderNodeId: 'f', folderPath: 'repo:/work/app', groupKind: 'repo', label: 'app' }, false, droneById, () => false))
      .toEqual([{ kind: 'drone-group', repoPath: '/work/app', path: '', label: 'app' }]);
    expect(topicItemsFromDrag({ type: 'sidebar-chat-folder', droneId: 'alpha', path: 'Work', sidebarNodeId: 's', label: 'Work' }, false, droneById, () => false))
      .toEqual([{ kind: 'chat-group', droneId: 'alpha', path: 'Work' }]);
  });
});

describe('topic layout', () => {
  const width = () => 120;
  test('each drone gets a card with its chats below it, clear of what is already there', () => {
    const alpha = buildDroneBoardMembers({ id: 'alpha', chats: ['default', 'plan'] });
    const beta = buildDroneBoardMembers({ id: 'beta', chats: ['default'] });
    const occupied = { [createCanvasDroneNodeId('gamma')]: { x: 0, y: 0, label: 'Gamma' } };
    const planned = planTopicBoardPlacements({
      drones: [
        { droneId: 'alpha', label: 'Alpha', width: 120, members: alpha },
        { droneId: 'beta', label: 'Beta', width: 120, members: beta },
      ],
      others: [{ nodeId: 'file:x', label: 'notes.md', width: 100 }],
      nodesById: occupied,
      anchor: { x: 0, y: 0 },
      widthOf: width,
    });
    const at = (id: string) => planned.find((node) => node.droneId === id)!;
    const alphaCard = at(createCanvasDroneNodeId('alpha'));
    expect(alphaCard.y).toBeGreaterThan(0); // Below Gamma, not on top of it.
    const alphaDefault = at(createCanvasChatNodeId('alpha', 'default'));
    expect(alphaDefault.y).toBeGreaterThan(alphaCard.y);
    expect(alphaDefault.x).toBeGreaterThan(alphaCard.x);
    expect(at('file:x')).toBeDefined();
    const ys = planned.map((node) => `${node.x}:${node.y}`);
    expect(new Set(ys).size).toBe(ys.length);
  });

  test('a new drone whose first chat is placed gets its card just above that chat', () => {
    const members = buildDroneBoardMembers({ id: 'alpha', chats: ['default'] });
    const planned = planTopicBoardPlacements({
      drones: [{ droneId: 'alpha', label: 'Alpha', width: 120, members }],
      nodesById: { [createCanvasChatNodeId('alpha', 'default')]: { x: 300, y: 200, label: 'default' } },
      anchor: { x: 0, y: 0 },
      widthOf: width,
    });
    expect(planned).toHaveLength(1);
    expect(planned[0]).toMatchObject({ droneId: createCanvasDroneNodeId('alpha'), x: 300 });
    expect(planned[0].y).toBeLessThan(200);
  });
});

describe('deleting a topic', () => {
  const droneItem = (droneId: string) => ({ kind: 'drone' as const, droneId, withChats: true });
  const auth: CanvasTopic = { id: 'auth', name: 'Auth', items: [droneItem('alpha'), droneItem('beta'), droneItem('gone')], repoPath: '', createdAt: '' };
  const render = (props: Partial<React.ComponentProps<typeof CanvasTopicDeleteDialog>>) => renderToStaticMarkup(
    <CanvasTopicDeleteDialog topic={auth} topics={[auth]} droneNameById={{ alpha: 'Alpha', beta: 'Beta' }} deleteMode="trash"
      onDeleteTopic={() => {}} onDeleteTopicAndDrones={() => {}} onCancel={() => {}} {...props} />,
  );

  test('offers the topic alone, or its drones too, trashed or deleted as the delete setting says', () => {
    const html = render({});
    expect(html).toContain('Delete topic only');
    // A drone deleted since it was added is not counted.
    expect(html).toContain('Trash 2 drones too');
    expect(html).toContain('Alpha, Beta');
    expect(html).toContain('restored from Settings &gt; Trash');
    expect(html).not.toContain('also in other topics');
    const permanent = render({ deleteMode: 'permanent' });
    expect(permanent).toContain('Delete 2 drones too');
    expect(permanent).not.toContain('Settings &gt; Trash');
  });

  test('says which drones other topics would lose', () => {
    const other: CanvasTopic = { id: 'other', name: 'Other', items: [droneItem('beta')], repoPath: '', createdAt: '' };
    expect(render({ topics: [auth, other] })).toContain('1 of them is also in other topics, which would lose it too.');
  });

  test('a topic with no drones, or no way to delete them, offers only the topic', () => {
    expect(render({ topic: { ...auth, items: [] } })).not.toContain('drones too');
    expect(render({ onDeleteTopicAndDrones: undefined })).not.toContain('drones too');
  });
});
