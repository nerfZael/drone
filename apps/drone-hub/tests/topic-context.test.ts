import { describe, expect, test } from 'bun:test';
import { normalizeCanvasTopicsState } from '@drone/hub-model';
import { topicForChat, topicWorkspaceBrowseIds } from '../src/droneHub/topics/topic-context-store';
import { mergeExplorerRootOrder, topicExplorerKey } from '../src/droneHub/workspaces/explorer-roots';

const chat = (chatId: string) => ({ kind: 'chat', droneId: 'd', chatName: chatId, chatId });

const state = normalizeCanvasTopicsState({
  topics: [
    { id: 'T1', name: 'One', repoPath: '', createdAt: '2026-11-04', items: [chat('owned1'), chat('shared'), { kind: 'workspace', browseId: 'host:workspace-linked', name: 'Guides' }] },
    { id: 'T2', name: 'Two', repoPath: '', createdAt: '2026-11-04', items: [chat('owned2'), chat('shared')] },
    { id: 'T3', name: 'Gone', repoPath: '', createdAt: '2026-11-04', trashedAt: '2026-11-04', items: [chat('trashedOnly')] },
  ],
  owners: { chats: { owned1: 'T1', owned2: 'T2', trashedOnly: 'T3' }, channels: {}, workspaces: { own: 'T1' } },
  homes: {},
});

describe('current Topic', () => {
  test('a member of the current Topic keeps it, even when its home is elsewhere', () => {
    expect(topicForChat(state, 'T2', 'shared')).toBe('T2');
    expect(topicForChat(state, 'T1', 'shared')).toBe('T1');
    expect(topicForChat(state, 'T2', 'owned1')).toBe('T1');
  });

  test('a chat outside the current Topic moves to its home Topic, or none', () => {
    expect(topicForChat(state, null, 'owned2')).toBe('T2');
    // Linked into two Topics with no home: no guess.
    expect(topicForChat(state, null, 'shared')).toBeNull();
    expect(topicForChat(state, 'T1', 'unrelated')).toBeNull();
    // A Topic in trash is no context.
    expect(topicForChat(state, null, 'trashedOnly')).toBeNull();
  });

  test('a Topic\'s workspaces: its own, then linked ones', () => {
    expect(topicWorkspaceBrowseIds(state, state.topics[0])).toEqual(['host:workspace-own', 'host:workspace-linked']);
  });

  test('a Topic keys its own explorer roots', () => {
    expect(topicExplorerKey('T1')).toBe('topic:T1');
    expect(mergeExplorerRootOrder([], ['own', 'a'])).toEqual(['own', 'a']);
  });
});
