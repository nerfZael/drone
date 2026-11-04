import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChangeRequestHomes, changeRequestHomeTargetId } from '../../src/hub/change-requests/change-request-homes';
import { createChangeRequestHomeAccess } from '../../src/hub/change-requests/change-request-home-access';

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

test("change request homes: the request's own chat gets read and write once, while the request is open", async () => {
  const { homes, done } = tempHomes();
  try {
    const calls: Array<{ chat: unknown; target: string; result: unknown }> = [];
    const grant = createChangeRequestHomeAccess({
      homes,
      workspaces: {
        reconcileAccess: async (chat, target, decide) => {
          calls.push({ chat, target, result: decide(null) });
          return { before: null, after: decide(null) };
        },
      },
    });
    const request = { number: 3, status: 'open', chatId: 'c1', droneId: 'd1', chatName: 'Builder' };
    await grant(request);
    await grant(request);
    await grant({ ...request, number: 4, status: 'merged' });
    await grant({ ...request, number: 5, chatId: null });
    assert.deepEqual(calls, [
      { chat: { droneId: 'd1', chatName: 'Builder' }, target: 'host:change-request-home-3', result: { read: true, write: true, execute: false } },
    ]);
    assert.ok(fs.existsSync(homes.root(3)));
  } finally {
    done();
  }
});
