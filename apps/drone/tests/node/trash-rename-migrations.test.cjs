const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, test } = require('node:test');
const Database = require('better-sqlite3');

const {
  LIFECYCLE_MIGRATIONS,
  getDroneLifecycleRepository,
} = require('../../dist/host/drone-lifecycle-repository.js');
const {
  applyHubDatabaseMigrations,
  hubDatabasePath,
  requireHubDatabase,
  resetHubDatabaseForTests,
} = require('../../dist/host/hub-database.js');
const { SETTINGS_MIGRATIONS, resetHubSettingsRepositoryForTests } = require('../../dist/host/hub-settings-repository.js');
const { resetDroneRootDirForTests } = require('../../dist/host/paths.js');
const { getSqliteRegistryStore } = require('../../dist/host/sqlite-registry-store.js');
const { resolveEffectiveDeleteActionSettings } = require('../../dist/hub/hub-settings.js');
const { CHAT_STORE_MIGRATIONS, deleteTrashedChatFromStore, listTrashedChatsFromStore } = require('../../dist/hub/transcript-store.js');

const originalDataDir = process.env.DRONE_DATA_DIR;
const tempRoots = [];

afterEach(() => {
  resetHubSettingsRepositoryForTests();
  resetHubDatabaseForTests();
  if (originalDataDir === undefined) delete process.env.DRONE_DATA_DIR;
  else process.env.DRONE_DATA_DIR = originalDataDir;
  resetDroneRootDirForTests();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function useTempDataDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drone-trash-rename-'));
  tempRoots.push(root);
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.DRONE_DATA_DIR = dataDir;
  resetDroneRootDirForTests();
}

/** A Hub database as it was while the trash was still called the archive. */
function seedArchiveEraDatabase() {
  const connection = new Database(hubDatabasePath());
  applyHubDatabaseMigrations(connection);
  applyHubDatabaseMigrations(connection, CHAT_STORE_MIGRATIONS.filter((m) => m.version <= 15), 'chats');
  applyHubDatabaseMigrations(connection, LIFECYCLE_MIGRATIONS.filter((m) => m.version <= 2), 'drone-lifecycle');
  applyHubDatabaseMigrations(connection, SETTINGS_MIGRATIONS.filter((m) => m.version <= 3), 'settings');
  connection.prepare(`
    INSERT INTO canonical_archived_chats (
      drone_id, chat_name, archived_at, delete_at, archive_retention, chat_json, source_hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('drone-a', 'old-chat', '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z', '1d',
    JSON.stringify({ id: 'chat-old', turns: [] }), 'hash');
  connection.prepare(`
    INSERT INTO hub_canonical_archived_drones (
      drone_id, name, container_name, runtime_kind, phase, archived_at, delete_at,
      archive_retention, archive_runtime_policy, lifecycle_json, version, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('drone-b', 'drone-b', 'drone-drone-b', 'container', null, '2026-10-01T00:00:00.000Z',
    '2026-10-01T08:00:00.000Z', '8h', 'stop', JSON.stringify({
      id: 'drone-b',
      name: 'drone-b',
      archivedAt: '2026-10-01T00:00:00.000Z',
      archiveRetention: '8h',
      archiveRuntimePolicy: 'stop',
    }), 1, '2026-10-01T00:00:00.000Z');
  connection.prepare(`
    INSERT INTO hub_drone_lifecycle_tombstones (drone_id, prior_state, deleted_at, reason) VALUES (?, ?, ?, ?)
  `).run('drone-gone', 'archived', '2026-09-01T00:00:00.000Z', 'deleted');
  connection.prepare(`
    INSERT INTO hub_canonical_settings (setting_key, value_json, updated_at, version) VALUES (?, ?, ?, ?)
  `).run('delete-action', JSON.stringify({ mode: 'archive', archiveRetention: '8h', archiveRuntimePolicy: 'stop' }),
    '2026-10-01T00:00:00.000Z', 1);
  connection.close();
}

test('an archive-era database keeps its trashed drones, chats, tombstones and delete setting', async () => {
  useTempDataDir();
  seedArchiveEraDatabase();

  const repository = await getDroneLifecycleRepository();
  const drone = repository.get('drone-b');
  assert.equal(drone.state, 'trashed');
  assert.equal(drone.trashedAt, '2026-10-01T00:00:00.000Z');
  assert.equal(drone.trashRetention, '8h');
  assert.equal(drone.trashRuntimePolicy, 'stop');
  assert.equal(drone.lifecycle.trashedAt, '2026-10-01T00:00:00.000Z');
  assert.equal(drone.lifecycle.trashRuntimePolicy, 'stop');
  assert.equal(Object.keys(drone.lifecycle).some((key) => key.startsWith('archive')), false);

  const listed = listTrashedChatsFromStore({ droneId: 'drone-a' });
  assert.deepEqual(
    listed.trashedChats.map((chat) => [chat.chatName, chat.trashedAt, chat.trashRetention]),
    [['old-chat', '2026-10-01T00:00:00.000Z', '1d']],
  );

  assert.deepEqual(
    requireHubDatabase().read((connection) => connection.prepare(`
      SELECT drone_id, chat_name, chat_id FROM canonical_trashed_chat_ids
    `).all()),
    [{ drone_id: 'drone-a', chat_name: 'old-chat', chat_id: 'chat-old' }],
  );
  await deleteTrashedChatFromStore({ droneId: 'drone-a', trashedChatName: 'old-chat' });
  assert.deepEqual(
    requireHubDatabase().read((connection) => connection.prepare('SELECT chat_id FROM canonical_trashed_chat_ids').all()),
    [],
  );

  assert.deepEqual(
    requireHubDatabase().read((connection) => connection.prepare(`
      SELECT drone_id, prior_state FROM hub_drone_lifecycle_tombstones
    `).all()),
    [{ drone_id: 'drone-gone', prior_state: 'trashed' }],
  );
  assert.deepEqual(
    requireHubDatabase().read((connection) => connection.prepare(`
      SELECT name FROM sqlite_master WHERE name LIKE '%archive%' AND name != 'archive_outbox'
    `).all()),
    [],
  );

  const settings = await resolveEffectiveDeleteActionSettings();
  assert.equal(settings.mode, 'trash');
  assert.equal(settings.trashRetention, '8h');
  assert.equal(settings.trashRuntimePolicy, 'stop');
});

test('the legacy registry projection moves its archived drones table to the trash name', () => {
  useTempDataDir();
  const connection = new Database(hubDatabasePath());
  connection.exec(`
    CREATE TABLE hub_archived_drones (
      drone_id TEXT NOT NULL PRIMARY KEY,
      name TEXT NOT NULL,
      container_name TEXT,
      runtime_kind TEXT NOT NULL,
      group_name TEXT,
      archived_at TEXT,
      delete_at TEXT,
      archive_retention TEXT,
      archived_json TEXT NOT NULL
    );
    CREATE INDEX idx_hub_archived_drones_name ON hub_archived_drones (name);
    INSERT INTO hub_archived_drones VALUES ('drone-b', 'drone-b', NULL, 'container', NULL, '2026-10-01', '2026-10-02', '1d', '{}');
  `);
  connection.close();

  getSqliteRegistryStore();

  const check = new Database(hubDatabasePath(), { readonly: true });
  try {
    assert.deepEqual(check.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%archive%'`).all(), []);
    assert.deepEqual(
      check.prepare('SELECT drone_id, trashed_at, trash_retention, trashed_json FROM hub_trashed_drones').all(),
      [{ drone_id: 'drone-b', trashed_at: '2026-10-01', trash_retention: '1d', trashed_json: '{}' }],
    );
  } finally {
    check.close();
  }
});
