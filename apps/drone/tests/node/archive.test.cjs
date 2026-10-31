const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, test } = require('node:test');
const Database = require('better-sqlite3');

const { hubDatabasePath, requireHubDatabase, resetHubDatabaseForTests } = require('../../dist/host/hub-database.js');
const { resetHubSettingsRepositoryForTests } = require('../../dist/host/hub-settings-repository.js');
const { resetDroneRootDirForTests, droneRootPath } = require('../../dist/host/paths.js');
const { resetPromptQueueRepositoryForTests } = require('../../dist/host/prompt-queue-repository.js');
const { permanentlyDeleteCanonicalDrone } = require('../../dist/hub/drone-deletion-service.js');
const { upsertCanonicalDroneLifecycle } = require('../../dist/hub/drone-lifecycle-service.js');
const {
  deleteActiveChatFromStore,
  deleteChatFromStore,
  deleteTrashedChatFromStore,
  listArchiveOutboxFromStore,
  resetTranscriptStoreForTests,
  trashChatInStore,
  upsertChatInStore,
} = require('../../dist/hub/transcript-store.js');
const { ArchiveRecorder, updateArchiveSettings } = require('../../dist/hub/archive/archive-recorder.js');
const { getArchiveStore, resetArchiveStoreForTests } = require('../../dist/hub/archive/archive-store.js');
const { ArchiveBackfill } = require('../../dist/hub/archive/archive-backfill.js');
const { ChatHomes } = require('../../dist/hub/chat-homes.js');

const originalDataDir = process.env.DRONE_DATA_DIR;
const roots = [];

function tempDataDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drone-archive-'));
  roots.push(root);
  process.env.DRONE_DATA_DIR = path.join(root, 'data');
  fs.mkdirSync(process.env.DRONE_DATA_DIR, { recursive: true });
  resetDroneRootDirForTests();
  resetPromptQueueRepositoryForTests();
  return root;
}

function turn(id, at, prompt, output) {
  return { id, at, promptAt: at, completedAt: at, prompt, output, ok: true };
}

function chat(id, turns) {
  return { id, createdAt: '2026-07-10T09:00:00.000Z', agent: { kind: 'builtin', id: 'codex' }, turns, pendingPrompts: [] };
}

async function seedDrone(droneId, extra = {}) {
  await upsertCanonicalDroneLifecycle('real', droneId, {
    id: droneId,
    name: `${droneId}-name`,
    runtime: 'container',
    repoPath: '/work/repo',
    group: 'Team',
    createdAt: '2026-07-01T00:00:00.000Z',
    token: 'secret-token',
    ...extra,
  });
}

afterEach(async () => {
  resetArchiveStoreForTests();
  await resetTranscriptStoreForTests();
  resetPromptQueueRepositoryForTests();
  resetHubSettingsRepositoryForTests();
  await resetHubDatabaseForTests();
  if (originalDataDir == null) delete process.env.DRONE_DATA_DIR;
  else process.env.DRONE_DATA_DIR = originalDataDir;
  resetDroneRootDirForTests();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test('chats deleted for good move into the archive with their transcript, searchable and readable', async () => {
  tempDataDir();
  await seedDrone('drone-a');
  await upsertChatInStore({ droneId: 'drone-a', chatName: 'default', chatEntry: chat('chat-keep', [turn('t0', '2026-07-10T09:01:00.000Z', 'hello', 'hi')]) });
  await upsertChatInStore({
    droneId: 'drone-a',
    chatName: 'research',
    chatEntry: chat('chat-research', [
      turn('t1', '2026-07-10T09:02:00.000Z', 'find the flux capacitor', 'It is in the garage.'),
      turn('t2', '2026-07-10T09:03:00.000Z', 'thanks', 'You are welcome.'),
    ]),
  });
  await upsertChatInStore({ droneId: 'drone-a', chatName: 'empty', chatEntry: chat('chat-empty', []) });

  await deleteActiveChatFromStore({ droneId: 'drone-a', chatName: 'research' });
  await deleteActiveChatFromStore({ droneId: 'drone-a', chatName: 'empty' });
  assert.equal(listArchiveOutboxFromStore().length, 1, 'a chat with nothing in it is not queued');

  assert.equal(await new ArchiveRecorder().drain(), 1);
  assert.equal(listArchiveOutboxFromStore().length, 0);

  const archive = getArchiveStore();
  const listed = archive.listChats();
  assert.equal(listed.total, 1);
  const [summary] = listed.chats;
  assert.equal(summary.chatId, 'chat-research');
  assert.equal(summary.chatName, 'research');
  assert.equal(summary.droneName, 'drone-a-name');
  assert.equal(summary.repoPath, '/work/repo');
  assert.equal(summary.source, 'deleted');
  assert.equal(summary.turnCount, 2);
  assert.ok(summary.deletedAt);

  const searched = archive.listChats({ query: 'capacitor' });
  assert.deepEqual(searched.chats.map((item) => item.id), [summary.id]);
  assert.deepEqual(searched.chats[0].matches.map((match) => match.turn), [0]);
  assert.match(searched.chats[0].matches[0].snippet, /\u0002capacitor\u0003/);
  assert.equal(archive.listChats({ query: 'research' }).total, 1, 'chat names match too');
  assert.equal(archive.listChats({ query: 'nothing-like-this' }).total, 0);

  const read = archive.readChat(summary.id, { offset: 1, limit: 5 });
  assert.equal(read.turns.length, 1);
  assert.equal(read.turns[0].prompt, 'thanks');
  assert.equal(read.chat.metadata.id, 'chat-research');
  assert.equal(read.chat.metadata.turns, undefined);

  const storage = archive.storage();
  assert.equal(storage.transcripts.chats, 1);
  assert.equal(storage.transcripts.turns, 2);
  assert.ok(storage.transcripts.storedBytes > 0);
  assert.ok(storage.transcripts.fileBytes > 0);
});

test('chats purged from the trash and drones deleted with their chats are archived; rolled-back chats are not', async () => {
  tempDataDir();
  await seedDrone('drone-b');
  await upsertChatInStore({ droneId: 'drone-b', chatName: 'default', chatEntry: chat('chat-default', [turn('t1', '2026-07-10T09:01:00.000Z', 'one', 'two')]) });
  await upsertChatInStore({ droneId: 'drone-b', chatName: 'trashed', chatEntry: chat('chat-trashed', [turn('t2', '2026-07-10T09:02:00.000Z', 'three', 'four')]) });
  await upsertChatInStore({ droneId: 'drone-b', chatName: 'rolled-back', chatEntry: chat('chat-rolled-back', [turn('t3', '2026-07-10T09:03:00.000Z', 'five', 'six')]) });
  await upsertChatInStore({ droneId: 'drone-b', chatName: 'in-trash', chatEntry: chat('chat-in-trash', [turn('t4', '2026-07-10T09:04:00.000Z', 'seven', 'eight')]) });

  await deleteChatFromStore({ droneId: 'drone-b', chatName: 'rolled-back', archive: false });
  for (const chatName of ['trashed', 'in-trash']) {
    await trashChatInStore({
      droneId: 'drone-b',
      chatName,
      trashedAt: '2026-07-10T10:00:00.000Z',
      deleteAt: '2026-07-10T18:00:00.000Z',
      trashRetention: '8h',
    });
  }
  assert.equal(listArchiveOutboxFromStore().length, 0, 'trashing does not archive');
  await deleteTrashedChatFromStore({ droneId: 'drone-b', trashedChatName: 'trashed' });
  await permanentlyDeleteCanonicalDrone({ droneId: 'drone-b', lifecycleState: 'real' });
  await new ArchiveRecorder().drain();

  const archive = getArchiveStore();
  const chats = archive.listChats().chats;
  assert.deepEqual(
    chats.map((item) => [item.chatId, item.source]).sort(),
    [['chat-default', 'drone-deleted'], ['chat-in-trash', 'drone-deleted'], ['chat-trashed', 'trash']],
  );
  const [drone] = archive.listDrones();
  assert.equal(drone.droneId, 'drone-b');
  assert.equal(drone.name, 'drone-b-name');
  assert.equal(drone.group, 'Team');
  assert.equal(drone.chats, 3);
  assert.ok(drone.deletedAt);
  const stored = fs.readFileSync(archive.databasePath);
  assert.equal(stored.includes(Buffer.from('secret-token')), false, 'drone secrets stay out of the archive');
});

test("a deleted chat's home moves into the archive unless homes are not kept, and can be purged", async () => {
  tempDataDir();
  const homes = droneRootPath('chat-homes');
  const make = (chatId, files) => {
    fs.mkdirSync(path.join(homes, chatId, 'notes'), { recursive: true });
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(homes, chatId, name), content);
  };
  make('chat-live', { 'a.txt': 'live' });
  make('chat-gone', { 'notes/plan.md': '# Plan\n', 'data.bin': Buffer.from([1, 0, 2]) });
  make('chat-empty', {});
  const sweeper = new ChatHomes(() => homes, () => ({ available: true, chats: [{ chatId: 'chat-live', droneId: 'd', chatName: 'c', trashed: false }] }));
  await sweeper.sweep();

  assert.deepEqual(fs.readdirSync(homes), ['chat-live']);
  const archive = getArchiveStore();
  assert.equal(archive.storage().homes.count, 1);
  assert.equal(archive.storage().homes.files, 2);
  assert.deepEqual(
    archive.readHome('chat-gone', '').entries.map((entry) => [entry.path, entry.kind]),
    [['notes', 'directory'], ['data.bin', 'file']],
  );
  assert.equal(archive.readHome('chat-gone', 'notes/plan.md').text, '# Plan\n');
  assert.equal(archive.readHome('chat-gone', 'data.bin').text, null, 'binary files are not shown as text');
  assert.throws(() => archive.readHome('chat-gone', '../chat-live'), /outside/);

  await updateArchiveSettings({ keepChatHomes: false });
  make('chat-gone-2', { 'x.txt': 'x' });
  await sweeper.sweep();
  assert.equal(archive.storage().homes.count, 1, 'not kept when the setting is off');
  assert.deepEqual(fs.readdirSync(homes), ['chat-live']);

  assert.deepEqual((await archive.purgeHomes()).count, 1);
  assert.equal(archive.storage().homes.count, 0);
  assert.deepEqual(fs.readdirSync(archive.root).filter((name) => name.startsWith('chat-homes')), [], 'nothing left behind');
});

test('the backfill recovers deleted chats from SQLite backups and old registry snapshots, once', async () => {
  tempDataDir();
  await seedDrone('drone-live');
  await upsertChatInStore({ droneId: 'drone-live', chatName: 'default', chatEntry: chat('chat-live', [turn('t1', '2026-07-10T09:01:00.000Z', 'still here', 'yes')]) });
  await upsertChatInStore({ droneId: 'drone-live', chatName: 'old', chatEntry: chat('chat-old', [turn('t2', '2026-07-10T09:02:00.000Z', 'deleted long ago', 'ok')]) });

  // Where the Hub keeps them: found by the backfill itself, which runs in a worker thread.
  fs.mkdirSync(droneRootPath('backups', 'daily'), { recursive: true });
  const backup = droneRootPath('backups', 'daily', 'hub-2026-07-11.sqlite');
  const copy = new Database(hubDatabasePath());
  copy.exec(`VACUUM INTO '${backup}'`);
  copy.close();
  // Deleted before the archive existed: gone without a trace in the live database.
  await requireHubDatabase().writeTransaction('test: delete without archiving', (connection) => {
    connection.prepare("DELETE FROM canonical_chats WHERE drone_id = 'drone-live' AND chat_name = 'old'").run();
  });

  const registry = droneRootPath('registry.snapshot-2026-03-02.json');
  fs.writeFileSync(registry, JSON.stringify({
    drones: {
      gone: {
        id: 'drone-gone',
        name: 'Gone drone',
        repoPath: '/work/gone',
        token: 'old-secret',
        chats: {
          default: { createdAt: '2026-03-01T00:00:00.000Z', agent: { kind: 'builtin' }, turns: [turn('x1', '2026-03-01T00:01:00.000Z', 'march question', 'march answer')] },
        },
      },
      live: {
        id: 'drone-live',
        name: 'drone-live-name',
        chats: {
          // The live default chat before it had an id: same first turn, so not deleted.
          default: { agent: { kind: 'builtin' }, turns: [turn('t1', '2026-07-10T09:01:00.000Z', 'still here', 'yes')] },
        },
      },
    },
  }));

  fs.utimesSync(backup, new Date('2026-07-11T00:00:00.000Z'), new Date('2026-07-11T00:00:00.000Z'));
  fs.utimesSync(registry, new Date('2026-03-02T00:00:00.000Z'), new Date('2026-03-02T00:00:00.000Z'));
  const backfill = new ArchiveBackfill(getArchiveStore, { inWorker: true });
  assert.equal(backfill.status().state, 'idle');
  const status = await backfill.start();
  assert.equal(status.state, 'done');
  assert.equal(status.sourcesDone, 2);
  assert.equal(status.chatsAdded, 2);
  assert.equal(status.dronesAdded, 1);

  const archive = getArchiveStore();
  const chats = archive.listChats().chats;
  assert.deepEqual(chats.map((item) => [item.chatName, item.chatId, item.source]).sort(), [
    ['default', null, 'backup'],
    ['old', 'chat-old', 'backup'],
  ]);
  const old = chats.find((item) => item.chatId === 'chat-old');
  assert.equal(old.lastSeenAt, '2026-07-11T00:00:00.000Z');
  const legacy = chats.find((item) => item.chatId === null);
  assert.equal(legacy.droneName, 'Gone drone');
  assert.equal(archive.listDrones()[0].name, 'Gone drone');
  assert.equal(fs.readFileSync(archive.databasePath).includes(Buffer.from('old-secret')), false);

  const again = await backfill.start();
  assert.equal(again.chatsAdded, 0, 'running it again adds nothing new');
  assert.equal(again.sourcesDone, 2);
  assert.equal(archive.listChats().total, 2);
});

test('an outbox entry the archive cannot take stays queued without holding up the others', async () => {
  tempDataDir();
  const chat = (id, turns) => ({ id, kind: 'chat', droneId: 'd', chatName: `c${id}`, chat: { id: `chat-${id}`, turns }, drone: null, reason: 'deleted', deletedAt: '2026-10-31T00:00:00.000Z' });
  let queue = [chat(1, [{ at: '2026-10-30T00:00:00.000Z', prompt: 'one' }]), chat(2, null), chat(3, [{ at: '2026-10-30T00:00:00.000Z', prompt: 'three' }])];
  queue[1].chat = { get turns() { throw new Error('unreadable'); } };
  const recorder = new ArchiveRecorder(getArchiveStore, {
    list: (limit, afterId) => queue.filter((entry) => entry.id > afterId).slice(0, limit),
    remove: async (ids) => {
      queue = queue.filter((entry) => !ids.includes(entry.id));
    },
  });
  assert.equal(await recorder.drain(), 2);
  assert.deepEqual(queue.map((entry) => entry.id), [2]);
  assert.deepEqual(getArchiveStore().listChats().chats.map((archived) => archived.chatName).sort(), ['c1', 'c3']);
});

test('an archived home whose folder was removed by hand reads as missing', async () => {
  const root = tempDataDir();
  const folder = path.join(root, 'home');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a');
  const archive = getArchiveStore();
  assert.equal(await archive.archiveHome('chat-gone', folder), true);
  fs.rmSync(archive.homeRoot('chat-gone'), { recursive: true });
  assert.equal(archive.readHome('chat-gone', ''), null);
});
