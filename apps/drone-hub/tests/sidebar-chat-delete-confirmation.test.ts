import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  chatIsUntouchedDraft,
  buildCanvasChatDeleteConfirmation,
  buildSidebarChatDeleteConfirmation,
  buildSidebarChatGroupDeleteConfirmation,
} from '../src/droneHub/app/sidebar-chat-delete-confirmation';

describe('sidebar chat delete confirmation', () => {
  test('describes one permanent chat deletion', () => {
    expect(buildSidebarChatDeleteConfirmation({
      chatNames: ['review'],
      droneLabel: 'Alpha',
      deleteMode: 'permanent',
    })).toEqual({
      title: 'Delete chat?',
      message: 'Delete chat “review” from “Alpha”?',
      confirmLabel: 'Delete chat',
      destructive: true,
    });
  });

  test('describes one bulk trash confirmation and keeps default', () => {
    const confirmation = buildSidebarChatDeleteConfirmation({
      chatNames: ['review', 'planning'],
      droneLabel: 'Alpha',
      deleteMode: 'trash',
      defaultChatKept: true,
    });

    expect(confirmation.title).toBe('Trash 2 chats?');
    expect(confirmation.message).toContain('Trash 2 selected chats from “Alpha”?');
    expect(confirmation.message).toContain('restore trashed chats');
    expect(confirmation.message).toContain('The default chat will be kept.');
    expect(confirmation.confirmLabel).toBe('Trash chats');
  });

  test('distinguishes trashed chats from permanently deleted drafts', () => {
    expect(buildSidebarChatDeleteConfirmation({
      chatNames: ['review', 'scratch'],
      draftChatNames: ['scratch'],
      droneLabel: 'Alpha',
      deleteMode: 'trash',
    })).toEqual({
      title: 'Trash and delete 2 chats?',
      message: 'Trash 1 chat and permanently delete 1 draft chat from “Alpha”? You can restore trashed chats from Settings > Trash before they auto-delete.',
      confirmLabel: 'Trash and delete',
      destructive: true,
    });
  });

  test('describes deleting chats in a group while preserving its hierarchy', () => {
    expect(buildSidebarChatGroupDeleteConfirmation({
      chatCount: 3,
      groupLabel: 'Review',
      droneLabel: 'Alpha',
      deleteMode: 'permanent',
      defaultChatKept: true,
    })).toEqual({
      title: 'Delete chats in “Review”?',
      message: 'Delete all 3 chats in this group and its subgroups from “Alpha”? The group and its subgroups are not deleted. The default chat will be kept.',
      confirmLabel: 'Delete chats',
      destructive: true,
    });
  });

  test('offers group chat deletion before deleting the group itself', () => {
    const treeSource = readFileSync(
      new URL('../src/droneHub/app/GroupedSidebarTree.tsx', import.meta.url),
      'utf8',
    );
    const sidebarSource = readFileSync(
      new URL('../src/droneHub/app/DroneSidebar.tsx', import.meta.url),
      'utf8',
    );
    const groupActionIndex = treeSource.indexOf("label: 'Delete chats in group'");
    const deleteGroupIndex = treeSource.indexOf("label: 'Delete group'", groupActionIndex);

    expect(groupActionIndex).toBeGreaterThan(-1);
    expect(deleteGroupIndex).toBeGreaterThan(groupActionIndex);
    expect(treeSource).toContain('sidebarChatTreeChatNamesInGroup(tree, groupNodeId)');
    expect(treeSource).toContain('await confirmDelete(buildSidebarChatGroupDeleteConfirmation({');
    // The drone keeps one chat: deletableChatNames (hub-model) leaves it out of a whole-group delete.
    expect(treeSource).toContain('planChatDeletion(droneById[droneId]?.chats ?? [\'default\'], allChatNames)');
    expect(treeSource).toContain("label: directlyMuted ? 'Unmute group' : 'Mute group'");
    expect(treeSource).not.toContain("id: 'visibility'");
    expect(sidebarSource).not.toContain('Show hidden groups');
  });

  test('bulk deletion confirms once with the app dialog', () => {
    const treeSource = readFileSync(
      new URL('../src/droneHub/app/GroupedSidebarTree.tsx', import.meta.url),
      'utf8',
    );
    const bulkDeleteFlow = treeSource.slice(
      treeSource.indexOf('const deleteSelectedChats'),
      treeSource.indexOf('React.useEffect(() => {', treeSource.indexOf('const deleteSelectedChats')),
    );
    expect(bulkDeleteFlow).toContain('await confirmDelete(');
    // Confirmed once; the chats then go through the batch helper, which never asks again.
    expect(bulkDeleteFlow).toContain('await deleteChatBatch(droneId, names)');
    const batchFlow = treeSource.slice(
      treeSource.indexOf('const deleteChatBatch'),
      treeSource.indexOf('const deleteSelectedChats'),
    );
    expect(batchFlow).toContain('{ confirmed: true }');
    expect(bulkDeleteFlow).not.toContain('window.confirm');

    const modelSource = readFileSync(
      new URL('../src/use-drone-hub-app-model.tsx', import.meta.url),
      'utf8',
    );
    const singleDeleteFlow = modelSource.slice(
      modelSource.indexOf('const deleteCanvasChat'),
      modelSource.indexOf('const renderRightPanelTabContent'),
    );
    expect(singleDeleteFlow).toContain('opts?.confirmed !== true');
    expect(singleDeleteFlow).toContain('await confirmDelete(');
    expect(singleDeleteFlow).not.toContain('window.confirm');
  });
});

describe('buildCanvasChatDeleteConfirmation', () => {
  const labels = (droneId: string) => ({ alpha: 'Alpha', beta: 'Beta' })[droneId] ?? droneId;
  const noDrafts = () => false;

  test('a selection within one drone asks the sidebar question, once, for all of its chats', () => {
    expect(
      buildCanvasChatDeleteConfirmation({
        targets: [{ droneId: 'alpha', chatName: 'plan' }, { droneId: 'alpha', chatName: 'side-1' }],
        droneLabelById: labels,
        deleteMode: 'permanent',
        isDraft: noDrafts,
      }),
    ).toEqual({
      title: 'Delete 2 chats?',
      message: 'Delete 2 selected chats from “Alpha”?',
      confirmLabel: 'Delete chats',
      destructive: true,
    });
  });

  test('a selection across drones counts the drones instead of naming one', () => {
    expect(
      buildCanvasChatDeleteConfirmation({
        targets: [{ droneId: 'alpha', chatName: 'plan' }, { droneId: 'beta', chatName: 'notes' }, { droneId: 'beta', chatName: 'more' }],
        droneLabelById: labels,
        deleteMode: 'trash',
        isDraft: noDrafts,
      }),
    ).toEqual({
      title: 'Trash 3 chats?',
      message: 'Trash 3 selected chats across 2 drones? You can restore trashed chats from Settings > Trash before they auto-delete.',
      confirmLabel: 'Trash chats',
      destructive: true,
    });
    expect(
      buildCanvasChatDeleteConfirmation({
        targets: [{ droneId: 'alpha', chatName: 'plan' }, { droneId: 'beta', chatName: 'draft' }],
        droneLabelById: labels,
        deleteMode: 'trash',
        isDraft: (_droneId, chatName) => chatName === 'draft',
      }),
    ).toMatchObject({ title: 'Trash and delete 2 chats?', confirmLabel: 'Trash and delete' });
  });
});

test('only a draft chat with nothing sent, queued or typed deletes without a question', () => {
  const untouched = { draft: true, queuedOrBusy: false, localQueuedCount: 0, composerText: '  ' };
  expect(chatIsUntouchedDraft(untouched)).toBe(true);
  expect(chatIsUntouchedDraft({ ...untouched, draft: false })).toBe(false);
  expect(chatIsUntouchedDraft({ ...untouched, sending: true })).toBe(false);
  expect(chatIsUntouchedDraft({ ...untouched, queuedOrBusy: true })).toBe(false);
  expect(chatIsUntouchedDraft({ ...untouched, localQueuedCount: 1 })).toBe(false);
  expect(chatIsUntouchedDraft({ ...untouched, composerText: 'half a thought' })).toBe(false);
});
