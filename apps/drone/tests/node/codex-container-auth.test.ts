import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createCodexContainerAuth } from '../../src/hub/codex-container-auth';
import { codexAuthJsonForContainers } from '../../src/hub/hub-settings';

function jwt(payload: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(payload)}.sig`;
}

test('containers get the host login with the refresh token blanked, while it is fresh', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-auth-test-'));
  const authPath = path.join(dir, 'auth.json');
  const previous = process.env.DRONE_HUB_CODEX_AUTH_FILE;
  process.env.DRONE_HUB_CODEX_AUTH_FILE = authPath;
  try {
    const access = jwt({ exp: Math.floor(Date.now() / 1000) + 9 * 24 * 3600 });
    const host = {
      auth_mode: 'chatgpt',
      tokens: { id_token: 'id', access_token: access, refresh_token: 'host-refresh', account_id: 'acct' },
      last_refresh: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
    };
    await fs.writeFile(authPath, JSON.stringify(host));
    const copy = JSON.parse((await codexAuthJsonForContainers())!);
    assert.equal(copy.tokens.refresh_token, '', 'no copy can refresh');
    assert.equal(copy.tokens.access_token, access);
    assert.equal(copy.last_refresh, host.last_refresh);
    // A fresh login is not refreshed: the host file is untouched.
    assert.equal(JSON.parse(await fs.readFile(authPath, 'utf8')).tokens.refresh_token, 'host-refresh');

    await fs.writeFile(authPath, '{}');
    assert.equal(await codexAuthJsonForContainers(), null, 'no login, nothing to copy');
  } finally {
    if (previous === undefined) delete process.env.DRONE_HUB_CODEX_AUTH_FILE;
    else process.env.DRONE_HUB_CODEX_AUTH_FILE = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a container gets the login again only when it changed', async () => {
  let authJson: string | null = '{"a":1}';
  const copies: Array<{ container: string; content: string; destination: string }> = [];
  const sync = createCodexContainerAuth({
    authJson: async () => authJson,
    copyToContainer: async (container, source, destination) => {
      copies.push({ container, content: await fs.readFile(source, 'utf8'), destination });
    },
  });
  await sync.ensure('c1');
  await sync.ensure('c1');
  await sync.ensure('c2');
  authJson = '{"a":2}';
  await sync.ensure('c1');
  authJson = null;
  await sync.ensure('c3');
  assert.deepEqual(
    copies.map((copy) => [copy.container, copy.content, copy.destination]),
    [
      ['c1', '{"a":1}', '/root/.codex/auth.json'],
      ['c2', '{"a":1}', '/root/.codex/auth.json'],
      ['c1', '{"a":2}', '/root/.codex/auth.json'],
    ],
  );
});
