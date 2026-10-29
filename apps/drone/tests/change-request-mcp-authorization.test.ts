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
