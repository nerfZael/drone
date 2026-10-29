import { expect, test } from 'bun:test';

import { registerChangeRequestRoutes } from '../src/hub/routes/change-request-routes';

function fakeRouter() {
  const routes = new Map<string, (context: any) => Promise<void>>();
  const add = (method: string) => (path: string, handler: any) => routes.set(`${method} ${path}`, handler);
  return { routes, router: { get: add('GET'), post: add('POST'), patch: add('PATCH') } as any };
}

test('the land route passes the calling chat through, so its workspace access can be checked', async () => {
  const { routes, router } = fakeRouter();
  let received: any = null;
  registerChangeRequestRoutes(router, {
    service: {
      land: async (_number: unknown, input: unknown) => {
        received = input;
        return { request: {}, landing: {} };
      },
    } as any,
    githubMirrorService: null,
    writeSseEvent: () => {},
    nowIso: () => '',
  });
  let status = 0;
  await routes.get('POST /api/change-requests/:requestNumber/land')!({
    params: { requestNumber: '1' },
    readJson: async () => ({
      method: 'stage',
      checkout: 'host:/repo',
      actor: { kind: 'chat', id: 'chat-1', label: 'alpha/default' },
      chat: { droneId: 'alpha', chatName: 'default' },
    }),
    json: (code: number) => {
      status = code;
    },
  });
  expect(status).toBe(200);
  expect(received.chat).toEqual({ droneId: 'alpha', chatName: 'default' });
  expect(received.actor.kind).toBe('chat');
});
