const assert = require('node:assert/strict');
const { test } = require('node:test');

const { createDroneLifecycleRuntime } = require('../../dist/hub/drone-lifecycle-runtime.js');

function runtime(overrides = {}) {
  return createDroneLifecycleRuntime({
    cleanupQuarantineWorktree: async () => {},
    collectDockerSnapshotImageRefsFromDroneEntry: () => [],
    deleteCanonicalDroneLifecycle: async () => null,
    dequeueProvisioning: () => {},
    droneRuntime: (entry) => entry.runtime,
    dvmContainerExists: async () => false,
    dvmRemove: async () => {},
    fleetDescendantIdsForActor: () => [],
    gitTopLevel: async () => '',
    loadDroneEntryForRemoval: async (_droneId, entry) => entry,
    loadDroneLifecycleIndex: async () => ({ drones: {}, pending: {} }),
    looksLikeMissingContainerError: () => false,
    normalizeDroneIdentity: (value) => String(value ?? '').trim(),
    permanentlyDeleteCanonicalDrone: async () => ({ removedLifecycle: true }),
    quarantineWorktreePath: () => '',
    removeDockerSnapshotImagesBestEffort: async () => {},
    revokeMcpAccessTokensForDrone: async () => {},
    sleepMs: async () => {},
    stopAllDroneChatActivity: async () => {},
    ...overrides,
  });
}

test('trashed cleanup continues when its already-stopped daemon is unreachable', async () => {
  const lifecycle = runtime({
    stopAllDroneChatActivity: async () => {
      throw new Error('fetch failed');
    },
  });

  const result = await lifecycle.removeDroneRuntimeArtifacts({
    droneId: 'trashed-a',
    droneEntry: { id: 'trashed-a', runtime: 'host' },
    keepVolume: false,
    updateLiveRegistry: false,
  });

  assert.deepEqual(result, { containerGone: true, removeErr: null });
});

test('active deletion still reports chat shutdown failures', async () => {
  const lifecycle = runtime({
    stopAllDroneChatActivity: async () => {
      throw new Error('fetch failed');
    },
  });

  await assert.rejects(
    lifecycle.removeDroneRuntimeArtifacts({
      droneId: 'active-a',
      droneEntry: { id: 'active-a', runtime: 'host' },
      keepVolume: false,
      updateLiveRegistry: true,
    }),
    /fetch failed/,
  );
});

test('deleting a drone reads only its own chats, never the whole-Hub registry', async () => {
  const entryReads = [];
  const stopped = [];
  const deleted = [];
  const lifecycle = runtime({
    loadDroneLifecycleIndex: async () => ({
      drones: {
        'drone-a': { id: 'drone-a', runtime: 'host' },
        'drone-b': { id: 'drone-b', runtime: 'host' },
      },
      pending: {},
    }),
    loadDroneEntryForRemoval: async (droneId, entry) => {
      entryReads.push(droneId);
      return { ...entry, chats: { main: { turns: [] } } };
    },
    stopAllDroneChatActivity: async ({ droneEntry }) => {
      stopped.push(droneEntry);
    },
    permanentlyDeleteCanonicalDrone: async ({ droneId }) => {
      deleted.push(droneId);
      return { removedLifecycle: true };
    },
  });

  const result = await lifecycle.removeDroneTreeById({ id: 'drone-a', keepVolume: false, forget: true });

  assert.deepEqual(result, {
    kind: 'real',
    removedRegistry: true,
    removedPending: false,
    removedDescendants: [],
    removeErr: null,
    removedEntries: { 'drone-a': { id: 'drone-a', runtime: 'host', chats: { main: { turns: [] } } } },
  });
  assert.deepEqual(entryReads, ['drone-a']);
  assert.deepEqual(stopped.map((entry) => Object.keys(entry.chats)), [['main']]);
  assert.deepEqual(deleted, ['drone-a']);
});
