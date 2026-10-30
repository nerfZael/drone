const assert = require('node:assert/strict');
const { test } = require('node:test');

const { createTrashRuntime } = require('../../dist/hub/trash-runtime.js');

function record(state, id, name, extra = {}) {
  return {
    state,
    id,
    name,
    containerName: null,
    runtimeKind: 'host',
    phase: null,
    trashedAt: null,
    deleteAt: null,
    trashRetention: null,
    trashRuntimePolicy: null,
    lifecycle: { id, name, runtime: 'stale-runtime', ...extra },
    ...extra,
  };
}

function dependencies(overrides = {}) {
  return {
    CHAT_NAME_MAX_LEN: 80,
    DRONE_DISPLAY_NAME_MAX_LEN: 80,
    allocateUntitledDisplayName: () => 'Untitled',
    trashChatInStore: async () => ({ trashed: false, chats: [] }),
    trashRetentionMs: () => 86_400_000,
    buildNewChatEntry: ({ droneEntry, createdAt }) => ({ droneName: droneEntry.name, createdAt }),
    collectDockerSnapshotImageRefsFromChatEntry: () => [],
    collectDockerSnapshotImageRefsFromDroneEntry: () => [],
    deleteTrashedChatFromStore: async () => ({ deleted: false }),
    deleteNativeChatSessionsForDrone: async () => {},
    droneDisplayNameExists: (registry, name) =>
      [...Object.values(registry.drones ?? {}), ...Object.values(registry.pending ?? {})]
        .some((entry) => entry.name === name),
    droneRuntime: (entry) => entry.runtime,
    dvmContainerExists: async () => true,
    dvmStart: async () => {},
    hubLog: () => {},
    importTrashedChatsFromRegistry: async () => {},
    importDroneChatsFromRegistry: async () => {},
    listExpiredTrashedChatsFromStore: () => ({ available: true, trashedChats: [] }),
    listCanonicalDroneLifecycleForRead: async () => [],
    listChatsFromStore: () => ({ available: true, chats: [] }),
    loadRegistry: async () => {
      throw new Error('full registry projection must not be loaded');
    },
    looksLikeContainerAlreadyRunningError: () => false,
    normalizeChatName: (value) => String(value ?? '').trim(),
    normalizeDroneIdentity: (value) => String(value ?? '').trim(),
    nowIso: () => '2026-08-09T12:00:00.000Z',
    parseTrashRetentionId: (value) => value,
    parseTrashRuntimePolicy: (value) => value,
    pauseResourceSubscriptionsForDrone: async () => {},
    permanentlyDeleteCanonicalDrone: async () => ({ removedLifecycle: true }),
    readChatFromStore: () => ({ available: true, chat: null }),
    readDroneChatCleanupProjectionFromStore: () => ({
      available: true,
      chats: {},
      trashedChats: {},
    }),
    removeDockerSnapshotImagesBestEffort: async () => {},
    removeDroneRuntimeArtifacts: async () => ({ containerGone: true, removeErr: null }),
    restoreTrashedChatInStore: async () => ({ restored: false, chatName: '', renamed: false, chats: [] }),
    resumeResourceSubscriptionsForChat: async () => {},
    resumeResourceSubscriptionsForDrone: async () => {},
    revokeMcpAccessTokensForDrone: async () => {},
    updateRegistry: async () => {},
    upsertCanonicalDroneLifecycle: async () => {},
    ...overrides,
  };
}

test('trash chat uses targeted canonical lifecycle and transcript reads', async () => {
  const lifecycle = record('real', 'drone-a', 'Alpha', { agent: { kind: 'builtin', id: 'codex' } });
  let trashedInput = null;
  const runtime = createTrashRuntime(dependencies({
    listCanonicalDroneLifecycleForRead: async (state) => state === 'real' ? [lifecycle] : [],
    listChatsFromStore: () => ({ available: true, chats: ['default'] }),
    readChatFromStore: () => ({ available: true, chat: { id: 'chat-a', turns: [] } }),
    trashChatInStore: async (input) => {
      trashedInput = input;
      return { trashed: true, trashedChat: { chat: { id: 'chat-a' } }, chats: ['default'] };
    },
  }));

  const result = await runtime.trashChatById({
    droneId: 'drone-a',
    chatName: 'default',
    trashRetention: '1d',
  });

  assert.equal(result.trashed, true);
  assert.equal(trashedInput.droneId, 'drone-a');
  assert.equal(trashedInput.fallbackChat.chatEntry.droneName, 'Alpha');
});

test('restore trashed drone allocates names from lightweight canonical lifecycle rows', async () => {
  const trashed = record('trashed', 'drone-a', 'Alpha', {
    trashedAt: '2026-08-08T12:00:00.000Z',
    deleteAt: '2026-08-10T12:00:00.000Z',
    trashRetention: '1d',
    trashRuntimePolicy: 'keep-running',
  });
  const existing = record('real', 'drone-b', 'Alpha');
  let upsert = null;
  const runtime = createTrashRuntime(dependencies({
    listCanonicalDroneLifecycleForRead: async (state) => {
      if (state === 'trashed') return [trashed];
      if (state === 'real') return [existing];
      return [];
    },
    upsertCanonicalDroneLifecycle: async (state, id, entry) => {
      upsert = { state, id, entry };
    },
  }));

  const result = await runtime.restoreTrashedDroneById({ id: 'drone-a' });

  assert.equal(result.restored, true);
  assert.equal(result.name, 'Alpha (2)');
  assert.deepEqual({ state: upsert.state, id: upsert.id, name: upsert.entry.name }, {
    state: 'real',
    id: 'drone-a',
    name: 'Alpha (2)',
  });
  assert.equal('trashedAt' in upsert.entry, false);
});

test('expired chat cleanup consumes targeted expiry keys and deletes one trash at a time', async () => {
  const lifecycle = record('real', 'drone-a', 'Alpha');
  const deleted = [];
  let cutoff = null;
  const runtime = createTrashRuntime(dependencies({
    listCanonicalDroneLifecycleForRead: async (state) => state === 'real' ? [lifecycle] : [],
    listExpiredTrashedChatsFromStore: (input) => {
      cutoff = input.deleteAtOrBefore;
      return {
        available: true,
        trashedChats: [
          { droneId: 'drone-a', chatName: 'one' },
          { droneId: 'drone-a', chatName: 'two' },
        ],
      };
    },
    deleteTrashedChatFromStore: async ({ droneId, trashedChatName }) => {
      deleted.push({ droneId, chatName: trashedChatName });
      return { deleted: true, trashedChat: { chat: { id: trashedChatName } } };
    },
  }));

  await runtime.cleanupExpiredTrashedChats({ reason: 'test' });

  assert.ok(Number.isFinite(Date.parse(cutoff)));
  assert.deepEqual(deleted, [
    { droneId: 'drone-a', chatName: 'one' },
    { droneId: 'drone-a', chatName: 'two' },
  ]);
});
