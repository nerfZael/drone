import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { readJsonBody, sendJson } from '../src/hub/hub-http';
import { HubRouter } from '../src/hub/hub-router';
import { registerChatWorkspaceRoutes } from '../src/hub/routes/chat-workspace-routes';

// A real HTTP server: a request whose body was read reports destroyed, which a fake request does not reproduce.
describe('agent chat workspace routes', () => {
  const runs: Array<{ chat: unknown; tool: string; args: unknown }> = [];
  const grants: unknown[] = [];
  let server: http.Server;
  let base = '';

  beforeAll(async () => {
    const router = new HubRouter(sendJson, readJsonBody);
    registerChatWorkspaceRoutes(
      router,
      {
        catalog: async () => ({ revision: 'r1' }) as any,
        save: async (_chat, access, revision) => ({ access, revision }) as any,
        list: async () => ({ defaultWorkspaceId: 'drone:a', workspaces: [] }),
        run: async (chat, tool, args) => {
          runs.push({ chat, tool, args });
          if (tool === 'read_file') return { content: [{ type: 'text', text: 'hello' }], details: {} };
          throw new Error(`${tool} is not available in this chat's workspaces.`);
        },
        home: async (chat) =>
          chat.chatName === 'none' ? null : { id: 'host:chat-home-x', path: '/homes/x', access: { read: true, write: true, execute: false } },
        readWorkspaceFile: async (_chat, file, maxBytes) => {
          const name = String(file.path).split('/').pop()!;
          if (file.path.includes('missing')) throw new Error(`${name} does not exist.`);
          const bytes = Buffer.from(`# ${name}\n`);
          const workspaceId = file.path.includes('/shared/') ? 'host:shared' : 'host:private';
          return { workspaceId, workspaceName: workspaceId.slice(5), path: file.path, name, size: bytes.length, bytes: bytes.length > maxBytes ? null : bytes };
        },
        readableWorkspaces: async () => new Set(['host:shared']),
        readFile: async (chat, file) => {
          if (file.path === 'notes.md') return { name: 'notes.md', bytes: Buffer.from('# Notes\n') };
          throw new Error(`This chat cannot read ${file.path}.`);
        },
        grant: async (from, to, request) => {
          grants.push({ from, to, request });
          if (request.workspace === 'nope') throw new Error('This chat has no workspace "nope". See list_workspaces.');
          return { workspace: request.workspace, name: 'Home', changed: true, access: { read: true, write: true, execute: false } };
        },
      },
      async (params) => {
        if (params.drone !== 'a') throw Object.assign(new Error('unknown drone: b'), { status: 404 });
        return { droneId: 'a', chatName: params.chat };
      },
    );
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!(await router.handle(req, res, url))) sendJson(res, 404, { ok: false });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/drones`;
  });
  afterAll(() => {
    server.close();
  });

  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });

  test('runs a tool and answers with its result', async () => {
    const response = await post('/a/chats/main%20chat/workspaces/tools/read_file', { args: { path: 'x' } });
    expect(await response.json()).toEqual({
      ok: true,
      result: { content: [{ type: 'text', text: 'hello' }], details: {} },
    });
    expect(runs.at(-1)).toEqual({ chat: { droneId: 'a', chatName: 'main chat' }, tool: 'read_file', args: { path: 'x' } });
  });

  test('answers a failing tool with its error instead of hanging', async () => {
    const response = await post('/a/chats/main/workspaces/tools/nope', { args: {} });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      error: "nope is not available in this chat's workspaces.",
    });
  });

  test('lists workspaces, saves the selection, and rejects unknown chats', async () => {
    expect(await (await post('/a/chats/main/workspaces/tools/list_workspaces', {})).json()).toEqual({
      ok: true,
      result: { defaultWorkspaceId: 'drone:a', workspaces: [] },
    });
    const saved = await post('/a/chats/main/workspaces', { access: { targets: [] }, revision: 'r1' });
    expect(await saved.json()).toEqual({ access: { targets: [] }, revision: 'r1' });
    const unknown = await post('/b/chats/main/workspaces/tools/read_file', { args: {} });
    expect(unknown.status).toBe(404);
  });

  test('grants another chat access, answering a refusal with its reason', async () => {
    const granted = await post('/a/chats/one/workspaces/grant', {
      to: { drone: 'a', chat: 'two' },
      workspace: 'host:chat-home-x',
      read: true,
      write: true,
      execute: 'yes',
    });
    expect(await granted.json()).toEqual({
      ok: true,
      result: { workspace: 'host:chat-home-x', name: 'Home', changed: true, access: { read: true, write: true, execute: false }, drone: 'a', chat: 'two' },
    });
    // Only literal true grants a permission.
    expect(grants.at(-1)).toEqual({
      from: { droneId: 'a', chatName: 'one' },
      to: { droneId: 'a', chatName: 'two' },
      request: { workspace: 'host:chat-home-x', read: true, write: true, execute: false },
    });
    const refused = await post('/a/chats/one/workspaces/grant', { to: { drone: 'a', chat: 'two' }, workspace: 'nope', read: true });
    expect(await refused.json()).toEqual({ ok: true, error: 'This chat has no workspace "nope". See list_workspaces.' });
    const unknown = await post('/a/chats/one/workspaces/grant', { to: { drone: 'b', chat: 'two' }, workspace: 'x', read: true });
    expect(await unknown.json()).toEqual({ ok: true, error: 'unknown drone: b' });
  });

  test("reads a chat's home", async () => {
    const response = await fetch(`${base}/a/chats/main/workspaces/home`, { signal: AbortSignal.timeout(5_000) });
    expect(await response.json()).toEqual({
      ok: true,
      home: { id: 'host:chat-home-x', path: '/homes/x', access: { read: true, write: true, execute: false } },
    });
    expect(await (await fetch(`${base}/a/chats/none/workspaces/home`)).json()).toEqual({ ok: true, home: null });
  });

  test('reads the files a chat attaches to a message, with its own access, refusing all for one it cannot read', async () => {
    const ok = await post('/a/chats/default/workspaces/attachments', { files: ['notes.md'] });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.attachments.map((item: any) => [item.name, item.mime, item.size])).toEqual([['notes.md', 'text/plain', 8]]);
    expect(Buffer.from(body.attachments[0].dataBase64, 'base64').toString()).toBe('# Notes\n');
    const refused = await post('/a/chats/default/workspaces/attachments', { files: ['notes.md', 'secret.md'] });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain('cannot read secret.md');
  });

  test('send_message: linked files the recipient cannot open go as copies, within what is left of the limits', async () => {
    const text = 'see workspace://host:shared/shared/a.md, workspace://host:private/b.md and workspace://host:private/missing.md';
    const checked = await (await post('/a/chats/default/workspaces/link-copies', { to: { drone: 'a', chat: 'other' }, text })).json();
    expect(checked.attachments.map((item: any) => item.name)).toEqual(['b.md']);
    expect(checked.notes).toEqual([
      'other cannot open b.md live (no access to private): a copy of it as it is now is attached. To let it open the live file, grant_workspace_access (Read).',
      expect.stringContaining('missing.md could not be read as you'),
    ]);
    const full = await (await post('/a/chats/default/workspaces/link-copies', { to: { drone: 'a', chat: 'other' }, text, budget: { count: 0 } })).json();
    expect(full.attachments).toEqual([]);
    expect(full.notes[0]).toContain('no copy fits in the message');
  });
});
