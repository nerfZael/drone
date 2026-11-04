import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChangeRequestHomes, changeRequestHomeTargetId } from '../../src/hub/change-requests/change-request-homes';
import { CHANGE_REQUEST_HOME_KEEP_MS, createChangeRequestHomeKeeper } from '../../src/hub/change-requests/change-request-home-access';

function tempHomes() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-homes-'));
  const homes = new ChangeRequestHomes(() => path.join(directory, 'homes'), () => path.join(directory, 'archive'));
  return { directory, homes, done: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

test('change request homes: folders, workspace ids, reads that stay inside the home', async () => {
  const { homes, done } = tempHomes();
  try {
    assert.equal(changeRequestHomeTargetId(7), 'host:change-request-home-7');
    assert.equal(homes.numberOfTarget('host:change-request-home-7'), 7);
    assert.equal(homes.numberOfTarget('host:issue-home-7'), null);
    assert.deepEqual(await homes.read(7, '', 1000), { kind: 'directory', path: '', entries: [] });
    const root = await homes.ensure(7);
    assert.ok(root.endsWith(`${path.sep}CR-7`));
    fs.writeFileSync(path.join(root, 'notes.md'), 'hello');
    assert.deepEqual((await homes.list()).map((home) => home.number), [7]);
    assert.deepEqual(await homes.read(7, 'notes.md', 1000), { kind: 'file', path: 'notes.md', size: 5, content: 'hello' });
    assert.equal((await homes.read(7, 'notes.md', 2)).kind === 'file' && (await homes.read(7, 'notes.md', 2) as any).truncated, true);
    assert.deepEqual(await homes.read(7, '../CR-8/x', 1000), { kind: 'outside' });
    assert.deepEqual(await homes.read(7, 'nope.png', 1000), { kind: 'missing', path: 'nope.png' });
    // A link inside the home that points out of it reads nothing.
    const secret = path.join(path.dirname(homes.root(7)), 'secret.txt');
    fs.writeFileSync(secret, 'keys');
    fs.symlinkSync(secret, path.join(root, 'leak.txt'));
    assert.deepEqual(await homes.read(7, 'leak.txt', 1000), { kind: 'outside' });
    assert.equal(await homes.resolveInside(7, 'leak.txt'), null);
    assert.equal(await homes.resolveInside(7, 'notes.md'), fs.realpathSync(path.join(root, 'notes.md')));
  } finally {
    done();
  }
});

test("change request homes: the request's chat writes while it is open, reads after, and a month on the home is archived", async () => {
  const { homes, done } = tempHomes();
  try {
    const grants = new Map<string, { read: boolean; write: boolean; execute: boolean } | null>();
    const calls: string[] = [];
    let clock = Date.parse('2026-11-04T00:00:00.000Z');
    const keeper = createChangeRequestHomeKeeper({
      homes,
      now: () => clock,
      workspaces: {
        reconcileAccess: async (chat, target, decide) => {
          const key = `${chat.chatName}:${target}`;
          const before = grants.get(key) ?? null;
          const after = decide(before);
          grants.set(key, after);
          calls.push(key);
          return { before, after };
        },
      },
    });
    const open = { number: 3, status: 'open', chatId: 'c1', droneId: 'd1', chatName: 'Builder', mergedAt: null, closedAt: null };
    await keeper.follow(open);
    await keeper.follow(open);
    assert.deepEqual(grants.get('Builder:host:change-request-home-3'), { read: true, write: true, execute: false });
    assert.equal(calls.length, 1, 'given once');
    assert.ok(fs.existsSync(homes.root(3)));
    // A request without a chat gets nothing.
    await keeper.follow({ ...open, number: 5, chatId: null });
    assert.equal(calls.length, 1);

    // Landed: the chat keeps reading, no longer writes.
    const merged = { ...open, status: 'merged', mergedAt: '2026-11-04T00:00:00.000Z' };
    await keeper.follow(merged);
    assert.deepEqual(grants.get('Builder:host:change-request-home-3'), { read: true, write: false, execute: false });

    // Not yet a month: kept. A month on: archived, its grant gone, and still readable from the archive.
    fs.writeFileSync(path.join(homes.root(3), 'shot.png'), 'png');
    assert.deepEqual(await keeper.sweep(() => merged), []);
    clock += CHANGE_REQUEST_HOME_KEEP_MS + 1;
    assert.deepEqual(await keeper.sweep((number) => (number === 3 ? merged : null)), [3]);
    assert.equal(grants.get('Builder:host:change-request-home-3'), null);
    assert.equal(fs.existsSync(homes.root(3)), false);
    const archived = await homes.archivedRoot(3);
    assert.ok(archived);
    assert.deepEqual(await homes.read(3, 'shot.png', 1000, archived!), { kind: 'file', path: 'shot.png', size: 3, content: 'png' });
    assert.ok(await homes.resolveInside(3, 'shot.png', archived!));
    // Open requests are never swept.
    await homes.ensure(4);
    assert.deepEqual(await keeper.sweep((number) => (number === 4 ? { ...open, number: 4 } : null)), []);
  } finally {
    done();
  }
});
