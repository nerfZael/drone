import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createSidebarCommandQueue } from '@drone/hub-model/sidebar';
import { useSidebarOptimisticGroups } from '../src/droneHub/app/use-sidebar-optimistic-groups';
import type { DroneSummary } from '../src/droneHub/types';

const originals = new Map<string, PropertyDescriptor | undefined>();
beforeEach(() => {
  const dom = new Window({ url: 'http://localhost' });
  for (const [key, value] of Object.entries({ window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
});
afterEach(() => {
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  originals.clear();
});

const drone = (id: string, group: string | null): DroneSummary =>
  ({ id, name: id, group, repoPath: '/repo', chats: ['default'] }) as unknown as DroneSummary;

function setup(onMoveSidebar: () => Promise<any>, onCreateGroup: () => Promise<any>) {
  const drones = [drone('a', null), drone('b', 'Team')];
  const sidebarGroups = [{ group: 'repo:/repo', label: 'repo', kind: 'repo' as const, items: drones }];
  const out: { current: ReturnType<typeof useSidebarOptimisticGroups> | null } = { current: null };
  function Probe() {
    out.current = useSidebarOptimisticGroups({
      isRepoGroupingMode: true,
      sidebarGroups: sidebarGroups as any,
      sidebarDronesFilteredByRepo: drones,
      deletingGroups: {},
      sidebarGroupOrder: [],
      setSidebarGroupOrder: () => {},
      onCreateGroup,
      onCreateGroupAndMove: async () => ({ ok: true, error: null }) as any,
      onRenameGroup: async () => true,
      onMoveDronesToGroup: async () => ({ ok: true, error: null }) as any,
      onReparentDronesToParent: async () => ({ ok: true }),
      onMoveSidebar,
      sidebarCommandQueue: createSidebarCommandQueue(),
      onSidebarMutationError: () => {},
    });
    return null;
  }
  const container = document.createElement('div');
  const root = createRoot(container as unknown as HTMLElement);
  act(() => root.render(<Probe />));
  return { out, root };
}

test('in the repository view a drone dropped into a group is shown there before the Hub answers', async () => {
  let answer!: (value: any) => void;
  const { out, root } = setup(() => new Promise((resolve) => { answer = resolve; }), async () => ({ ok: true, error: null }));
  let pending!: Promise<boolean>;
  await act(async () => {
    pending = out.current!.runOptimisticMoveSidebar({
      kind: 'move-into-folder', itemKind: 'drone', repoPath: '/repo', droneId: 'a',
      sourceParentId: 'folder:repo:/repo', sourceSiblingNodeIds: [], targetGroup: 'Team',
      targetParentId: 'folder:Team', targetSiblingNodeIds: [],
    } as any);
  });
  const moved = out.current!.optimisticSidebarGroups[0]!.items.find((item) => item.id === 'a');
  expect(moved?.group).toBe('Team');
  // A failed move puts it back.
  await act(async () => {
    answer({ ok: false, error: 'nope', stages: { membership: { status: 'failed' } } });
    await pending;
  });
  expect(out.current!.optimisticSidebarGroups[0]!.items.find((item) => item.id === 'a')?.group ?? null).toBeNull();
  act(() => root.unmount());
});

test('a group created in a repository is pending at once and withdrawn when the create fails', async () => {
  let answer!: (value: any) => void;
  const { out, root } = setup(async () => ({ ok: true }), () => new Promise((resolve) => { answer = resolve; }));
  let pending!: Promise<unknown>;
  await act(async () => { pending = out.current!.runOptimisticCreateGroup('New one', { repoPath: '/repo' }); });
  expect(out.current!.pendingRepoGroupCreates.map((item) => [item.repoGroupPath, item.group])).toEqual([['repo:/repo', 'New one']]);
  await act(async () => { answer({ ok: false, error: 'taken' }); await pending; });
  expect(out.current!.pendingRepoGroupCreates).toEqual([]);
  act(() => root.unmount());
});

test('a created repository group stays until the registry lists it', async () => {
  const { out, root } = setup(async () => ({ ok: true }), async () => ({ ok: true, error: null }));
  await act(async () => { await out.current!.runOptimisticCreateGroup('Listed', { repoPath: '/repo' }); });
  expect(out.current!.pendingRepoGroupCreates).toHaveLength(1);
  act(() => out.current!.prunePendingRepoGroupCreates({ 'repo:/repo': [] }));
  expect(out.current!.pendingRepoGroupCreates).toHaveLength(1);
  act(() => out.current!.prunePendingRepoGroupCreates({ 'repo:/repo': ['Listed'] }));
  expect(out.current!.pendingRepoGroupCreates).toEqual([]);
  act(() => root.unmount());
});
