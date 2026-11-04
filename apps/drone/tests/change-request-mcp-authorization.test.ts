import { expect, test } from 'bun:test';

import { authorizeDroneHubMcpTool } from '../src/hub/mcp-server';

const principal: any = {
  kind: 'chat',
  name: 'alpha/default',
  droneId: 'alpha',
  chatName: 'default',
  chatId: 'chat-alpha',
  tokenId: 'token',
  selectedDroneRefs: ['alpha'],
  accessScope: {
    readMode: 'all',
    writeMode: 'selected',
    executeMode: 'selected',
    changeRequestCreate: true,
    changeRequestMerge: false,
    changeRequestPublish: false,
    droneIds: ['alpha'],
    updatedAt: '',
  },
};

test('checkout ids in change-request tools are not mistaken for drone names', () => {
  expect(() =>
    authorizeDroneHubMcpTool({ principal } as any, 'create_change_request', {
      title: 'Feature',
      sourceCheckout: 'drone:beta:/work/repo',
      destinationLocation: 'drone:beta:/work/repo',
    }),
  ).not.toThrow();
  expect(() =>
    authorizeDroneHubMcpTool({ principal } as any, 'land_change_request', {
      requestNumber: 1,
      method: 'stage',
      checkout: 'host:/repo',
    }),
  ).not.toThrow();
});

test('merge and publish need their own chat permissions', () => {
  expect(() => authorizeDroneHubMcpTool({ principal } as any, 'merge_change_request', { requestNumber: 1 })).toThrow(
    'not allowed to merge',
  );
  expect(() => authorizeDroneHubMcpTool({ principal } as any, 'publish_change_request', { requestNumber: 1 })).toThrow(
    'not allowed to publish',
  );
  const permitted = {
    ...principal,
    accessScope: { ...principal.accessScope, changeRequestMerge: true, changeRequestPublish: true },
  };
  expect(() => authorizeDroneHubMcpTool({ principal: permitted } as any, 'merge_change_request', { requestNumber: 1 })).not.toThrow();
  expect(() => authorizeDroneHubMcpTool({ principal: permitted } as any, 'publish_change_request', { requestNumber: 1 })).not.toThrow();
});

test('comment tools are open to any chat that can read the request', () => {
  for (const tool of [
    'list_change_request_comments',
    'comment_on_change_request',
    'resolve_change_request_thread',
    'edit_change_request_comment',
    'delete_change_request_comment',
  ]) {
    expect(() =>
      authorizeDroneHubMcpTool({ principal } as any, tool, {
        requestNumber: 1,
        body: 'Looks off by one.',
        path: 'src/app.ts',
        startLine: 3,
        threadId: 'crc_1',
        commentId: 'crc_1',
      }),
    ).not.toThrow();
  }
});

test("a change request's review agent reads issues and homes but doesn't write issues", () => {
  const agent = { ...principal, changeRequestAgent: { requestNumber: 4 } };
  for (const tool of ['list_issues', 'get_issue', 'read_issue_file', 'read_change_request_home_file']) {
    expect(() => authorizeDroneHubMcpTool({ principal: agent } as any, tool, { issue: 'I-1', requestNumber: 4 })).not.toThrow();
  }
  for (const tool of ['create_issue', 'update_issue', 'comment_on_issue']) {
    expect(() => authorizeDroneHubMcpTool({ principal: agent } as any, tool, { title: 'x', issue: 'I-1' })).toThrow('change request agent');
  }
  expect(() => authorizeDroneHubMcpTool({ principal } as any, 'create_issue', { title: 'x' })).not.toThrow();
});
